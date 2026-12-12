"""Integration tests using files produced by the upstream writers."""
import io
import json
import os
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ["WANDB_MODE"] = "offline"
os.environ["WANDB_SILENT"] = "true"

import numpy as np
import wandb
from PIL import Image
from tensorboard.compat.proto.event_pb2 import Event
from tensorboard.compat.proto.summary_pb2 import HistogramProto, Summary, SummaryMetadata
from tensorboard.compat.proto.tensor_pb2 import TensorProto
from tensorboard.compat.proto.types_pb2 import DT_BFLOAT16, DT_DOUBLE, DT_STRING
from tensorboard.plugins.hparams.plugin_data_pb2 import HParamsPluginData
from tensorboard.plugins.mesh.plugin_data_pb2 import MeshPluginData
from tensorboard.summary.writer.event_file_writer import EventFileWriter

from trainviewer.store import Series, Store, Timeline
from trainviewer.records import tensorboard_records


def write_event(writer, step):
    writer.add_event(Event(step=step, wall_time=100 + step, summary=Summary(value=[
        Summary.Value(tag="loss", simple_value=step / 2),
        Summary.Value(tag="eval/acc", tensor=TensorProto(dtype=DT_DOUBLE, double_val=[0.75])),
    ])))
    writer.flush()


class TestLogs(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()

    def test_tensorboard_live_append_rotation_and_partial_tail(self):
        writer = EventFileWriter(str(self.root))
        write_event(writer, 1)
        store = Store([self.root])
        self.assertTrue(store.refresh())
        self.assertFalse(store.refresh())
        write_event(writer, 2)
        writer.close()
        self.assertTrue(store.refresh())
        writer = EventFileWriter(str(self.root))
        write_event(writer, 3)
        writer.close()
        store.refresh()
        self.assertEqual(len(store.runs), 1)
        self.assertEqual(store.runs["."].metrics["loss"].points,
                         [(1, 0.5, 101), (2, 1.0, 102), (3, 1.5, 103)])
        shard = sorted(self.root.glob("*tfevents*"))[-1]
        log = shard.read_bytes()
        shard.write_bytes(log[:-3])
        store.refresh()
        self.assertEqual(store.runs["."].metrics["loss"].count, 2)
        with shard.open("ab") as output:
            output.write(log[-3:])
        store.refresh()
        self.assertEqual(store.runs["."].metrics["eval/acc"].points[-1], (3, 0.75, 103))

    def test_older_tensorboard_shard_arrives_then_grows(self):
        logs = self.root / "logs"
        writer = EventFileWriter(str(logs))
        write_event(writer, 3)
        writer.close()
        store = Store([logs])
        store.refresh()

        writer = EventFileWriter(str(self.root))
        write_event(writer, 1)
        source = next(self.root.glob("*tfevents*"))
        split = source.stat().st_size
        write_event(writer, 2)
        writer.close()
        data = source.read_bytes()
        older = logs / "events.out.tfevents.0001"
        for chunk, expected in [(data[:split], [1, 3]), (data[split:], [1, 2, 3])]:
            with older.open("ab") as output:
                output.write(chunk)
            self.assertTrue(store.refresh())
            self.assertEqual([p[0] for p in store.runs["."].metrics["loss"].points], expected)
            self.assertFalse(store.refresh())

    def test_offline_wandb_shared_keys_and_multiblock_records(self):
        self.addCleanup(wandb.teardown, 0)
        with wandb.init(mode="offline", project="test", name="trial", dir=str(self.root),
                        group="baseline", tags=["a", "b"], config={"optimizer": "SGD"}) as run:
            run.define_metric("loss", step_metric="tokens")
            run.define_metric("eval/*", step_metric="epoch")
            run.log({"tokens": 800, "loss": 0.75, "message": "x" * 75000,
                     "image": wandb.Image(Image.new("RGB", (8, 8), "blue")),
                     "weights": wandb.Histogram(np_histogram=([2, 5], [-1, 0, 1])),
                     "points": wandb.Object3D(np.array([[1, 2, 3], [4, 5, 6]]))}, step=7)
            image = Image.new("RGB", (8, 8), "green")
            run.log({"loss": 0.25, "image": wandb.Image(image),
                     "gallery": [wandb.Image(image), wandb.Image(image)]}, step=9)
        writer = EventFileWriter(str(self.root / "other"))
        write_event(writer, 7)
        writer.close()
        store = Store([self.root, self.root / "other"])
        store.refresh()
        self.assertEqual(len(store.runs), 2)
        log = next(r for r in store.runs.values() if r.wandb)
        self.assertIsNone(log.error)
        self.assertEqual(log.name, "trial")
        self.assertEqual(log.config["optimizer"], "SGD")
        self.assertEqual(log.axes["loss"], "tokens")
        self.assertEqual(log.axes["eval/*"], "epoch")
        self.assertEqual(log.window({"loss"}, "metric:tokens", 790, 810)["metrics"]["loss"][0][0], 7)
        self.assertEqual(log.group, "baseline")
        self.assertEqual(set(log.tags), {"a", "b"})
        self.assertEqual(log.state, "finished")
        self.assertTrue(log.host)
        desc = log.describe()
        self.assertGreaterEqual(desc["duration"], 0)
        self.assertEqual(desc["histograms"]["weights"][0]["counts"], [2, 5])
        self.assertEqual([f["step"] for f in desc["media"]["image"]], [7, 9])
        self.assertNotEqual(log.media_data("image", 0), log.media_data("image", 1))
        self.assertEqual(json.loads(log.media_data("points", 0)[0])[0][:3], [1, 2, 3])
        self.assertEqual(len(log.images), 3)
        self.assertTrue(log.images["image"][1].is_file())
        self.assertNotIn("image/width", log.metrics)
        self.assertEqual([p[:2] for p in log.metrics["loss"].points], [(7, 0.75), (9, 0.25)])
        self.assertFalse(store.refresh())
        data = log.path.read_bytes()
        log.path.write_bytes(data[:40000])
        store.refresh()
        with log.path.open("ab") as output:
            output.write(data[40000:])
        store.refresh()
        self.assertEqual(store.runs[log.label].metrics["loss"].count, 2)

    def test_wandb_details_preserve_arguments_and_git_revision(self):
        from wandb.proto import wandb_internal_pb2 as pb
        from trainviewer.readers import read_wandb
        from trainviewer.store import Run

        record = pb.Record()
        env = record.environment
        env.executable, env.program = "python", "train.py"
        env.args.extend(["--name", "test run"])
        env.git.commit = "abc123"
        env.gpu_type, env.gpu_count = "A100", 4
        run = Run(self.root / "trial.wandb", True, "trial")
        read_wandb(record.SerializeToString(), run)
        self.assertEqual(run.describe()["environment"], {
            "command": "python train.py --name 'test run'", "commit": "abc123",
            "gpu": "A100", "gpuCount": 4,
        })

    def test_wandb_history_accepts_typed_and_legacy_values(self):
        from wandb.proto import wandb_internal_pb2 as pb
        from trainviewer.readers import read_wandb
        from trainviewer.store import Run

        record = pb.Record()
        record.history.item.add(nested_key=["train", "delta"], integer=-7)
        record.history.item.add(key="legacy", value_json="0.125")
        record.history.item.add(key="zero", number=0)
        record.history.item.add(key="eval", json='{"val":{"acc":0.75}}')
        record.history.item.add(key="train", value_json='{"loss":0.25}')
        record.history.item.add(key="train/weights/bins", json='[0,1]')
        record.history.item.add(key="train/weights/_type", text="histogram")
        record.history.item.add(key="train/weights/values", json='[2]')
        record.history.step.num = 42
        run = Run(self.root / "history.wandb", True, "history")
        read_wandb(record.SerializeToString(), run)
        self.assertEqual({k: v.points[0][:2] for k, v in run.metrics.items()},
                         {"train/delta": (42, -7), "legacy": (42, 0.125), "zero": (42, 0),
                          "eval/val/acc": (42, 0.75), "train/loss": (42, 0.25)})
        self.assertIn("train/weights", run.histograms)

    def test_wandb_output_streams_reassemble_raw_chunks(self):
        from wandb.proto import wandb_internal_pb2 as pb
        from trainviewer.readers import read_wandb
        from trainviewer.store import Run

        run = Run(self.root / "capture.wandb", True, "capture")
        for stream, line in [(1, "loss "), (1, "0.3\r"), (0, "\x1b[31mError\x1b[0m"), (1, "\n"), (0, "\n")]:
            record = pb.Record(output_raw=pb.OutputRawRecord(output_type=stream, line=line))
            read_wandb(record.SerializeToString(), run)
        self.assertEqual(run.console.page(run.path, True)["lines"],
                         [(1, "stdout", "loss 0.3"), (2, "stderr", "Error")])

    def test_tensorboard_timeline_and_plugin_data(self):
        def metadata(name, data=b""):
            return SummaryMetadata(plugin_data=SummaryMetadata.PluginData(plugin_name=name, content=data))

        params = HParamsPluginData()
        params.session_start_info.hparams["lr"].number_value = 0.01
        params.session_start_info.hparams["batch"].number_value = 64
        params.session_start_info.group_name = "baseline"
        mesh = MeshPluginData(content_type=MeshPluginData.VERTEX)
        writer = EventFileWriter(str(self.root))
        originals = []
        for step in (0, 20):
            buffer = io.BytesIO()
            Image.new("RGB", (4, 4), (step, 0, 0)).save(buffer, format="PNG")
            originals.append(buffer.getvalue())
            summary = Summary(value=[
                Summary.Value(tag="config", metadata=metadata("hparams", params.SerializeToString())),
                Summary.Value(tag="image", image=Summary.Image(encoded_image_string=originals[-1])),
                Summary.Value(tag="other", metadata=metadata("images"),
                              tensor=TensorProto(dtype=DT_STRING, string_val=[b"4", b"4", originals[-1]])),
                Summary.Value(tag="weights", histo=HistogramProto(
                    min=-0.9, max=0.8, bucket_limit=[-1, 0, 1], bucket=[0, 2, 3])),
                Summary.Value(tag="grad", metadata=metadata("histograms"),
                              tensor=TensorProto(dtype=DT_DOUBLE, tensor_content=struct.pack("<6d", -1, 0, 2, 0, 1, 3))),
                Summary.Value(tag="bf16", tensor=TensorProto(dtype=DT_BFLOAT16, half_val=[0x3FC0] if not step else [],
                              tensor_content=bytes.fromhex("00c0") if step else b"")),
                Summary.Value(tag="cloud", metadata=metadata("mesh", mesh.SerializeToString()),
                              tensor=TensorProto(dtype=DT_DOUBLE, double_val=[0.5, 1.0, 2.0])),
            ])
            if step:
                for value in summary.value:
                    value.ClearField("metadata")
            writer.add_event(Event(step=step, wall_time=200 + step, summary=summary))
        writer.close()
        store = Store([self.root])
        store.refresh()
        log = store.runs["."]
        self.assertIsNone(log.error)
        desc = log.describe()
        self.assertEqual(desc["config"], {"lr": "0.01", "batch": "64"})
        self.assertEqual(desc["group"], "baseline")
        self.assertEqual(desc["duration"], 20)
        self.assertEqual([p[1] for p in desc["metrics"]["bf16"]], [1.5, -2.0])
        self.assertEqual(desc["histograms"]["weights"], desc["histograms"]["grad"])
        self.assertEqual(log.media_data("image", 0, step=20), (originals[1], "image/png"))
        self.assertEqual(log.media_data("other · 1", 0)[0], originals[0])
        self.assertEqual(json.loads(log.media_data("cloud", 1)[0]), [[0.5, 1.0, 2.0]])
        with self.assertRaises(KeyError):
            log.media_data("image", 0, step=123)
        path = next(self.root.glob("*tfevents*"))
        path.write_bytes(b"\xff" * path.stat().st_size)
        with self.assertRaises(ValueError):
            log.media_data("cloud", 1)

    def test_sampling_preserves_old_and_recent_peaks(self):
        series = Series()
        history = Timeline(128)
        for step in range(50000):
            history.add(step)
            value = 100 if step in (105, 47001) else step % 5
            series.append((step, value, None))
        self.assertLess(len(series.points), 4100)
        self.assertEqual([p[0] for p in series.points if p[1] == 100], [105, 47001])
        self.assertEqual(series.points[-1][0], 49999)
        self.assertLessEqual(len(history.items), 128)
        self.assertEqual(history.items, list(range(0, 49999, history.stride)) + [49999])

    def test_bad_file_does_not_hide_valid_runs(self):
        (self.root / "broken.wandb").write_bytes(b"not a wandb log")
        writer = EventFileWriter(str(self.root / "events"))
        write_event(writer, 1)
        writer.close()
        store = Store([self.root])
        store.refresh()
        self.assertIn("header", store.runs["broken.wandb"].error)
        self.assertEqual(store.runs["events"].metrics["loss"].count, 1)
        self.assertFalse(store.refresh())

    def test_bad_tensor_does_not_duplicate_earlier_values_or_block_new_events(self):
        writer = EventFileWriter(str(self.root))
        self.addCleanup(writer.close)
        writer.add_event(Event(step=1, summary=Summary(value=[
            Summary.Value(tag="loss", simple_value=0.5),
            Summary.Value(tag="broken", tensor=TensorProto(dtype=DT_DOUBLE, tensor_content=b"bad")),
        ])))
        writer.flush()
        store = Store([self.root])
        store.refresh()
        write_event(writer, 2)
        store.refresh()
        run = store.runs["."]
        self.assertIn("byte", run.error)
        self.assertEqual([p[0] for p in run.metrics["loss"].points], [1, 2])
        detail = run.window({"loss"}, "step", 0, 2)
        self.assertEqual(detail["metrics"]["loss"], run.metrics["loss"].points)

    def test_interrupted_read_resumes_without_waiting_for_more_writes(self):
        writer = EventFileWriter(str(self.root))
        write_event(writer, 1)
        write_event(writer, 2)
        writer.close()

        def interrupted(stream, end):
            records = tensorboard_records(stream, end)
            yield next(records)  # writer header
            yield next(records)
            raise OSError("interrupted read")

        store = Store([self.root])
        with patch("trainviewer.store.tensorboard_records", interrupted):
            store.refresh()
        self.assertEqual(store.runs["."].metrics["loss"].count, 1)
        self.assertTrue(store.refresh())
        self.assertIsNone(store.runs["."].error)
        self.assertEqual([p[0] for p in store.runs["."].metrics["loss"].points], [1, 2])
