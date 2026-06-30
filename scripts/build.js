// esbuild bundler for antigravity-quota-monitor
const esbuild = require('esbuild');
const path = require('path');

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: [path.join(__dirname, '..', 'src', 'extension.ts')],
  bundle: true,
  outfile: path.join(__dirname, '..', 'out', 'extension.js'),
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node16',
  sourcemap: true,
  minify: false,
  logLevel: 'info',
};

if (watch) {
  esbuild.context(options).then(ctx => {
    ctx.watch();
    console.log('[esbuild] Watching for changes...');
  });
} else {
  esbuild.build(options).then(() => {
    console.log('[esbuild] Build complete.');
  }).catch(() => process.exit(1));
}
