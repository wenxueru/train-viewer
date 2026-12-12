"""Record framing and the protobuf wire types used by both log formats."""
import struct


def varint(data, pos):
    result = 0
    for shift in range(0, 70, 7):
        if pos >= len(data):
            break
        byte = data[pos]
        pos += 1
        result |= (byte & 127) << shift
        if byte < 128:
            return result, pos
    raise ValueError("Invalid protobuf integer")


def fields(data):
    pos = 0
    while pos < len(data):
        tag, pos = varint(data, pos)
        wire = tag & 7
        if wire == 0:
            value, pos = varint(data, pos)
        elif wire == 2:
            size, pos = varint(data, pos)
            value = data[pos:pos + size]
            if len(value) != size:
                raise ValueError("Incomplete protobuf field")
            pos += size
        elif wire in (1, 5):
            fmt = "<d" if wire == 1 else "<f"
            value = struct.unpack_from(fmt, data, pos)[0]
            pos += struct.calcsize(fmt)
        else:
            raise ValueError("Unsupported protobuf wire type")
        yield tag >> 3, value


def tensorboard_records(stream, end):
    # A TFRecord has a length, length CRC, data and data CRC. Resume only
    # after the trailing CRC so a concurrent writer can finish the last event.
    while stream.tell() + 16 <= end:
        size, = struct.unpack("<Q", stream.read(8))
        if size > end - stream.tell() - 8:
            return
        stream.seek(4, 1)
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
