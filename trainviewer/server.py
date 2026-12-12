"""Local dashboard server shared by the command line and the VS Code extension."""
import argparse
import errno
import gzip
import json
import os
import re
import secrets
import sqlite3
import sys
import tempfile
import threading
import time
import webbrowser
from contextlib import closing
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from .store import Store

WEB = Path(__file__).with_name("web")
ASSETS = {"": "text/html", "index.html": "text/html", "mark.svg": "image/svg+xml"}


def reject_constant(value):
    # Python accepts NaN and Infinity by default, but browsers cannot parse them.
    raise ValueError(value)


class Workspace:
    """One saved workspace per set of log paths, shared by all local processes."""

    def __init__(self, roots):
        state = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state"))
        self.path = state / "trainviewer" / "workspaces.sqlite3"
        self.key = json.dumps(sorted({os.path.normcase(p.resolve()) for p in roots}))

    def access(self, body=None, expected=None):
        if body is None and not self.path.exists():
            return 200, '"0"', b"{}"
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS workspaces "
                       "(roots TEXT PRIMARY KEY, version INTEGER, body BLOB)")
            if body is not None:
                # Hold the write lock from version check through commit, across ports.
                db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT version, body FROM workspaces WHERE roots = ?",
                             (self.key,)).fetchone()
            version, saved = row or (0, b"{}")
            tag = f'"{version}"'
            if body is None:
                return 200, tag, saved
            if expected != tag:
                return 412, tag, saved
            db.execute("INSERT OR REPLACE INTO workspaces VALUES (?, ?, ?)",
                       (self.key, version + 1, body))
            db.commit()
            return 200, f'"{version + 1}"', body


class Dashboard(ThreadingHTTPServer):
    def __init__(self, roots, port):
        self.store = Store(roots)
        self.workspace = Workspace(roots)
        self.lock = threading.Lock()
        self.session = secrets.token_hex(12)
        self.version = 0
        self.checked = 0
        self.title = ", ".join(p.name or str(p) for p in roots)
        super().__init__(("127.0.0.1", port), Handler)

    def snapshot(self):
        with self.lock:
            if time.monotonic() - self.checked >= 0.5 or not self.version:
                if self.store.refresh() or not self.version:
                    self.version += 1
                    data = {"title": self.title, "runs": [r.describe() for r in self.store.runs.values()]}
                    self.body = gzip.compress(json.dumps(data, separators=(",", ":"), allow_nan=False).encode(), 1)
                self.checked = time.monotonic()
            return f'"{self.session}-{self.version}"', self.body


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data, mime, status=200, **headers):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'")
        self.send_header("Content-Length", str(len(data)))
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            # Browsers cancel in-flight media requests when scrubbing.
            pass

    def local_host(self):
        return re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::\d+)?", self.headers.get("Host", ""), re.I)

    def workspace(self, body=None):
        try:
            status, tag, data = self.server.workspace.access(body, self.headers.get("If-Match"))
        except (OSError, sqlite3.Error):
            return self.send_error(500, "Cannot access saved workspace")
        self.reply(data, "application/json", status, ETag=tag)

    def do_PUT(self):
        origin = self.headers.get("Origin")
        if not self.local_host() or (origin and origin != "http://" + self.headers["Host"]):
            return self.send_error(403)
        if urlsplit(self.path).path != "/api/workspace":
            return self.send_error(404)
        if "If-Match" not in self.headers:
            return self.send_error(428)
        if self.headers.get_content_type() != "application/json":
            return self.send_error(415)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 4 * 1024 * 1024:
                return self.send_error(413)
            body = self.rfile.read(size)
            workspace = json.loads(body.decode("utf-8"), parse_constant=reject_constant)
            if len(body) != size or not isinstance(workspace, dict):
                return self.send_error(400)
        except (ValueError, RecursionError):
            return self.send_error(400)
        self.workspace(body)

    def media(self, request):
        query = parse_qs(request.query)
        try:
            index, step = -1, None
            if request.path == "/api/media":
                index = int(query["index"][0])
                if index < 0:
                    return self.send_error(404)
                if "step" in query:
                    step = float(query["step"][0])
            with self.server.lock:
                run = self.server.store.runs[query["id"][0]]
                data, mime = run.media_data(query["tag"][0], index, step)
        except (KeyError, IndexError, ValueError, OSError):
            return self.send_error(404)
        # Single byte ranges let audio and video elements seek in the browser.
        match = re.fullmatch(r"bytes=(\d{0,20})-(\d{0,20})", self.headers.get("Range", ""))
        if not match:
            return self.reply(data, mime, Accept_Ranges="bytes")
        first, last = match.groups()
        size = len(data)
        start = int(first) if first else max(0, size - int(last or 0))
        end = min(size - 1, int(last)) if first and last else size - 1
        if start > end:
            return self.reply(b"", mime, 416, Content_Range=f"bytes */{size}")
        self.reply(memoryview(data)[start:end + 1], mime, 206,
                   Accept_Ranges="bytes", Content_Range=f"bytes {start}-{end}/{size}")

    def run_data(self, path, query):
        params = parse_qs(query)

        def param(key, default=""):
            return params.get(key, [default])[0]

        try:
            # A refresh may rebuild a run in place when a log rotates.
            with self.server.lock:
                run = self.server.store.runs[param("id")]
                if path == "api/logs":
                    offset = param("start")
                    result = run.console.page(run.path, run.wandb, param("q"), param("channel"),
                                              max(0, int(offset)) if offset else None)
                else:
                    result = run.window(set(params["key"]), param("axis"),
                                        float(param("low")), float(param("high")))
        except KeyError:
            return self.send_error(404)
        except (ValueError, OSError):
            return self.send_error(400)
        data = json.dumps(result, allow_nan=False, separators=(",", ":")).encode()
        if "gzip" in self.headers.get("Accept-Encoding", ""):
            return self.reply(gzip.compress(data, 1), "application/json", Content_Encoding="gzip")
        self.reply(data, "application/json")

    def do_GET(self):
        if not self.local_host():
            return self.send_error(403)
        request = urlsplit(self.path)
        path = request.path.lstrip("/")
        if path in ASSETS:
            return self.reply((WEB / (path or "index.html")).read_bytes(), ASSETS[path] + "; charset=utf-8")
        if re.fullmatch(r"[\w.-]+\.(?:js|css)", path):
            asset = WEB / path
            if asset.is_file() and not asset.is_symlink():
                mime = "text/javascript" if path.endswith(".js") else "text/css"
                return self.reply(asset.read_bytes(), mime + "; charset=utf-8")
        if path == "api/session":
            return self.reply(self.server.session.encode(), "text/plain")
        if path == "api/workspace":
            return self.workspace()
        if path == "api/runs":
            tag, data = self.server.snapshot()
            if self.headers.get("If-None-Match") == tag:
                self.send_response(304)
                self.end_headers()
                return
            if "gzip" in self.headers.get("Accept-Encoding", ""):
                return self.reply(data, "application/json", ETag=tag, Content_Encoding="gzip")
            return self.reply(gzip.decompress(data), "application/json", ETag=tag)
        if path in ("api/logs", "api/window"):
            return self.run_data(path, request.query)
        if path in ("api/media", "api/image"):
            return self.media(request)
        self.send_error(404)


def running_port(directory, roots):
    for entry in directory.glob("*.json"):
        try:
            info = json.loads(entry.read_text())
            if info.get("protocol") != 3 or info["roots"] != roots:
                continue
            conn = HTTPConnection("127.0.0.1", info["port"], timeout=1)
            try:
                conn.request("GET", "/api/session")
                if conn.getresponse().read(64) == info["session"].encode():
                    return info["port"]
            finally:
                conn.close()
        except (OSError, ValueError, KeyError, HTTPException):
            continue


def main(extension=False):
    parser = argparse.ArgumentParser(prog="trainviewer", description="View TensorBoard and W&B training logs locally.")
    parser.add_argument("paths", nargs="*", default=["."], type=Path, help="log files or folders")
    parser.add_argument("--port", type=int, help="listen port (default: 6006, fall back to a free port)")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    roots = list(dict.fromkeys(Path(p).resolve() for p in args.paths))
    for path in roots:
        if not path.is_file() and not path.is_dir():
            parser.error(f"Path not found: {path}")
        if path.is_file() and path.suffix != ".wandb" and "tfevents." not in path.name:
            parser.error(f"Expected a .wandb or tfevents file: {path}")
    paths = sorted(map(str, roots))
    directory = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "trainviewer"
    if extension:
        port = running_port(directory, paths)
        if port:
            print(port, flush=True)
            return
    port = args.port if args.port is not None else (0 if extension else 6006)
    try:
        server = Dashboard(roots, port)
    except (OSError, OverflowError) as error:
        if args.port is not None or getattr(error, "errno", None) != errno.EADDRINUSE:
            parser.error(f"Cannot start server: {error}. Try --port 0 for a free port.")
        server = Dashboard(roots, 0)
    port = server.server_port
    url = f"http://127.0.0.1:{port}/"
    registration = None
    if extension:
        print(port, flush=True)

        def wait_for_editor():
            sys.stdin.buffer.read()
            server.shutdown()

        threading.Thread(target=wait_for_editor, daemon=True).start()
    else:
        # Only CLI servers outlive an editor window. Sharing a child tied to
        # another extension host's stdin would leave dangling panels on close.
        try:
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", dir=directory, suffix=".json", delete=False) as entry:
                registration = Path(entry.name)
                json.dump(dict(protocol=3, port=port, roots=paths, session=server.session), entry)
        except OSError as error:
            print(f"Service discovery unavailable: {error}", file=sys.stderr)
        print(f"Train Viewer  {url}", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if registration:
            registration.unlink(missing_ok=True)
