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
    const cwd = pattern.startsWith('trainviewer/') || pattern === 'LICENSE' ? '..' : '.';
    for (const file of globSync(pattern, { cwd })) {
      cpSync(join(cwd, file), join(stage, file));
    }
  }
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
