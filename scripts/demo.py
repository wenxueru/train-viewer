"""Generate local TensorBoard and W&B runs with synthetic metrics, images and weights."""

import io
import math
import os
import random
import sys
import time
from pathlib import Path

os.environ["WANDB_MODE"] = "offline"
os.environ["WANDB_SILENT"] = "true"

import numpy as np
import wandb
from PIL import Image
from tensorboard.compat.proto.event_pb2 import Event, SessionLog
from tensorboard.compat.proto.summary_pb2 import HistogramProto, Summary
from tensorboard.plugins.hparams.summary_v2 import hparams_pb
from tensorboard.summary.writer.event_file_writer import EventFileWriter


def metrics(seed, rate):
    rng = random.Random(seed)
    speed = rate * 10000 + rng.uniform(-0.2, 0.2)
    for step in range(0, 2001, 5):
        x = step / 2000
        noise = rng.gauss(0, 0.05)
        loss = math.exp(-x * speed)
        yield (
            step,
            {
                "train/loss": max(0.01, 2.15 * loss + 0.22 + noise * 1.6),
                "train/accuracy": min(1, 0.955 - 0.74 * loss - noise * 0.54),
                "train/learning_rate": rate * min(10 * x, 1) * (1 + math.cos(math.pi * x)) / 2,
                "train/grad_norm": 1.9 * loss + abs(rng.gauss(0, 0.38)) + 0.24,
                "validation/loss": 1.95 * loss + 0.29 + x**4 * 0.13 + noise,
                "validation/accuracy": 0.92 - 0.71 * loss - noise * 0.35,
                "epoch": step / 100,
                "tokens": step * 8192,
            },
        )


def diagnostics(step, seed):
    """Simulate an activation map sharpening as the weight distribution spreads."""
    rng = np.random.default_rng([seed, step])
    progress = step / 2000
    y, x = np.mgrid[-1:1:144j, -1.6:1.6:240j]
    radius = 0.4 - progress * 0.31
    activation = np.zeros_like(x)
    for cx, cy, strength in [(-0.66, 0.21, 1), (0.04, -0.36, 0.85), (0.67, 0.24, 0.7)]:
        distance = (x - cx) ** 2 + (y - cy) ** 2
        activation += strength * np.exp(-distance / radius)
    noise = rng.normal(0, 0.19, x.shape)
    intensity = np.clip(activation * (0.55 + 0.45 * progress) + noise * (1 - progress), 0, 1)
    palette = np.array([[18, 17, 55], [70, 51, 148], [37, 130, 185], [43, 207, 176], [255, 242, 140]])
    channels = [np.interp(intensity, np.linspace(0, 1, len(channel)), channel) for channel in palette.T]
    image = Image.fromarray(np.stack(channels, axis=-1).astype(np.uint8))
    weights = rng.normal(0, 0.04 + progress * 0.1, 4096)
    counts, edges = np.histogram(weights, bins=48, range=(-0.7, 0.7))
    return image, weights, counts, edges


def run_config(seed, rate, optimizer):
    return {"batch_size": 64, "optimizer": optimizer, "epochs": 20, "lr": rate, "seed": seed}


def tensorboard_run(path, seed, rate):
    start = time.time() - 2000
    writer = EventFileWriter(str(path))
    try:
        params = hparams_pb(run_config(seed, rate, "AdamW"), trial_id=path.name, start_time_secs=start)
        writer.add_event(Event(wall_time=start, summary=params))
        for step, row in metrics(seed, rate):
            values = [Summary.Value(tag=k, simple_value=v) for k, v in row.items()]
            if step % 250 == 0:
                image, weights, counts, edges = diagnostics(step, seed)
                png = io.BytesIO()
                image.save(png, format="PNG")
                preview = Summary.Image(
                    width=image.width, height=image.height, colorspace=3, encoded_image_string=png.getvalue()
                )
                histogram = HistogramProto(
                    min=weights.min(),
                    max=weights.max(),
                    num=weights.size,
                    sum=weights.sum(),
                    sum_squares=np.square(weights).sum(),
                    bucket_limit=edges,
                    bucket=[0, *counts],
                )
                values.append(Summary.Value(tag="validation/activation_map", image=preview))
                values.append(Summary.Value(tag="weights/conv1", histo=histogram))
            writer.add_event(Event(step=step, wall_time=start + step, summary=Summary(value=values)))
        writer.add_event(Event(step=2000, wall_time=start + 2000, session_log=SessionLog(status=SessionLog.STOP)))
    finally:
        writer.close()


def wandb_run(root, name, group, seed, rate, optimizer):
    config = run_config(seed, rate, optimizer)
    with wandb.init(
        dir=str(root),
        mode="offline",
        project="demo",
        name=name,
        group=group,
        tags=["resnet50", group, f"seed-{seed}"],
        config=config,
    ) as run:
        run.define_metric("train/*", step_metric="tokens")
        for step, row in metrics(seed, rate):
            if step % 250 == 0:
                print(f"{name} · step {step} · accuracy {row['validation/accuracy']:.3f}")
                image, _, counts, edges = diagnostics(step, seed)
                row["validation/activation_map"] = wandb.Image(image)
                row["weights/conv1"] = wandb.Histogram(np_histogram=(counts, edges))
            run.log(row, step=step)


if __name__ == "__main__":
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "demo-logs").resolve()
    root.mkdir(parents=True, exist_ok=True)
    tensorboard_run(root / "resnet50-cosine", seed=0, rate=0.0004)
    tensorboard_run(root / "resnet50-baseline", seed=2, rate=0.00024)
    for seed in (7, 21, 42):
        wandb_run(root, "resnet50-augmented", "augmentation", seed, 0.00032, "AdamW")
    wandb_run(root, "resnet50-regularized", "weight-decay", 7, 0.00028, "SGD")
    print(root)
