# Train Viewer

Compare local TensorBoard and Weights & Biases runs in VS Code or a browser. Read existing logs as training progresses, without a login, a Docker container or a change to your training code.

## Browser

Use Python 3.9 or later. From a source checkout, run `python -m pip install .` or install the built wheel with `python -m pip install dist/trainviewer-0.0.1-py3-none-any.whl`. For a release available on PyPI, use the package name.

```sh
python -m pip install trainviewer
trainviewer ./logs
```

Pass several paths to compare runs, for example `trainviewer ./logs ./wandb`. With no arguments, Train Viewer scans the current directory. Use `--no-browser` on a remote host and forward the port printed in the terminal.

## VS Code

1. Install **Train Viewer** in the workspace where your logs live. For Remote SSH, install it on the remote host.
2. Open a `.wandb` or `events.out.tfevents.*` file in a trusted workspace. To compare folders, select them in Explorer and choose **Open with Train Viewer**.
3. Double-click a run to see it alone. Drag across a chart to zoom in and double-click the chart to reset. Open **Display** to adjust smoothing or expand the metric tree.

The extension bundles the viewer. It needs Python 3.9+ on the workspace host. Set `trainViewer.pythonPath` if the interpreter is outside PATH. The browser and VS Code share saved views for the same paths on the same host.

## 中文入门

Train Viewer 可以直接读取本地 TensorBoard 和 W&B 日志，边训练边查看曲线。无需登录、安装 Docker 或修改训练代码。

- **浏览器**　使用 Python 3.9 或更高版本。在项目根目录运行 `python -m pip install .`，或用 `python -m pip install dist/trainviewer-0.0.1-py3-none-any.whl` 安装本地包。发布到 PyPI 后可直接运行 `python -m pip install trainviewer`。安装完成后，用 `trainviewer ./logs ./wandb` 对比两个目录的实验。
- **VS Code**　在受信任的工作区打开日志文件，或选中多个目录，右键选择 **使用 Train Viewer 打开**。扩展自带查看器，只需在工作区所在主机上准备好 Python。使用 Remote SSH 时，请将扩展安装到远端。
- **对比实验**　点击右上角的 **中文** 切换语言。双击实验名称可单独查看，再次双击恢复。框选曲线可放大，双击图表复位。点击 **显示设置** 可调整平滑、布局和指标层级。

[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)
