import { execFileSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createVSIX } from '@vscode/vsce';

// Stage only the runtime files so F5 and the VSIX use the same Python sources.
const stage = mkdtempSync(join(tmpdir(), 'train-viewer-'));
try {
  const { files } = JSON.parse(readFileSync('package.json', 'utf8'));
  cpSync('package.json', join(stage, 'package.json'));
  for (const pattern of files) {
    let cwd = '.';
    if (pattern.startsWith('trainviewer/') || pattern === 'LICENSE') cwd = '..';
    if (pattern === 'THIRD_PARTY_NOTICES.txt') cwd = '../docs';
    for (const file of globSync(pattern, { cwd })) {
      cpSync(join(cwd, file), join(stage, file));
    }
  }
  // The VSIX file list includes only Python sources, leaving out native accelerators.
  execFileSync(
    process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    [
      '-m',
      'pip',
      'install',
      '--target',
      stage,
      '--no-compile',
      '--only-binary=:all:',
      'protobuf==6.33.6',
      'Werkzeug==3.1.9',
      'MarkupSafe==3.0.4',
    ],
    { stdio: 'inherit' },
  );
  cpSync('../docs/quickstart.md', join(stage, 'README.md'));
  mkdirSync('../dist', { recursive: true });
  await createVSIX({
    cwd: stage,
    packagePath: resolve('../dist/train-viewer.vsix'),
    dependencies: false,
    allowMissingRepository: true,
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
