"""Exercise the dashboard over its public loopback endpoints."""
import gzip
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from click.testing import CliRunner

from trainviewer.cli import main
from trainviewer.server import WEB, Dashboard


class TestCLI(unittest.TestCase):
    def test_options_and_paths(self):
        runner = CliRunner()
        with tempfile.TemporaryDirectory() as folder, patch("trainviewer.server.serve") as serve:
            root = Path.cwd()
            logs = Path(folder).resolve()
            self.assertEqual(runner.invoke(main, []).exit_code, 0)
            serve.assert_called_once_with((root,), port=None, browser=True)
            result = runner.invoke(main, [str(logs), "-p", "0", "--no-browser", "."])
            self.assertEqual(result.exit_code, 0, result.output)
            serve.assert_called_with((logs, root), port=0, browser=False)
            for args in (["--port", "-1"], ["--port", "65536"], [str(logs / "missing")]):
                self.assertEqual(runner.invoke(main, args).exit_code, 2)
            self.assertEqual(serve.call_count, 2)


class TestDashboard(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name).resolve()
        state = patch.dict(os.environ, XDG_STATE_HOME=str(root))
        state.start()
        self.addCleanup(state.stop)
        self.roots = [root / "first", root / "second"]
        for path in self.roots:
            path.mkdir()
        self.server = self.serve(self.roots)

    def serve(self, roots):
        server = Dashboard(roots, 0)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        return server

    def request(self, path="/api/workspace", *, server=None, data=None, headers=None, method="GET"):
        conn = HTTPConnection(*(server or self.server).server_address, timeout=5)
        try:
            conn.request(method if data is None else "PUT", path, body=data, headers=headers or {})
            response = conn.getresponse()
            return response.status, response.headers, response.read()
        finally:
            conn.close()

    def test_saved_workspace_is_shared_by_paths_and_rejects_stale_edits(self):
        other = self.serve(self.roots[::-1])
        status, headers, body = self.request()
        self.assertEqual((status, body), (200, b"{}"))
        options = {"Content-Type": "application/json", "If-Match": headers["ETag"]}
        with ThreadPoolExecutor(2) as pool:
            requests = [pool.submit(self.request, server=host, data=data, headers=options)
                        for host, data in [(self.server, b'{"name":"A"}'), (other, b'{"name":"B"}')]]
            results = [r.result() for r in requests]
        self.assertCountEqual([r[0] for r in results], [200, 412])
        _, saved, body = self.request(server=self.serve(self.roots))
        self.assertNotEqual(headers["ETag"], saved["ETag"])
        for _, response, value in results:
            self.assertEqual((response["ETag"], value), (saved["ETag"], body))
        self.assertEqual(self.request(server=self.serve(self.roots[:1]))[2], b"{}")

    def test_editor_servers_are_independent_but_reuse_cli(self):
        root = self.roots[0]
        project = Path(__file__).resolve().parents[1]
        env = dict(os.environ, XDG_CACHE_HOME=str(root.parent))
        processes = ExitStack()
        self.addCleanup(processes.close)

        def launch(*args):
            process = subprocess.Popen(
                [sys.executable, "-B", *args, str(root)], cwd=project, env=env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
            )
            processes.enter_context(process)
            processes.callback(process.terminate)
            return process, process.stdout.readline().strip()

        editor = ("-I", "trainviewer/launch.py", "--")
        first, first_port = launch(*editor)
        second, second_port = launch(*editor)
        self.assertNotEqual(first_port, second_port)
        first.stdin.close()
        self.assertEqual(first.wait(timeout=5), 0)
        conn = HTTPConnection("127.0.0.1", int(second_port), timeout=5)
        self.addCleanup(conn.close)
        conn.request("GET", "/api/runs")
        self.assertEqual(conn.getresponse().status, 200)
        second.stdin.close()
        self.assertEqual(second.wait(timeout=5), 0)

        cli, message = launch("-m", "trainviewer", "--no-browser", "--port", "0")
        port = urlsplit(message.split()[-1]).port
        client, shared_port = launch(*editor)
        self.assertEqual(int(shared_port), port)
        self.assertEqual(client.wait(timeout=5), 0)
        self.assertIsNone(cli.poll())

    def test_runs_negotiate_gzip_and_reuse_unchanged_snapshots(self):
        _, headers, body = self.request("/api/runs", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(headers["Content-Encoding"], "gzip")
        _, plain, data = self.request("/api/runs", headers={"Accept-Encoding": "gzip;q=0"})
        self.assertNotIn("Content-Encoding", plain)
        self.assertEqual(data, gzip.decompress(body))
        status, _, data = self.request("/api/runs", headers={"If-None-Match": headers["ETag"]})
        self.assertEqual((status, data), (304, b""))

    def test_live_updates_send_changed_runs_and_recover_after_missed_updates(self):
        from tensorboard.compat.proto.event_pb2 import Event
        from tensorboard.compat.proto.summary_pb2 import Summary
        from tensorboard.summary.writer.record_writer import RecordWriter

        def poll(tag):
            self.server.checked = 0
            _, headers, body = self.request("/api/runs?delta=1", headers={"If-None-Match": tag})
            return headers["ETag"], json.loads(body)

        first, second = [path / "events.out.tfevents.test" for path in self.roots]
        second.touch()
        initial = self.request("/api/runs")[1]["ETag"]
        first.touch()
        added, data = poll(initial)
        self.assertEqual(data["order"], ["first", "second"])
        self.assertEqual([run["id"] for run in data["runs"]], ["first"])
        with first.open("ab") as stream:
            summary = Summary(value=[Summary.Value(tag="loss", simple_value=0.5)])
            RecordWriter(stream).write(Event(step=1, wall_time=123, summary=summary).SerializeToString())
        current, data = poll(added)
        changed, = data["runs"]
        self.assertEqual(changed["metrics"]["loss"], [[1, 0.5, 123]])
        self.assertEqual(len(json.loads(self.request("/api/runs")[2])["runs"]), 2)
        first.unlink()
        _, data = poll(current)
        self.assertEqual(data["order"], ["second"])
        self.assertEqual(data["runs"], [])
        _, full = poll(initial)
        self.assertNotIn("order", full)
        self.assertEqual([run["id"] for run in full["runs"]], ["second"])

    def test_invalid_edits_and_paths(self):
        origin = "http://127.0.0.1:" + str(self.server.server_port)
        headers = {"Content-Type": "application/json", "Origin": origin}
        self.assertEqual(self.request(data=b"{}", headers=headers)[0], 428)
        headers["If-Match"] = self.request()[1]["ETag"]
        self.assertEqual(self.request(data=b"[]", headers=headers)[0], 400)
        self.assertEqual(self.request(data=b'{"x":NaN}', headers=headers)[0], 400)
        self.assertEqual(self.request(data=b"{}", headers={**headers, "Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.request(data=b"{}", headers=headers)[0], 200)
        self.assertEqual(self.request("/../server.py")[0], 404)
        self.assertEqual(self.request("/../web/charts/plot.js")[0], 404)
        self.assertEqual(self.request("/api/runs")[1]["Cache-Control"], "no-store")

    @unittest.skipUnless((WEB / "dist/index.html").is_file(), "run npm --prefix vscode run build:web first")
    def test_bundled_dashboard_loads_two_immutable_assets(self):
        status, headers, page = self.request("/")
        self.assertEqual(status, 200)
        self.assertEqual(page, self.request("/index.html")[2])
        self.assertNotIn("immutable", headers["Cache-Control"])
        self.assertNotIn(b"modulepreload", page)
        self.assertIn(b'href="api/runs"', page)
        self.assertIn(b'href="api/workspace"', page)
        styles = re.findall(r'<link rel="stylesheet" href="([^"]+)"', page.decode())
        scripts = re.findall(r'<script src="([^"]+)"', page.decode())
        self.assertEqual((len(styles), len(scripts)), (1, 1))
        for name, ext in [(styles[0], "css"), (scripts[0], "js")]:
            with self.subTest(name=name):
                self.assertRegex(name, rf"^dist/dashboard-[A-Z0-9]+\.{ext}$")
                status, headers, body = self.request("/" + name, headers={"Accept-Encoding": "gzip"})
                self.assertEqual(status, 200)
                self.assertIn("immutable", headers["Cache-Control"])
                self.assertEqual(headers["Content-Encoding"], "gzip")
                self.assertEqual(gzip.decompress(body), self.request("/" + name)[2])

    def test_dashboard_follows_builds_without_a_restart(self):
        web = self.roots[0]
        (web / "index.html").write_bytes(b"source")
        dist = web / "dist"
        dist.mkdir()
        with patch("trainviewer.server.WEB", web):
            self.assertEqual(self.request("/")[2], b"source")
            for asset in ("dashboard-ABCDE123.js", "dashboard-DEFG4567.js"):
                (dist / asset).write_bytes(b"script")
                (dist / "index.html").write_bytes(asset.encode())
                self.assertEqual(self.request("/")[2], asset.encode())
                self.assertEqual(self.request("/dist/" + asset)[2], b"script")
                (dist / asset).unlink()
            self.assertEqual(self.request("/dist/index.html")[0], 404)
            (dist / "index.html").unlink()
            self.assertEqual(self.request("/")[2], b"source")

    def test_static_modules_revalidate_the_requested_encoding(self):
        gzip_headers = {"Accept-Encoding": "gzip"}
        _, headers, script = self.request("/charts/plot.js", headers=gzip_headers)
        _, head, _ = self.request("/charts/plot.js", headers=gzip_headers, method="HEAD")
        self.assertEqual(head["Content-Length"], str(len(script)))
        self.assertEqual(head["Content-Encoding"], "gzip")
        conditional = {"If-None-Match": headers["ETag"]}
        self.assertEqual(self.request("/charts/plot.js", headers={**conditional, **gzip_headers})[0], 304)
        self.assertEqual(self.request("/charts/plot.js", headers=conditional)[2], gzip.decompress(script))

    def test_zoom_recovers_original_points_and_reads_live_log_pages(self):
        from tensorboard.compat.proto.event_pb2 import Event
        from tensorboard.compat.proto.summary_pb2 import Summary
        from tensorboard.summary.writer.record_writer import RecordWriter

        root = self.roots[0]
        with (root / "events.out.tfevents.test").open("wb") as stream:
            writer = RecordWriter(stream)
            for step in range(9000):
                row = Summary(value=[Summary.Value(tag="loss", simple_value=step % 13),
                                     Summary.Value(tag="tokens", simple_value=step * 8)])
                writer.write(Event(step=step, wall_time=1000 + step, summary=row).SerializeToString())
        run = json.loads(self.request("/api/runs")[2])["runs"][0]
        sampled = {p[0] for p in run["metrics"]["loss"]}
        expected = set(range(4000, 4011))
        self.assertTrue(expected - sampled)
        for axis, lo, hi in [("step", 4000, 4010), ("time", 4000, 4010),
                             ("wall", 5000, 5010), ("metric:tokens", 32000, 32080)]:
            path = f"/api/window?id=first&key=loss&low={lo}&high={hi}&axis={axis}"
            data = json.loads(self.request(path)[2])
            self.assertEqual(data["sampled"], [])
            self.assertEqual(list(data["metrics"]), ["loss"])
            points = data["metrics"]["loss"]
            self.assertLess(len(points), 1100)
            self.assertEqual([(x, y) for x, y, _ in points if x in expected],
                             [(x, x % 13) for x in sorted(expected)])

        (root / "stdout.log").write_text("training\n" * 501)
        tail = json.loads(self.request("/api/logs?id=first")[2])
        self.assertEqual((tail["start"], tail["total"]), (251, 501))
        oldest = json.loads(self.request("/api/logs?id=first&start=0")[2])
        self.assertEqual(len(oldest["lines"]), 1)
        (root / "stderr.log").write_text("Error in layer\n")
        filtered = json.loads(self.request("/api/logs?id=first&channel=stderr&q=error")[2])
        self.assertEqual(filtered["lines"], [[502, "stderr", "Error in layer"]])

    def test_media_requests_select_a_step_and_allow_seeking(self):
        class Run:
            def media_data(self, tag, index, step):
                if step is not None:
                    index = [3, 9].index(step)
                return {"src": [b"012345", b"abcdef"]}[tag][index], "audio/wav"

        self.server.store.runs["run"] = Run()
        url = "/api/media?id=run&tag=src&index=0"
        self.assertEqual(self.request(url)[2], b"012345")
        self.assertEqual(self.request(url + "&step=9")[2], b"abcdef")
        self.assertEqual(self.request("/api/image?id=run&tag=src")[2], b"abcdef")
        status, headers, body = self.request(url, headers={"Range": "bytes=2-4"})
        self.assertEqual((status, headers["Content-Range"], body), (206, "bytes 2-4/6", b"234"))
        self.assertEqual(self.request(url, headers={"Range": "bytes=-2"})[2], b"45")
        self.assertEqual(self.request(url, headers={"Range": "bytes=-7"})[::2], (206, b"012345"))
        self.assertEqual(self.request(url, headers={"Range": "bytes=7-"})[0], 416)
        self.assertEqual(self.request(url[:-1] + "99")[0], 404)
