"""Search captured console output without sending the whole transcript to the browser."""

import re
import zlib
from collections import deque

ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


class Console:
    def __init__(self):
        self.blocks = []
        self.tail = bytearray()
        self.pending = {}
        self.trailing_cr = set()

    def write(self, channel, text, raw=False):
        # W&B raw writes often contain just a newline or part of a line.
        if channel in self.trailing_cr:
            self.trailing_cr.remove(channel)
            text = text.removeprefix("\n")
        if raw and text.endswith("\r"):
            self.trailing_cr.add(channel)
        text = self.pending.pop(channel, "") + text
        lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        last = lines.pop()
        if last:
            if raw and len(last) < 65536:
                self.pending[channel] = last
            else:
                lines.append(last)
        for line in lines:
            self.tail.extend((channel + " " + line + "\n").encode())
            if len(self.tail) >= 65536:
                self.blocks.append(zlib.compress(self.tail, 1))
                self.tail.clear()

    def lines(self, path, wandb):
        if self.blocks or self.tail or self.pending:
            blocks, tail, pending = (
                self.blocks.copy(),
                self.tail.decode(),
                list(self.pending.items()),
            )
            for block in blocks:
                for row in zlib.decompress(block).decode().split("\n")[:-1]:
                    yield row.split(" ", 1)
            for row in tail.split("\n")[:-1]:
                yield row.split(" ", 1)
            yield from pending
            if wandb:
                return
        # Never accept a file path from a browser or from the log payload.
        directory = path.parent / "files" if wandb else path
        if directory.resolve() != directory:
            return
        sources = ["output"] if wandb else ["stdout", "stderr", "output"]
        for channel in sources:
            source = directory / (channel + ".log")
            if not source.is_symlink() and source.is_file():
                with source.open(encoding="utf-8", errors="replace") as stream:
                    for line in stream:
                        yield channel, line.rstrip("\r\n")

    def page(self, path, wandb, search="", channel="", start=None):
        size = 250
        rows = deque(maxlen=size)
        count = 0
        query = search.casefold()
        for number, (kind, line) in enumerate(self.lines(path, wandb), 1):
            if channel and kind != channel:
                continue
            line = ANSI.sub("", line)
            if query and query not in line.casefold():
                continue
            if start is None or start <= count < start + size:
                rows.append((number, kind, line))
            count += 1
        if start is None:
            start = max(0, count - size)
        elif start == 0 and count > size and count % size:
            # Pages are anchored to the newest line, so only the oldest can be short.
            rows = list(rows)[: count % size]
        return {"lines": list(rows), "total": count, "size": size, "start": start}
