"""Read complete log records up to a stable end offset while training continues."""

import struct
from pathlib import Path

from google.protobuf import descriptor_pool, message_factory
from google.protobuf.descriptor_pb2 import FileDescriptorSet

# Keep the SDK schema versions independent of any training libraries in this process.
_pool = descriptor_pool.DescriptorPool()
for _schema in FileDescriptorSet.FromString(
    Path(__file__).with_name("logs.pb").read_bytes()
).file:
    _pool.Add(_schema)


def _message(name):
    return message_factory.GetMessageClass(_pool.FindMessageTypeByName(name))


Event = _message("tensorboard.Event")
HParams = _message("tensorboard.hparams.HParamsPluginData")
Mesh = _message("tensorboard.mesh.MeshPluginData")
Record = _message("wandb_internal.Record")
DTYPES = _pool.FindEnumTypeByName("tensorboard.DataType").values_by_number


def tensorboard_records(stream, end):
    # A TFRecord has a length, length CRC, data and data CRC. Resume only
    # after the trailing CRC so a concurrent writer can finish the last event.
    remaining = end - stream.tell()
    while remaining >= 16:
        (size,) = struct.unpack("<Q4x", stream.read(12))
        remaining -= size + 16
        if remaining < 0:
            return
        data = stream.read(size)
        if len(stream.read(4)) < 4:
            return
        yield data


def wandb_records(stream, end):
    if not stream.tell():
        if end < 7:
            return
        if stream.read(7)[:4] != b":W&B":
            raise ValueError("Invalid W&B file header")

    # Each 32 KiB block contains complete records or first/middle/last fragments.
    parts = []
    while stream.tell() + 7 <= end:
        left = 32768 - stream.tell() % 32768
        if left < 7:
            stream.seek(left, 1)
            continue
        _, size, kind = struct.unpack("<IHB", stream.read(7))
        if size > left - 7:
            raise ValueError("Invalid W&B block length")
        if stream.tell() + size > end:
            return
        chunk = stream.read(size)
        if len(chunk) < size:
            return
        if kind == 1:
            yield chunk
        elif kind == 2:
            parts = [chunk]
        elif parts and kind in (3, 4):
            parts.append(chunk)
            if kind == 4:
                yield b"".join(parts)
                parts.clear()
        elif kind == 0 and size == 0:
            stream.seek(left - 7, 1)
        else:
            raise ValueError("Invalid W&B record fragment")
