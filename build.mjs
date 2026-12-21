// Bundle the AI agent plugin into one browser ES module.
//
// The yacr build (`scripts/build-ai-agent-plugin.sh`) runs this script, then
// copies the bundle and stylesheet to `apps/desktop-ui/public/plugins/`. The
// bundle externalizes React through the host shims (one React instance in the
// page) and bundles pi-ai + all domain tools into a single file; the model
// configuration is never part of this build output.
//
// When built standalone (`npm run build` in this repository) dependencies come
// from this package's own `node_modules`. When built as a yacr submodule the
// host links `apps/desktop-ui/node_modules` here (or falls back to it), so the
// main app build does not need a second `npm ci`.

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const localModules = path.join(here, 'node_modules');
const desktopUiModules = path.resolve(here, '../../apps/desktop-ui/node_modules');
const moduleDirs = [localModules, desktopUiModules].filter(dir => existsSync(dir));
if (moduleDirs.length === 0) {
  throw new Error('ai-agent plugin build requires node_modules (run npm ci in this package)');
}

const rolldownEntry = [
  path.join(localModules, 'rolldown/dist/index.mjs'),
  path.join(desktopUiModules, 'rolldown/dist/index.mjs'),
].find(candidate => existsSync(candidate));
if (rolldownEntry === undefined) {
  throw new Error('ai-agent plugin build requires rolldown in node_modules');
}
const { rolldown } = await import(pathToFileURL(rolldownEntry).href);

const bundle = await rolldown({
  cwd: here,
  tsconfig: false,
  input: path.join(here, 'src/index.ts'),
  platform: 'browser',
  resolve: {
    alias: {
      'react/jsx-runtime': path.join(here, 'src/shims/jsx-runtime.ts'),
      react: path.join(here, 'src/shims/react.ts'),
    },
    modules: moduleDirs,
  },
  transform: {
    jsx: 'react-jsx',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  },
});

const output = await bundle.generate({
  format: 'esm',
  codeSplitting: false,
  minify: true,
});
const chunks = output.output.filter(item => item.type === 'chunk');
if (chunks.length !== 1) {
  throw new Error(`ai-agent plugin build produced ${chunks.length} chunks; expected one`);
}
const outDir = path.join(here, 'dist');
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'index.js'), chunks[0].code, 'utf8');
