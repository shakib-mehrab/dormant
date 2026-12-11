import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node20', logLevel: 'info' };

// CLI: one self-contained ESM file with a shebang
await build({
  ...common,
  entryPoints: ['packages/cli/src/main.ts'],
  outfile: 'packages/cli/dist/dormant.js',
  format: 'esm',
  banner: { js: '#!/usr/bin/env node' },
});

// VS Code extension: CommonJS, `vscode` is provided by the editor
await build({
  ...common,
  entryPoints: ['packages/vscode/src/extension.ts'],
  outfile: 'packages/vscode/dist/extension.js',
  format: 'cjs',
  external: ['vscode'],
});
