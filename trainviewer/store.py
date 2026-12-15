"""Incremental read-only index. TensorBoard shards in one directory form one run."""

import json
import math
import os
import re
import struct
from pathlib import Path

from google.protobuf.message import DecodeError

from .console import Console
from .readers import point_cloud, read_event, read_wandb
from .records import tensorboard_records, wandb_records


class Series:
    """Keep extrema per time bucket and a live tail, with bounded memory."""

    def __init__(self):
        self.count = 0
        self.width = 2
        self._points = []
        self._tail = []

    @staticmethod
    def extremes(bucket):
        if len(bucket) == 2:
            return bucket
        # Preserve recording order, including when a resumed run resets its step.
        lo = min(range(len(bucket)), key=lambda i: bucket[i][1])
        hi = max(range(len(bucket)), key=lambda i: bucket[i][1])
        if lo == hi:
            return [bucket[0], bucket[-1]]
        return [bucket[i] for i in sorted((lo, hi))]

    @property
    def points(self):
        return self._points + self._tail

    def append(self, point):
        self.count += 1
        if self.count == 1:
            self._points.append(point)
            return
        if (self.count - 2) % self.width == 0 and self._tail:
            self._points.extend(self.extremes(self._tail))
            self._tail = []
        if len(self._points) == 4097:
            # Double the bucket width for both old and incoming samples.
            old = self._points
            self._points = [old[0]]
            for i in range(1, len(old), 4):
                self._points.extend(self.extremes(old[i : i + 4]))
            self.width *= 2
        self._tail.append(point)
        if len(self._tail) > 3:
            self._tail = self.extremes(self._tail[:-1]) + [point]


def discover(roots):
    files = set()
    for root in roots:
        if root.is_file():
            files.add(root)
            continue
        for base, dirs, names in os.walk(root):
            dirs[:] = [
                d
                for d in dirs
                if d not in (".git", ".venv", "node_modules", "__pycache__")
            ]
            for name in names:
                if name.endswith(".wandb") or "tfevents." in name:
                    path = Path(base) / name
                    if not path.is_symlink() and path.is_file():
                        files.add(path)
    groups = {}
    for path in sorted(files):
        wandb = path.suffix == ".wandb"
        if wandb or "tfevents." in path.name:
            groups.setdefault((path if wandb else path.parent, wandb), []).append(path)
    return groups


def finite(value):
    return isinstance(value, (int, float)) and math.isfinite(value)


class Timeline:
    """Sample long histories uniformly, always retaining the latest frame."""

    def __init__(self, limit):
        self.limit = limit
        self.stride = 1
        self.count = 0
        self.items = []

    def add(self, item):
        if self.count and (self.count - 1) % self.stride:
            self.items.pop()
        if len(self.items) >= self.limit:
            self.items = self.items[::2]
            self.stride *= 2
        self.items.append(item)
        self.count += 1


_MEDIA_DIR = {
    "image": "images",
    "video": "videos",
    "audio": "audio",
    "pointcloud": "object3D",
}


def media_mime(data, kind):
    if kind == "image":
        if data.startswith(b"\x89PNG"):
            return "image/png"
        if data.startswith(b"\xff\xd8"):
            return "image/jpeg"
        if data.startswith(b"GIF8"):
            return "image/gif"
        if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
            return "image/webp"
    if kind == "audio":
        if data.startswith(b"RIFF") and data[8:12] == b"WAVE":
            return "audio/wav"
        if data.startswith(b"OggS"):
            return "audio/ogg"
        if data.startswith(b"fLaC"):
            return "audio/flac"
        if data.startswith((b"ID3", b"\xff\xfb", b"\xff\xf3", b"\xff\xf2")):
            return "audio/mpeg"
    if kind == "video":
        if data[4:8] == b"ftyp":
            return "video/mp4"
        if data.startswith(b"\x1a\x45\xdf\xa3"):
            return "video/webm"
    raise ValueError("Unsupported media encoding")


class Block:
    """Byte offsets and axis extents of up to 256 complete source records."""

    def __init__(self, path, start, step):
        self.path = path
        self.start = self.end = start
        self.step = step
        self.count = 0
        self.bounds = {}

    def observe(self, axis, value):
        bounds = self.bounds.get(axis)
        if bounds is None:
            self.bounds[axis] = [value, value]
        elif value < bounds[0]:
            bounds[0] = value
        elif value > bounds[1]:
            bounds[1] = value

    def overlaps(self, axis, low, high):
        extent = self.bounds.get(axis)
        return extent and extent[0] <= high and extent[1] >= low


class Run:
    def __init__(self, path, wandb, label):
        self.path = path
        self.wandb = wandb
        self.label = label
        self.name = path.stem if wandb else (path.name if label == "." else label)
        self.group = ""
        self.tags = []
        self.host = ""
        self.state = "unknown"
        self.project = ""
        self.job_type = ""
        self.config = {}
        self.metrics = {}
        self.axes = {}
        self.environment = {}
        self.console = Console()
        self.blocks = []
        self.block = None
        self.images = {}
        self.media = {}
        self.plugins = {}
        self.histograms = {}
        self.next_step = 0
        self.cursors = {}
        self.error = None
        self.decode_error = None
        self.start = None
        self.end = None
        self.runtime = None

    def observe_time(self, time):
        if finite(time):
            self.start = time if self.start is None else min(self.start, time)
            self.end = time if self.end is None else max(self.end, time)

    def add(self, key, step, time, value):
        if not key or not finite(value) or not finite(step):
            return
        if not finite(time):
            time = None
        if self.block:
            self.block.observe("step", step)
            if time is not None:
                self.block.observe("wall", time)
            self.block.observe("metric:" + key, value)
        if key not in self.metrics:
            self.metrics[key] = Series()
        self.metrics[key].append((step, float(value), time))

    def histogram(self, tag, step, edges, counts):
        if not counts or len(edges) != len(counts) + 1 or not finite(step):
            return
        if not all(map(finite, edges)) or not all(map(finite, counts)):
            return
        if len(counts) > 512:
            stride = math.ceil(len(counts) / 512)
            edges = edges[:-1:stride] + [edges[-1]]
            counts = [
                sum(counts[i : i + stride]) for i in range(0, len(counts), stride)
            ]
        if tag not in self.histograms:
            self.histograms[tag] = Timeline(256)
        self.histograms[tag].add({"step": step, "edges": edges, "counts": counts})

    def gallery(self, tag, step, sources, kind="image"):
        prefix = tag + " · "
        for old in list(self.images):
            if old.startswith(prefix):
                del self.images[old]
        for index, source in enumerate(sources, 1):
            self.add_media(prefix + str(index), step, source, kind)

    def add_media(self, tag, step, source, kind="image"):
        if not source or not finite(step):
            return
        if self.wandb:
            if not isinstance(source, str):
                return
            if kind == "pointcloud" and not source.endswith(".pts.json"):
                return
            folder = _MEDIA_DIR[kind]
            if not source.startswith(f"media/{folder}/") or ".." in Path(source).parts:
                return
            source = self.path.parent / "files" / source
            if kind == "video" and source.suffix.lower() == ".gif":
                kind = "image"
        if tag not in self.media:
            self.media[tag] = Timeline(2048)
        self.media[tag].add((step, kind, source))
        if kind == "image":
            self.images[tag] = (step, source)

    def media_data(self, tag, index, step=None):
        items = self.media[tag].items
        if step is not None and (
            not -len(items) <= index < len(items) or items[index][0] != step
        ):
            index = next((i for i, entry in enumerate(items) if entry[0] == step), None)
            if index is None:
                raise KeyError(step)
        _, kind, source = items[index]
        if isinstance(source, Path):
            # Check at request time too, in case a media file has been replaced.
            root = self.path.parent / "files" / "media"
            if (
                source.resolve(strict=True) != source
                or not source.is_relative_to(root)
                or not source.is_file()
            ):
                raise ValueError("Invalid media path")
            data = source.read_bytes()
        else:
            path = source.path
            if path.resolve(strict=True) != path or path not in self.cursors:
                raise ValueError("Invalid event file")
            with path.open("rb") as stream:
                stream.seek(source.offset)
                data = stream.read(source.size)
        if kind == "pointcloud":
            if self.wandb:
                if not data.lstrip().startswith((b"[", b"{")):
                    raise ValueError("Invalid point cloud")
            else:
                data = json.dumps(
                    point_cloud(data, source.tensor_index), allow_nan=False
                ).encode()
            return data, "application/json"
        return data, media_mime(data, kind)

    def _records(self, stream, end):
        read = wandb_records if self.wandb else tensorboard_records
        return read(stream, end)

    def _decode(self, payload, path, pos):
        try:
            if self.wandb:
                read_wandb(payload, self)
            else:
                read_event(payload, self, path, pos + 12)
        except (
            DecodeError,
            ValueError,
            OverflowError,
            TypeError,
            AttributeError,
            RecursionError,
            struct.error,
        ) as error:
            # Framing succeeded. Retrying this payload would duplicate values
            # decoded before the error and permanently hide later records.
            self.decode_error = f"{path.name} at byte {pos}: {error}"

    def update(self, files):
        stats = {path: path.stat() for path in files}
        # Only the last indexed shard can grow without reordering later samples.
        seen = list(self.cursors)
        if seen != files[: len(seen)] or any(
            stats[p].st_ino != ino
            or stats[p].st_size < size
            or (stats[p].st_size > size and p != seen[-1])
            or (stats[p].st_size == size and stats[p].st_mtime_ns != mtime)
            for p, (ino, size, mtime, _) in self.cursors.items()
        ):
            self.__init__(self.path, self.wandb, self.label)
        changed = False
        for path, stat in stats.items():
            old = self.cursors.get(path)
            if old and stat.st_size == old[1]:
                continue
            changed = True
            if not self.wandb and not self.host:
                match = re.search(
                    r"tfevents\.\d+\.([^/]+?)(?:\.\d+\.\d+(?:\.|$)|$)", path.name
                )
                if match:
                    self.host = match.group(1)
            pos = old[3] if old else 0
            size = stat.st_size
            with path.open("rb", buffering=256 * 1024) as stream:
                stream.seek(pos)
                try:
                    for payload in self._records(stream, size):
                        if (
                            not self.block
                            or self.block.path != path
                            or self.block.count == 256
                        ):
                            self.block = Block(path, pos, self.next_step)
                            self.blocks.append(self.block)
                        self._decode(payload, path, pos)
                        pos = stream.tell()
                        self.block.end = pos
                        self.block.count += 1
                except OSError:
                    # Retry unread bytes even when the writer has already stopped.
                    size = pos
                    raise
                finally:
                    self.cursors[path] = (stat.st_ino, size, stat.st_mtime_ns, pos)
        if changed:
            self.error = self.decode_error
        return changed

    def window(self, keys, axis, low, high):
        if axis == "time":
            axis = "wall"
            low += self.start or 0
            high += self.start or 0
        # Include neighboring blocks to preserve boundary segments and warm up smoothing.
        blocks = self.blocks.copy()
        selected = set()
        for i, block in enumerate(blocks):
            if block.overlaps(axis, low, high):
                selected.update((i - 1, i, i + 1))
        detail = Detail(self, keys)
        spans = []
        for i, block in enumerate(blocks):
            if i not in selected:
                continue
            if (
                spans
                and spans[-1][0].path == block.path
                and spans[-1][1] == block.start
            ):
                spans[-1] = (spans[-1][0], block.end)
            else:
                spans.append((block, block.end))
        for block, end in spans:
            if block.path.resolve(strict=True) != block.path:
                raise ValueError("Invalid log path")
            detail.next_step = block.step
            pos = block.start
            with block.path.open("rb") as stream:
                stream.seek(pos)
                for payload in self._records(stream, end):
                    detail._decode(payload, block.path, pos)
                    pos = stream.tell()
        return detail._metric_data()

    def _metric_data(self):
        return {
            "metrics": {key: series.points for key, series in self.metrics.items()},
            "sampled": [
                key for key, series in self.metrics.items() if series.width > 2
            ],
        }

    def describe(self):
        duration = self.runtime
        if duration is None and self.start is not None:
            duration = self.end - self.start
        return {
            "id": self.label,
            "name": self.name,
            "format": "W&B" if self.wandb else "TensorBoard",
            "group": self.group,
            "tags": self.tags,
            "host": self.host,
            "state": self.state,
            "project": self.project,
            "jobType": self.job_type,
            "duration": duration if finite(duration) else None,
            "axes": self.axes,
            "environment": self.environment,
            "config": self.config,
            "start": self.start,
            "error": self.error,
            **self._metric_data(),
            "images": {tag: pair[0] for tag, pair in self.images.items()},
            "media": {
                tag: [{"step": step, "kind": kind} for step, kind, _ in history.items]
                for tag, history in self.media.items()
            },
            "histograms": {
                tag: history.items for tag, history in self.histograms.items()
            },
        }


class Detail(Run):
    """Replay only the scalar fields used by the zoomed chart."""

    def __init__(self, source, keys):
        super().__init__(source.path, source.wandb, source.label)
        self.plugins = source.plugins.copy()
        self.keys = keys

    def add(self, key, step, time, value):
        if key in self.keys:
            super().add(key, step, time, value)


class Store:
    def __init__(self, roots):
        self.roots = [p.resolve() for p in roots]
        self.base = Path(
            os.path.commonpath([p.parent if p.is_file() else p for p in self.roots])
        )
        self.runs = {}

    def refresh(self):
        """Return the IDs of new, updated and removed runs."""
        groups = discover(self.roots)
        updated = {}
        changed = set()
        for (path, wandb), files in groups.items():
            label = str(path.relative_to(self.base))
            run = self.runs.get(label)
            if not run:
                run = Run(path, wandb, label)
            try:
                if run.update(files):
                    changed.add(label)
            except (OSError, ValueError, struct.error) as error:
                run.error = str(error)
                changed.add(label)
            updated[label] = run
        changed |= self.runs.keys() ^ updated.keys()
        self.runs = updated
        return changed
