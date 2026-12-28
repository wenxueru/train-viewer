<div align="center">
  <img src="vscode/icon.png" alt="" width="80" height="80">
  <h1>Train Viewer</h1>
  <p><strong>在同一个本地看板里对比 TensorBoard 和 W&amp;B 实验。</strong></p>
  <p>Python 3.9+ · VS Code 1.85+ · Apache 2.0</p>
  <p><a href="README.md">English</a> · 简体中文 · <a href="docs/guide.zh-CN.md">使用指南</a></p>
</div>

![在深色主题下对比六次实验的准确率、梯度范数、学习率和损失曲线](docs/dashboard.zh-CN.png)

选中已有的训练日志，就能在浏览器或 VS Code 里看曲线。开启 **实时** 后，每三秒刷新一次。看板布局保存在本机，原始日志保持不变。查看器可离线运行，无需登录、Docker 或训练框架。

## 打开训练日志

### 浏览器

在 Python 3.9 或更高版本的虚拟环境中运行以下命令。

```sh
python -m pip install trainviewer
tview ./logs
```

`tview` 和 `trainviewer` 支持相同的参数。从源码安装时，在项目根目录运行 `python -m pip install .`。

- **对比多个目录**　运行 `tview ./logs ./wandb`。省略路径时扫描当前目录。
- **查看远程训练**　在服务器运行 `tview ./logs --no-browser --port 7000`，通过 SSH 转发 7000 端口。按 Ctrl+C 停止服务。

### VS Code

1. 在命令面板运行 **扩展: 从 VSIX 安装…**，选择 `dist/train-viewer.vsix`。从源码安装时，先[构建 VSIX](#构建与测试)。使用 Remote SSH 时，请在远程窗口安装。
2. 在受信任的工作区打开 `.wandb` 或 `events.out.tfevents.*` 文件。也可以在资源管理器中多选目录，右键选择 **使用 Train Viewer 打开**。
3. 点击编辑器工具栏的 **Train Viewer: 在浏览器中打开**，即可在浏览器里继续查看同一个看板。

扩展自带查看器。工作区所在主机需有 Python 3.9 或更高版本。如果找不到解释器，在 `trainViewer.pythonPath` 中填写可执行文件路径。

## 用六组离线实验试一试

在项目根目录运行以下命令。建议使用 Python 3.11 安装演示所需的训练工具，并选择一个新目录存放数据。

```sh
python -m pip install -e . tensorboard wandb numpy pillow
python scripts/demo.py demo-showcase
python -m trainviewer demo-showcase
```

- 选择 **分组 → 实验名称**，查看 `resnet50-augmented` 在三个随机种子下的均值和标准差。
- 按 `/` 搜索 `loss`，框选曲线上的尖峰，放大查看局部波动。
- 打开 **对比 → 仅显示差异**，找出实验之间改动过的配置。

[使用指南](docs/guide.zh-CN.md)介绍了自定义图表、指标树、平滑策略、媒体和日志。

## 构建与测试

使用上面的演示环境和 Node.js 22 或更高版本。三个安装包都输出到 `dist/`。`trainviewer/` 包含 Python 命令行工具和看板，`vscode/` 包含扩展及其 npm 依赖。

修改看板后、构建 Python 包前，运行 `build:web` 合并脚本和样式，减少 SSH 转发时的请求次数。打包 VSIX 时会自动执行这一步。刚克隆的仓库可以直接运行，默认加载各个源码模块。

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

激活演示环境后启动 VS Code，按 F5 调试扩展。打包时会用 pip 将运行依赖放入 VSIX。

读取日志时使用的 Protobuf 定义保存在 `trainviewer/logs.pb`。升级 TensorBoard 或 W&B 后，可用 `python scripts/export_schemas.py` 更新定义，再运行测试。

## 发布新版本

在 [GitHub Actions](https://github.com/wenxueru/train-viewer/actions/workflows/release.yml) 中点击 **Run workflow**，选择 `main`。可以输入尚未打标签的当前版本号，也可以输入更高的版本号。只有升版时，工作流才会提交版本号变更。

测试通过后，工作流会打标签，将 VSIX、wheel 和源码包上传到 GitHub Release，再通过 Trusted Publishing 将同一份 wheel 和源码包发布到 PyPI。

如果 PyPI 上传失败，用相同版本号重新运行即可复用已有的发布文件。

[Apache 2.0 许可证](LICENSE)
