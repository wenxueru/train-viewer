import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../trainviewer/web/', import.meta.url));
const outdir = join(web, 'dist');
// Use the same entry point and cascade order as the unbundled development page.
const styles = [];
const html = readFileSync(join(web, 'index.html'), 'utf8')
  .replace(/\s*<link rel="stylesheet" href="([^"]+)"\s*\/?>/g, (_, href) => {
    styles.push(href);
    return '';
  })
  .replace(/\s*<link rel="modulepreload"[^>]*>/g, '');
const script = html.match(/<script src="([^"]+)" type="module"><\/script>/);
if (!styles.length || !script) throw new Error('Missing dashboard entry points');
const imports = [...styles, script[1]].map(path => `import './${path}';`).join('\n');
const { outputFiles } = await build({
  stdin: { contents: imports, resolveDir: web, sourcefile: 'dashboard.js' },
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  charset: 'utf8',
  entryNames: 'dashboard-[hash]',
  outdir,
  write: false,
});
const names = outputFiles.map(file => basename(file.path));
const js = names.find(name => name.endsWith('.js'));
const css = names.find(name => name.endsWith('.css'));
if (!js || !css || names.length !== 2) throw new Error('Expected one JS and one CSS bundle');

const page = html.replace(
  script[0],
  `<link rel="stylesheet" href="dist/${css}" />\n    <script src="dist/${js}" type="module"></script>`,
);

// Publish the new entry page only after both of its assets are available.
mkdirSync(outdir, { recursive: true });
function publish(path, data) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, data);
  renameSync(temp, path);
}
for (const file of outputFiles) publish(file.path, file.contents);
publish(join(outdir, 'index.html'), page);
for (const name of readdirSync(outdir)) {
  if (/^dashboard-[A-Z0-9]+\.(js|css)$/.test(name) && !names.includes(name)) unlinkSync(join(outdir, name));
}
