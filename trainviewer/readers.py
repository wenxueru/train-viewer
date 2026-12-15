"""Map TensorBoard events and W&B records to the viewer's run model."""

from __future__ import annotations

import json
import shlex
import struct
from pathlib import Path
from typing import NamedTuple

from google.protobuf.message import DecodeError

from .records import DTYPES, Event, HParams, Mesh, Record

# TensorFlow stores tensors as little-endian content or a repeated typed field.
_TENSORS = {
    "DT_FLOAT": ("f", "float_val"),
    "DT_DOUBLE": ("d", "double_val"),
    "DT_INT32": ("i", "int_val"),
    "DT_UINT8": ("B", "int_val"),
    "DT_INT16": ("h", "int_val"),
    "DT_INT8": ("b", "int_val"),
    "DT_INT64": ("q", "int64_val"),
    "DT_BOOL": ("?", "bool_val"),
    "DT_UINT16": ("H", "int_val"),
    "DT_HALF": ("e", "half_val"),
    "DT_BFLOAT16": ("H", "half_val"),
    "DT_UINT32": ("I", "uint32_val"),
    "DT_UINT64": ("Q", "uint64_val"),
}


def tensor_scalar(tensor):
    dtype = DTYPES.get(tensor.dtype)
    shape = tensor.tensor_shape
    if (
        not dtype
        or dtype.name not in _TENSORS
        or shape.unknown_rank
        or any(d.size != 1 for d in shape.dim)
    ):
        return
    fmt, field = _TENSORS[dtype.name]
    if tensor.tensor_content:
        (value,) = struct.unpack("<" + fmt, tensor.tensor_content)
    else:
        values = getattr(tensor, field)
        if len(values) > 1:
            return
        value = values[0] if values else 0
        if fmt == "e":
            return struct.unpack("<e", struct.pack("<H", value & 65535))[0]
    if dtype.name == "DT_BFLOAT16":
        # bfloat16 holds the upper 16 bits of a float32.
        return struct.unpack("<f", struct.pack("<HH", 0, value & 65535))[0]
    return value


def tensor_values(tensor):
    dtype = DTYPES.get(tensor.dtype)
    if not dtype or dtype.name not in ("DT_FLOAT", "DT_DOUBLE"):
        return []
    fmt, field = _TENSORS[dtype.name]
    if tensor.tensor_content:
        return [x for (x,) in struct.iter_unpack("<" + fmt, tensor.tensor_content)]
    return list(getattr(tensor, field))


class MediaRef(NamedTuple):
    path: Path
    offset: int
    size: int
    # Meshes need the tensor within the original event. Images and audio are raw bytes.
    tensor_index: int | None = None


def point_cloud(event, index):
    try:
        values = tensor_values(Event.FromString(event).summary.value[index].tensor)
    except (DecodeError, struct.error) as error:
        raise ValueError("Invalid point cloud") from error
    return [values[i : i + 3] for i in range(0, len(values) - 2, 3)]


def read_histogram(summary, tag, step, run):
    limits = list(summary.bucket_limit)
    counts = list(summary.bucket)
    # A leading empty bucket can encode an explicit finite lower edge.
    if (
        counts
        and counts[0] == 0
        and limits
        and limits[-1] < 1e308
        and limits[0] > -1e308
    ):
        run.histogram(tag, step, limits, counts[1:])
        return
    occupied = [i for i, count in enumerate(counts) if count > 0]
    if occupied:
        left, right = occupied[0], occupied[-1]
        edges = [summary.min] + limits[left:right] + [summary.max]
        run.histogram(tag, step, edges, counts[left : right + 1])


def config_text(value):
    # Keep group keys stable across TensorBoard doubles and W&B JSON integers.
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def read_hparams(data, run):
    params = HParams.FromString(data)
    if params.HasField("session_start_info"):
        info = params.session_start_info
        for key, value in info.hparams.items():
            kind = value.WhichOneof("kind")
            if kind in ("number_value", "string_value", "bool_value"):
                run.config[key] = config_text(getattr(value, kind))
        run.group = info.group_name
        run.observe_time(info.start_time_secs or None)
    elif params.HasField("session_end_info"):
        end = params.session_end_info
        run.state = {1: "finished", 2: "failed", 3: "running"}.get(
            end.status, "unknown"
        )
        run.observe_time(end.end_time_secs or None)


def read_event(data, run, path, offset):
    # Media bytes can be read directly from the event file on demand.
    def reference(blob):
        return MediaRef(path, offset + data.index(blob), len(blob))

    event = Event.FromString(data)
    step = event.step
    time = event.wall_time or None
    kind = event.WhichOneof("what")
    if kind == "log_message":
        message = event.log_message
        run.console.write(
            "stderr" if message.level >= 40 else "stdout", message.message
        )
    elif kind == "session_log":
        run.observe_time(time)
        session = event.session_log
        run.state = {session.START: "running", session.STOP: "finished"}.get(
            session.status, run.state
        )
    if kind != "summary":
        return
    run.observe_time(time)
    for index, item in enumerate(event.summary.value):
        tag = item.tag
        # TensorFlow can omit repeated metadata after the first step.
        if item.HasField("metadata"):
            plugin = item.metadata.plugin_data
            name, content = plugin.plugin_name, plugin.content
            if name in ("images", "audio", "histograms", "mesh", "text"):
                run.plugins[tag] = name, content
            else:
                run.plugins.pop(tag, None)
        else:
            name, content = run.plugins.get(tag, ("", b""))
        value = item.WhichOneof("value")
        if name == "hparams":
            read_hparams(content, run)
        elif value in ("image", "audio"):
            blob = (
                item.image.encoded_image_string
                if value == "image"
                else item.audio.encoded_audio_string
            )
            if blob:
                run.add_media(tag, step, reference(blob), value)
        elif value == "histo":
            read_histogram(item.histo, tag, step, run)
        elif value == "simple_value":
            run.add(tag, step, time, item.simple_value)
        elif value == "tensor":
            tensor = item.tensor
            if name in ("images", "audio"):
                # Image tensors start with dimensions; audio pairs clips with labels.
                media = (
                    tensor.string_val[2:]
                    if name == "images"
                    else tensor.string_val[::2]
                )
                run.gallery(
                    tag,
                    step,
                    [reference(blob) for blob in media if blob],
                    "image" if name == "images" else "audio",
                )
            elif name == "text":
                for blob in tensor.string_val:
                    run.console.write(
                        "text", f"[{tag} · {step}] " + blob.decode(errors="replace")
                    )
            elif name == "histograms":
                values = tensor_values(tensor)
                if values and len(values) % 3 == 0:
                    run.histogram(tag, step, values[::3] + [values[-2]], values[2::3])
            elif name == "mesh":
                if Mesh.FromString(content).content_type == Mesh.VERTEX:
                    run.add_media(
                        tag,
                        step,
                        MediaRef(path, offset, len(data), index),
                        "pointcloud",
                    )
            else:
                run.add(tag, step, time, tensor_scalar(tensor))


def json_value(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return raw


def item_key(item):
    return "/".join(item.nested_key) if item.nested_key else item.key


def history_value(item):
    kind = item.WhichOneof("value")
    if kind is None:
        return json_value(item.value_json)
    if kind == "json":
        return json_value(item.json)
    if kind != "none":
        return getattr(item, kind)


def read_config(config, run):
    for item in config.update:
        key = item_key(item)
        if not key.startswith("_"):
            run.config[key] = config_text(json_value(item.value_json))
    for item in config.remove:
        run.config.pop(item_key(item), None)


def history_fields(row, prefix=""):
    for key, value in row.items():
        if isinstance(value, dict) and "_type" not in value:
            yield from history_fields(value, prefix + key + "/")
        else:
            yield prefix + key, value


def read_history(row, step, run):
    time = row.get("_timestamp")
    run.observe_time(time)
    # Older writers flatten media objects into keys such as "examples/_type".
    media = {
        key[:-6]: {}
        for key in row
        if key.endswith("/_type") and not key.startswith("_")
    }
    for key, value in history_fields(row):
        if key.startswith("_"):
            continue
        if isinstance(value, dict):
            media[key] = value
            continue
        if media:
            parent = key.rpartition("/")[0]
            while parent and parent not in media:
                parent = parent.rpartition("/")[0]
            if parent:
                media[parent][key[len(parent) + 1 :]] = value
                continue
        run.add(key, step, time, value)
    for key, item in media.items():
        kind = item["_type"]
        if kind == "histogram":
            run.histogram(key, step, item.get("bins", []), item.get("values", []))
        elif kind == "images/separated":
            run.gallery(key, step, item.get("filenames", []))
        elif kind in ("audio", "videos", "object3D"):
            field, medium = {
                "audio": ("audio", "audio"),
                "videos": ("videos", "video"),
                "object3D": ("objects", "pointcloud"),
            }[kind]
            run.gallery(
                key, step, [obj.get("path") for obj in item.get(field, [])], medium
            )
        elif kind in ("image-file", "audio-file", "video-file", "object3D-file"):
            medium = "pointcloud" if kind == "object3D-file" else kind[:-5]
            run.add_media(key, step, item.get("path"), medium)


def read_environment(env, run):
    for key, value in (
        ("os", env.os),
        ("python", env.python),
        ("gpu", env.gpu_type),
        ("cuda", env.cuda_version),
        ("gpuCount", env.gpu_count),
        ("commit", env.git.commit),
    ):
        if value:
            run.environment[key] = value
    run.host = run.host or env.host
    command = [part for part in (env.executable, env.program) if part] + list(env.args)
    if command:
        run.environment["command"] = shlex.join(command)


def timestamp(stamp):
    return stamp.seconds + stamp.nanos / 1e9


def read_wandb(data, run):
    record = Record.FromString(data)
    kind = record.WhichOneof("record_type")
    if kind == "history":
        history = record.history
        row = {item_key(item): history_value(item) for item in history.item}
        step = row.get(
            "_step", history.step.num if history.HasField("step") else run.next_step
        )
        run.next_step = step + 1
        read_history(row, step, run)
    elif kind == "run":
        meta = record.run
        run.name = meta.display_name or meta.run_id or run.name
        run.tags = list(meta.tags)
        run.group = meta.run_group
        run.job_type = meta.job_type
        run.project = meta.project
        run.host = meta.host or run.host
        if meta.HasField("start_time"):
            run.observe_time(timestamp(meta.start_time))
        run.state = "running"
        if meta.run_id:
            run.environment["runId"] = meta.run_id
        if meta.git.commit:
            run.environment["commit"] = meta.git.commit
        read_config(meta.config, run)
    elif kind == "environment":
        read_environment(record.environment, run)
    elif kind in ("output", "output_raw"):
        output = getattr(record, kind)
        run.console.write(
            "stdout" if output.output_type else "stderr",
            output.line,
            raw=kind == "output_raw",
        )
    elif kind == "output_logger":
        run.console.write("output", record.output_logger.line)
    elif kind == "metric":
        metric = record.metric
        name = metric.name or metric.glob_name
        if name and metric.step_metric:
            run.axes[name] = metric.step_metric
    elif kind == "exit":
        info = record.exit
        run.state = "failed" if info.exit_code or info.not_complete else "finished"
        run.runtime = (
            info.relative_time_ms / 1000
            if info.HasField("relative_time_ms")
            else info.runtime or None
        )
    elif kind == "config":
        read_config(record.config, run)
    elif kind == "stats":
        stats = record.stats
        time = timestamp(stats.timestamp) or None
        run.observe_time(time)
        for item in stats.item:
            run.add(
                "system/" + item.key,
                max(0, run.next_step - 1),
                time,
                json_value(item.value_json),
            )
