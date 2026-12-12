"""Decode scalar summaries, run metadata, histograms and media references."""
import json
import shlex
import struct

from .records import fields, varint


def text(value):
    return value.decode("utf-8", errors="replace")


# TensorFlow DataType -> (little-endian tensor_content type, typed value field).
_DTYPES = {
    1: ("f", 5), 2: ("d", 6), 3: ("i", 7), 4: ("B", 7), 5: ("h", 7),
    6: ("b", 7), 9: ("q", 10), 10: ("?", 11), 17: ("H", 7),
    19: ("e", 13), 22: ("I", 16), 23: ("Q", 17),
}


def tensor_scalar(data):
    tensor = dict(fields(data))
    dtype = _DTYPES.get(tensor.get(1))
    if not dtype:
        return
    for key, dim in fields(tensor.get(2, b"")):
        if key == 2 and dict(fields(dim)).get(1, 0) != 1:
            return
    fmt, index = dtype
    if 4 in tensor:
        return struct.unpack("<" + fmt, tensor[4])[0]
    value = tensor.get(index, 0)
    if isinstance(value, bytes):
        if fmt in ("f", "d"):
            return struct.unpack("<" + fmt, value)[0]
        value = varint(value, 0)[0]
    if fmt == "e":
        return struct.unpack("<e", struct.pack("<H", value & 65535))[0]
    if fmt in ("i", "q", "h", "b") and value >= 1 << 63:
        value -= 1 << 64
    return value


def numbers(parts, field, fmt):
    """Read packed or unpacked float/double repeated fields."""
    values = []
    for key, raw in parts:
        if key == field:
            if isinstance(raw, bytes):
                values.extend(item[0] for item in struct.iter_unpack("<" + fmt, raw))
            else:
                values.append(raw)
    return values


def tensor_values(data):
    parts = list(fields(data))
    tensor = dict(parts)
    dtype = tensor.get(1)
    if dtype not in (1, 2):
        return []
    fmt, typed = _DTYPES[dtype]
    return numbers(parts, 4 if 4 in tensor else typed, fmt)


def point_cloud(data):
    values = tensor_values(data)
    return [values[i:i + 3] for i in range(0, len(values) - 2, 3)]


def read_histogram(data, tag, step, run):
    parts = list(fields(data))
    summary = dict(parts)
    limits = numbers(parts, 6, "d")
    counts = numbers(parts, 7, "d")
    # A leading empty bucket can encode an explicit finite lower edge.
    if counts and counts[0] == 0 and limits and limits[-1] < 1e308 and limits[0] > -1e308:
        run.histogram(tag, step, limits, counts[1:])
        return
    occupied = [i for i, count in enumerate(counts) if count > 0]
    if occupied:
        # Old histogram records use extreme open-ended bucket boundaries.
        left, right = occupied[0], occupied[-1]
        edges = [summary.get(1, 0)] + limits[left:right] + [summary.get(2, 0)]
        run.histogram(tag, step, edges, counts[left:right + 1])


def config_text(value):
    # TensorBoard hparams encode even integral values as doubles. Keep group
    # keys stable when comparing them with W&B JSON integers.
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


def read_hparams(data, run):
    for field, info in fields(data):
        if field == 3:
            for key, value in fields(info):
                if key == 1:
                    entry = dict(fields(value))
                    for kind, raw in fields(entry.get(2, b"")):
                        if kind == 3:
                            raw = text(raw)
                        elif kind == 4:
                            raw = bool(raw)
                        elif kind != 2:
                            continue
                        run.config[text(entry.get(1, b""))] = config_text(raw)
                elif key == 4:
                    run.group = text(value)
                elif key == 5:
                    run.observe_time(value)
        elif field == 4:
            end = dict(fields(info))
            run.state = {1: "finished", 2: "failed", 3: "running"}.get(end.get(1), "unknown")
            run.observe_time(end.get(2))


def read_event(data, run, path, offset):
    # Keep byte ranges, not media payloads, in the timeline.
    def reference(blob):
        return path, offset + data.index(blob), len(blob)

    event = dict(fields(data))
    step = event.get(2, 0)
    if step >= 1 << 63:
        step -= 1 << 64
    if 5 in event or 7 in event:
        run.observe_time(event.get(1))
    if 6 in event:
        message = dict(fields(event[6]))
        run.console.write("stderr" if message.get(1, 0) >= 40 else "stdout", text(message.get(2, b"")))
    if 7 in event:
        status = dict(fields(event[7])).get(1)
        run.state = {1: "running", 2: "finished"}.get(status, run.state)
    for field, raw in fields(event.get(5, b"")):
        if field != 1:
            continue
        item = dict(fields(raw))
        tag = text(item.get(1, b""))
        # TensorFlow writers can omit repeated plugin metadata after the first step.
        if 9 in item:
            metadata = dict(fields(item[9]))
            plugin = dict(fields(metadata.get(1, b"")))
            if plugin.get(1) in (b"images", b"audio", b"histograms", b"mesh", b"text"):
                run.plugins[tag] = plugin
        else:
            plugin = run.plugins.get(tag, {})
        name = plugin.get(1)
        if name == b"hparams":
            read_hparams(plugin.get(2, b""), run)
        elif 4 in item or 6 in item:
            kind = "image" if 4 in item else "audio"
            blob = dict(fields(item.get(4) or item.get(6, b""))).get(4)
            if blob:
                run.add_media(tag, step, reference(blob), kind)
        elif 5 in item:
            read_histogram(item[5], tag, step, run)
        elif 8 in item:
            if name in (b"images", b"audio"):
                blobs = [v for k, v in fields(item[8]) if k == 8]
                # Image tensors start with dimensions; audio pairs clips with labels.
                media = blobs[2:] if name == b"images" else blobs[::2]
                kind = "image" if name == b"images" else "audio"
                run.gallery(tag, step, [reference(blob) for blob in media if blob], kind)
            elif name == b"text":
                for k, blob in fields(item[8]):
                    if k == 8:
                        run.console.write("text", f"[{tag} · {step}] " + text(blob))
            elif name == b"histograms":
                values = tensor_values(item[8])
                if values and len(values) % 3 == 0:
                    run.histogram(tag, step, values[::3] + [values[-2]], values[2::3])
            elif name == b"mesh":
                mesh = dict(fields(plugin.get(2, b"")))
                if mesh.get(3) == 1:
                    run.add_media(tag, step, reference(item[8]), "pointcloud")
            else:
                run.add(tag, step, event.get(1), tensor_scalar(item[8]))
        elif 2 in item:
            run.add(tag, step, event.get(1), item[2])


def wandb_item(data):
    keys = []
    value = None
    for field, raw in fields(data):
        if field in (1, 2):
            keys.append(text(raw))
        elif field == 4:
            value = bool(raw)
        elif field == 5:
            value = (raw >> 1) ^ -(raw & 1)
        elif field == 6:
            value = raw
        elif field == 7:
            value = text(raw)
        elif field in (8, 16):
            try:
                value = json.loads(raw)
            except ValueError:
                value = text(raw)
    return "/".join(keys), value


def read_config(data, run):
    for field, raw in fields(data):
        if field not in (1, 2):
            continue
        key, val = wandb_item(raw)
        if field == 2:
            run.config.pop(key, None)
        elif not key.startswith("_"):
            run.config[key] = config_text(val)


def read_history(row, step, run):
    run.observe_time(row.get("_timestamp"))
    # W&B can store a media item as a JSON object or flatten it into nested keys.
    media = {}
    for key, value in row.items():
        if key.endswith("/_type"):
            prefix = key[:-6]
            media[prefix] = {name[len(prefix) + 1:]: val for name, val in row.items()
                             if name.startswith(prefix + "/")}
        elif isinstance(value, dict) and "_type" in value:
            media[key] = value
    for key, item in media.items():
        kind = item["_type"]
        if kind == "histogram":
            run.histogram(key, step, item.get("bins", []), item.get("values", []))
        elif kind == "images/separated":
            run.gallery(key, step, item.get("filenames", []))
        elif kind in ("audio", "videos", "object3D"):
            field, medium = {"audio": ("audio", "audio"), "videos": ("videos", "video"),
                             "object3D": ("objects", "pointcloud")}[kind]
            run.gallery(key, step, [obj.get("path") for obj in item.get(field, [])], medium)
        elif kind in ("image-file", "audio-file", "video-file", "object3D-file"):
            medium = "pointcloud" if kind == "object3D-file" else kind[:-5]
            run.add_media(key, step, item.get("path"), medium)
    for key, value in row.items():
        if key.startswith("_") or any(key.startswith(prefix + "/") for prefix in media):
            continue
        run.add(key, step, row.get("_timestamp"), value)


def timestamp(data):
    stamp = dict(fields(data))
    return stamp.get(1, 0) + stamp.get(2, 0) / 1e9


def read_environment(data, run):
    parts = list(fields(data))
    values = dict(parts)
    for index, key in [(1, "os"), (2, "python"), (18, "gpu"), (25, "cuda")]:
        if index in values:
            run.environment[key] = text(values[index])
    if 19 in values:
        run.environment["gpuCount"] = values[19]
    if 12 in values and not run.host:
        run.host = text(values[12])
    command = [text(values[k]) for k in (14, 6) if k in values]
    command.extend(text(value) for key, value in parts if key == 5)
    if command:
        run.environment["command"] = shlex.join(command)
    commit = dict(fields(values.get(9, b""))).get(2)
    if commit:
        run.environment["commit"] = text(commit)


def read_wandb(data, run):
    for field, raw in fields(data):
        if field == 17:
            parts = list(fields(raw))
            meta = dict(parts)
            run.name = text(meta.get(8) or meta.get(1, b"")) or run.name
            run.tags = [text(value) for key, value in parts if key == 10]
            run.group = text(meta.get(6, b""))
            run.job_type = text(meta.get(7, b""))
            run.project = text(meta.get(3, b""))
            run.host = text(meta.get(13, b""))
            if 17 in meta:
                run.observe_time(timestamp(meta[17]))
            run.state = "running"
            if 1 in meta:
                run.environment["runId"] = text(meta[1])
            commit = dict(fields(meta.get(21, b""))).get(2)
            if commit:
                run.environment["commit"] = text(commit)
            read_config(meta.get(4, b""), run)
        elif field == 26:
            read_environment(raw, run)
        elif field in (4, 13):
            output = dict(fields(raw))
            run.console.write("stdout" if output.get(1) else "stderr",
                              text(output.get(3, b"")), raw=field == 13)
        elif field == 27:
            run.console.write("output", text(dict(fields(raw)).get(1, b"")))
        elif field == 12:
            metric = dict(fields(raw))
            name = text(metric.get(1) or metric.get(2, b""))
            if name and 4 in metric:
                run.axes[name] = text(metric[4])
        elif field == 18:
            exit_info = dict(fields(raw))
            run.state = "failed" if exit_info.get(1) or exit_info.get(3) else "finished"
            run.runtime = exit_info[4] / 1000 if 4 in exit_info else exit_info.get(2)
        elif field == 5:
            read_config(raw, run)
        elif field == 7:
            stats = list(fields(raw))
            time = timestamp(dict(stats).get(2, b""))
            run.observe_time(time or None)
            for index, item in stats:
                if index == 3:
                    key, val = wandb_item(item)
                    run.add("system/" + key, max(0, run.next_step - 1), time or None, val)
        elif field == 2:
            row = {}
            step = run.next_step
            for index, item in fields(raw):
                if index == 1:
                    key, value = wandb_item(item)
                    row[key] = value
                elif index == 2:
                    step = dict(fields(item)).get(1, 0)
            step = row.get("_step", step)
            run.next_step = step + 1
            read_history(row, step, run)
