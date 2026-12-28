"""Local dashboard server shared by the command line and the VS Code extension."""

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
from collections import Counter
from contextlib import closing
from http.client import HTTPConnection
from http.client import HTTPException as ClientError
from pathlib import Path
from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIRequestHandler, WSGIServer

from werkzeug.exceptions import BadRequest, Forbidden, HTTPException, NotFound
from werkzeug.utils import send_from_directory
from werkzeug.wrappers import Request, Response

from .store import Store

WEB = Path(__file__).with_name("web")
ASSETS = {
    path.relative_to(WEB).as_posix()
    for path in WEB.rglob("*")
    if path.parent != WEB / "dist"
    and path.suffix in {".js", ".css", ".svg", ".html"}
    and path.is_file()
}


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
            db.execute(
                "CREATE TABLE IF NOT EXISTS workspaces (roots TEXT PRIMARY KEY, version INTEGER, body BLOB)"
            )
            if body is not None:
                # Hold the write lock from version check through commit, across ports.
                db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT version, body FROM workspaces WHERE roots = ?", (self.key,)
            ).fetchone()
            version, saved = row or (0, b"{}")
            tag = f'"{version}"'
            if body is None:
                return 200, tag, saved
            if expected != tag:
                return 412, tag, saved
            db.execute(
                "INSERT OR REPLACE INTO workspaces VALUES (?, ?, ?)",
                (self.key, version + 1, body),
            )
            db.commit()
            return 200, f'"{version + 1}"', body


class Handler(WSGIRequestHandler):
    def log_message(self, *args):
        pass


class Dashboard(ThreadingMixIn, WSGIServer):
    daemon_threads = True

    def __init__(self, roots, port):
        self.store = Store(roots)
        self.workspace = Workspace(roots)
        self.lock = threading.Lock()
        self.session = secrets.token_hex(12)
        self.version = 0
        self.checked = 0
        names = Counter(p.name or str(p) for p in roots)
        self.title = ", ".join(
            f"{name} × {n}" if n > 1 else name for name, n in names.items()
        )
        super().__init__(("127.0.0.1", port), Handler)
        self.set_app(self.handle_request_wsgi)

    def snapshot(self, request):
        with self.lock:
            if time.monotonic() - self.checked >= 0.5 or not self.version:
                changed = self.store.refresh()
                if changed or not self.version:
                    self.changed = changed
                    self.bodies = {}
                    self.version += 1
                self.checked = time.monotonic()
            tag = f"{self.session}-{self.version}"
            if request.if_none_match.contains_weak(tag):
                return tag, None
            # Only the immediately preceding revision can apply this update.
            runs = self.store.runs
            delta = (
                request.args.get("delta") == "1"
                and self.version > 1
                and request.if_none_match.contains_weak(
                    f"{self.session}-{self.version - 1}"
                )
                and not self.changed.issuperset(runs)
            )
            if delta not in self.bodies:
                items = [
                    run.describe()
                    for key, run in runs.items()
                    if not delta or key in self.changed
                ]
                data = {"title": self.title, "runs": items}
                if delta:
                    data["order"] = list(runs)
                body = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
                self.bodies[delta] = gzip.compress(body, 1)
            return tag, self.bodies[delta]

    def handle_request_wsgi(self, environ, start_response):
        request = Request(environ)
        try:
            response = self.dispatch(request)
        except HTTPException as error:
            response = error.get_response(environ)
        if "Cache-Control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'"
        )
        return response(environ, start_response)

    def dispatch(self, request):
        host = request.headers.get("Host", "")
        if not re.fullmatch(
            r"(?:127\.0\.0\.1|localhost)(?::\d+)?", host, re.IGNORECASE
        ):
            raise Forbidden()
        path = request.path
        if request.method == "PUT":
            if request.origin and request.origin != "http://" + host:
                raise Forbidden()
            if path != "/api/workspace":
                raise NotFound()
            return self.save_workspace(request)
        if request.method not in ("GET", "HEAD"):
            return Response(status=405)
        if path == "/api/session":
            return Response(self.session)
        if path == "/api/workspace":
            return self.workspace_response()
        if path == "/api/runs":
            tag, data = self.snapshot(request)
            if data is None:
                response = Response(status=304)
            else:
                response = json_response(request, data, compressed=True)
            response.set_etag(tag, weak=True)
            response.vary.add("Accept-Encoding")
            return response
        if path in ("/api/logs", "/api/window"):
            return self.run_data(request)
        if path in ("/api/media", "/api/image"):
            return self.media(request)
        name = path[1:] or "index.html"
        # Rebuilds change the entry page and asset names while the server is running.
        bundle = re.fullmatch(r"dist/dashboard-[A-Z0-9]+\.(js|css)", name)
        if name == "index.html" and (WEB / "dist/index.html").is_file():
            name = "dist/index.html"
        elif not bundle and name not in ASSETS:
            raise NotFound()
        if (WEB / name).is_symlink() or (WEB / name).parent.is_symlink():
            raise NotFound()
        response = send_from_directory(WEB, name, request.environ, conditional=False)
        if bundle:
            response.headers["Cache-Control"] = "private, max-age=31536000, immutable"
        # Static modules can be revalidated across reloads. Keep log data out of the cache.
        response.vary.add("Accept-Encoding")
        if request.accept_encodings["gzip"] and response.content_length > 1024:
            response.direct_passthrough = False
            response.set_data(
                gzip.compress(response.get_data(), compresslevel=1, mtime=0)
            )
            response.content_encoding = "gzip"
            response.set_etag(response.get_etag()[0] + "-gzip")
        return response.make_conditional(request)

    def workspace_response(self, body=None, expected=None):
        try:
            status, tag, data = self.workspace.access(body, expected)
        except (OSError, sqlite3.Error):
            return Response("Cannot access saved workspace", status=500)
        return Response(
            data, status=status, mimetype="application/json", headers={"ETag": tag}
        )

    def save_workspace(self, request):
        if "If-Match" not in request.headers:
            return Response(status=428)
        if request.mimetype != "application/json":
            return Response(status=415)
        if not 0 < (request.content_length or 0) <= 4 * 1024 * 1024:
            return Response(status=413)
        body = request.get_data()
        try:
            workspace = json.loads(body.decode("utf-8"), parse_constant=reject_constant)
        except (ValueError, RecursionError):
            raise BadRequest() from None
        if not isinstance(workspace, dict):
            raise BadRequest()
        return self.workspace_response(body, request.headers["If-Match"])

    def media(self, request):
        args = request.args
        try:
            index, step = -1, None
            if request.path == "/api/media":
                index = int(args["index"])
                if index < 0:
                    raise NotFound()
                if "step" in args:
                    step = float(args["step"])
            with self.lock:
                run = self.store.runs[args["id"]]
                data, mime = run.media_data(args["tag"], index, step)
        except (KeyError, IndexError, ValueError, OSError):
            raise NotFound() from None
        response = Response(data, content_type=mime)
        # Werkzeug rejects suffixes longer than the media instead of starting at byte zero.
        span = request.range
        if (
            span
            and span.units == "bytes"
            and len(span.ranges) == 1
            and span.ranges[0][0] < -len(data)
        ):
            request.environ["HTTP_RANGE"] = "bytes=0-"
        return response.make_conditional(
            request, accept_ranges=True, complete_length=len(data)
        )

    def run_data(self, request):
        args = request.args
        try:
            # A refresh may rebuild a run in place when a log rotates.
            with self.lock:
                run = self.store.runs[args["id"]]
                if request.path == "/api/logs":
                    offset = args.get("start")
                    result = run.console.page(
                        run.path,
                        run.wandb,
                        args.get("q", ""),
                        args.get("channel", ""),
                        max(0, int(offset)) if offset else None,
                    )
                else:
                    keys = set(args.getlist("key"))
                    if not keys:
                        raise NotFound()
                    result = run.window(
                        keys,
                        args.get("axis", ""),
                        float(args.get("low", "")),
                        float(args.get("high", "")),
                    )
        except KeyError:
            raise NotFound() from None
        except (ValueError, OSError):
            raise BadRequest() from None
        data = json.dumps(result, allow_nan=False, separators=(",", ":")).encode()
        return json_response(request, data)


def json_response(request, data, *, compressed=False):
    # Only the shared runs snapshot is cached in compressed form.
    headers = {"Vary": "Accept-Encoding"}
    if request.accept_encodings["gzip"]:
        headers["Content-Encoding"] = "gzip"
        if not compressed:
            data = gzip.compress(data, 1)
    elif compressed:
        data = gzip.decompress(data)
    return Response(data, mimetype="application/json", headers=headers)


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
        except (OSError, ValueError, KeyError, ClientError):
            continue


def serve(roots, *, port=None, browser=False, extension=False):
    roots = list(dict.fromkeys(roots))
    for path in roots:
        if not path.is_dir():
            if not path.is_file():
                raise ValueError(f"Path not found: {path}")
            if path.suffix != ".wandb" and "tfevents." not in path.name:
                raise ValueError(f"Expected a .wandb or tfevents file: {path}")
    paths = sorted(map(str, roots))
    directory = (
        Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "trainviewer"
    )
    if extension:
        existing = running_port(directory, paths)
        if existing:
            print(existing, flush=True)
            return
        port = 0
    try:
        server = Dashboard(roots, 6006 if port is None else port)
    except OSError as error:
        if port is not None or error.errno != errno.EADDRINUSE:
            raise OSError(
                f"Cannot start server: {error}. Try --port 0 for a free port."
            ) from error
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
            with tempfile.NamedTemporaryFile(
                mode="w", dir=directory, suffix=".json", delete=False
            ) as entry:
                registration = Path(entry.name)
                json.dump(
                    {
                        "protocol": 3,
                        "port": port,
                        "roots": paths,
                        "session": server.session,
                    },
                    entry,
                )
        except OSError as error:
            print(f"Service discovery unavailable: {error}", file=sys.stderr)
        print(f"Train Viewer  {url}", flush=True)
        if browser:
            webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if registration:
            registration.unlink(missing_ok=True)
