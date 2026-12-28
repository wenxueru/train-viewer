const vscode = require('vscode');
const path = require('node:path');
const { spawn } = require('node:child_process');

function launch(context, paths, onExit) {
  const configured = vscode.workspace.getConfiguration('trainViewer').get('pythonPath')?.trim();
  const development = context.extensionMode === vscode.ExtensionMode.Development;
  const entry = context.asAbsolutePath(development ? '../trainviewer/launch.py' : 'trainviewer/launch.py');
  const flags = development ? ['-I'] : ['-I', '-S'];
  const defaults = process.platform === 'win32' ? [['py', '-3'], ['python']] : [['python3'], ['python']];
  const candidates = configured ? [[configured]] : defaults;
  let active;
  let stopped = false;
  let ready = false;

  function start([command, ...args]) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, [...args, ...flags, '-B', entry, '--', ...paths], {
        cwd: context.extensionPath,
        windowsHide: true,
      });
      active = child;
      let output = '';
      let errors = '';
      child.on('error', reject);
      child.stderr.on('data', chunk => {
        errors = (errors + chunk).slice(-2000);
      });
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('\n')) {
          const port = Number(output.trim());
          if (Number.isInteger(port) && port > 0 && port <= 65535) {
            ready = true;
            resolve(vscode.Uri.parse('http://127.0.0.1:' + port + '/'));
          } else {
            child.stdin.end();
            reject(new Error(vscode.l10n.t('Invalid response from Train Viewer.')));
          }
        }
      });
      child.once('close', code => {
        if (active === child) active = undefined;
        if (ready) {
          // A successful exit means the launcher found an independent CLI session.
          if (!stopped && code !== 0) onExit();
          return;
        }
        const error = new Error(errors.trim() || vscode.l10n.t('Train Viewer stopped before startup.'));
        error.code = code;
        reject(error);
      });
    });
  }
  async function detect() {
    for (const command of candidates) {
      try {
        return await start(command);
      } catch (error) {
        // launch.py reports an old interpreter with 3. Windows py.exe uses
        // 103 when the requested interpreter is unavailable.
        const missing = error.code === 'ENOENT' || (command[0] === 'py' && error.code === 103);
        if (stopped || (!missing && error.code !== 3)) throw error;
      }
    }
    throw new Error(
      vscode.l10n.t('Install Python 3.9+ on the workspace host or set trainViewer.pythonPath.'),
    );
  }
  return {
    panels: new Set(),
    ready: detect(),
    dispose() {
      stopped = true;
      if (!active) return;
      if (ready) active.stdin.end();
      else active.kill();
    },
  };
}

function viewerHtml(forwarded) {
  const theme = vscode.window.activeColorTheme.kind;
  const dark = theme === vscode.ColorThemeKind.Dark || theme === vscode.ColorThemeKind.HighContrast;
  const url = new URL(forwarded.toString(true));
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  url.searchParams.set('lang', vscode.env.language);
  url.searchParams.set('embed', 'vscode');
  url.searchParams.set('theme', dark ? 'dark' : 'light');
  const src = url.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return `<!doctype html>
        <html><head>
          <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${url.origin}; style-src 'unsafe-inline'">
          <style>
            body,iframe{padding:0;margin:0;width:100vw;height:100vh;border:0;display:block}
            body{background:var(--vscode-editor-background);color-scheme:light}
            body.vscode-dark,body.vscode-high-contrast:not(.vscode-high-contrast-light){color-scheme:dark}
            iframe{color-scheme:inherit}
          </style>
        </head><body><iframe title="Train Viewer" src="${src}"></iframe></body></html>`;
}

function activate(context) {
  const servers = new Map();
  const subscriptions = context.subscriptions;
  subscriptions.push({
    dispose() {
      for (const server of servers.values()) server.dispose();
    },
  });

  async function show(resources, panel) {
    const paths = resources.map(uri => uri.fsPath);
    const key = JSON.stringify(paths.slice().sort());
    let server = servers.get(key);
    const folder = !panel;
    if (folder) {
      if (server?.folder) return server.folder.reveal();
      const title = paths.map(file => path.basename(file)).join(', ');
      panel = vscode.window.createWebviewPanel(
        'trainViewer.folder',
        'Train Viewer · ' + title,
        vscode.ViewColumn.Active,
        { retainContextWhenHidden: true },
      );
    }
    if (!server) {
      server = launch(context, paths, () => {
        for (const panel of server.panels) panel.dispose();
        vscode.window.showErrorMessage(
          vscode.l10n.t('Train Viewer stopped unexpectedly. Reopen the logs to restart it.'),
        );
      });
      servers.set(key, server);
    }
    if (folder) server.folder = panel;
    server.panels.add(panel);
    panel.onDidDispose(() => {
      if (folder) server.folder = undefined;
      server.panels.delete(panel);
      if (!server.panels.size) {
        servers.delete(key);
        server.dispose();
      }
    });
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    panel.webview.html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
      <p>${vscode.l10n.t('Opening training logs…')}</p>`;
    try {
      const uri = await server.ready;
      if (!server.panels.has(panel)) return;
      const forwarded = await vscode.env.asExternalUri(uri);
      if (!server.panels.has(panel)) return;
      panel.webview.html = viewerHtml(forwarded);
    } catch (error) {
      if (server.panels.has(panel)) {
        panel.dispose();
        vscode.window.showErrorMessage('Train Viewer: ' + error.message);
      }
    }
  }

  subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      'trainViewer.log',
      {
        openCustomDocument(uri) {
          return { uri, dispose() {} };
        },
        resolveCustomEditor(document, panel) {
          return show([document.uri], panel);
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  subscriptions.push(
    vscode.commands.registerCommand('trainViewer.open', async (uri, selection) => {
      let resources = selection?.length ? selection : uri ? [uri] : undefined;
      if (!resources) {
        resources = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: true,
          openLabel: vscode.l10n.t('Open training logs'),
        });
      }
      if (!resources?.length) return;
      await show(resources);
    }),
  );

  subscriptions.push(
    vscode.commands.registerCommand('trainViewer.browser', async () => {
      for (const server of servers.values()) {
        for (const panel of server.panels) {
          if (panel.active) return vscode.env.openExternal(await server.ready);
        }
      }
    }),
  );
}

module.exports = { activate };
