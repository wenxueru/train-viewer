<div align="center">
  <img src="vscode/icon.png" alt="" width="80" height="80">
  <h1>Train Viewer</h1>
  <p><strong>Compare TensorBoard and W&amp;B runs in one local dashboard.</strong></p>
  <p>Python 3.9+ · VS Code 1.85+ · Apache 2.0</p>
  <p>English · <a href="README.zh-CN.md">简体中文</a> · <a href="docs/guide.md">User guide</a></p>
</div>

![Six TensorBoard and W&B runs compared by accuracy, gradient norm, learning rate and loss](docs/dashboard.png)

Point Train Viewer at your existing logs. It reads them in place, refreshes every three seconds in **Live** mode and saves your views locally. It works offline without an account, Docker or either training SDK.

## Open a dashboard

### In a browser

Use a Python 3.9+ virtual environment.

```sh
python -m pip install trainviewer
tview ./logs
```

`tview` and `trainviewer` accept the same arguments. To install from source, run `python -m pip install .` in the repository root.

- **Compare folders** with `tview ./logs ./wandb`. Omit the paths to scan the current directory.
- **On a server**, run `tview ./logs --no-browser --port 7000` and forward port 7000 over SSH. Press Ctrl+C to stop the service.

### In VS Code

1. Run **Extensions: Install from VSIX…** and select `dist/train-viewer.vsix`. [Build the VSIX](#build-and-test) if you are starting from source. For Remote SSH, install it on the workspace host.
2. In a trusted workspace, open a `.wandb` or `events.out.tfevents.*` file. Alternatively, select several folders in Explorer and choose **Open with Train Viewer**.
3. Select **Train Viewer: Open in Browser** in the editor toolbar to open the same dashboard in your browser.

The extension includes the viewer. It uses Python 3.9+ on the workspace host. Set `trainViewer.pythonPath` if the interpreter is outside PATH.

## Try it with six offline runs

From the repository root, use a fresh output folder and Python 3.11 for the demo SDKs.

```sh
python -m pip install -e . tensorboard wandb numpy pillow
python scripts/demo.py demo-showcase
python -m trainviewer demo-showcase
```

- Choose **Group → Run name** to see the mean and standard deviation across three seeds of `resnet50-augmented`.
- Press `/` and search for `loss`. Drag across a spike to zoom in.
- Open **Compare → Diff only** to find the settings that changed between runs.

See the [user guide](docs/guide.md) for custom charts, metric trees, smoothing, media and logs.

## Build and test

Use the demo environment above and Node.js 22 or later. All three packages land in `dist/`. The Python CLI and dashboard live in `trainviewer/`. The VS Code extension and its npm dependencies live in `vscode/`.

Run `build:web` after dashboard edits and before building Python packages. It bundles the scripts and styles for faster loading over SSH. The VSIX build runs this step automatically. A clean checkout serves the source modules directly.

```sh
npm --prefix vscode ci
npm --prefix vscode run build:web
python -m unittest discover -s tests
node --test tests/*.test.mjs
python -m pip install build twine
python -m build
python -m twine check --strict dist/*.whl dist/*.tar.gz
npm --prefix vscode run package
```

Press F5 in VS Code with the demo environment on PATH. Packaging uses pip to bundle the Python runtime dependencies in the VSIX.

The log reader uses Protobuf schemas in `trainviewer/logs.pb`. To refresh them after upgrading TensorBoard or W&B, run `python scripts/export_schemas.py` and rerun the tests.

## Publish a release

In [GitHub Actions](https://github.com/wenxueru/train-viewer/actions/workflows/release.yml), choose **Run workflow** on `main`. Enter the current untagged version or a higher version. The workflow commits a version bump only when needed.

After tests pass, the workflow tags the commit and attaches the VSIX, wheel and source distribution to a GitHub Release. PyPI receives the same Python files through Trusted Publishing.

If PyPI upload fails, rerun the workflow with the same version to reuse the release files.

[Apache License 2.0](LICENSE)
