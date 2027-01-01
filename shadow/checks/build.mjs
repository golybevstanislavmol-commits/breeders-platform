import { fileURLToPath } from 'node:url';
// CI runs the suite with NODE_ENV=test. Build exactly the same production
// JSX as the Railway image, without local file names or development helpers.
process.env.NODE_ENV = 'production';
const { build } = await import('vite');

const root = fileURLToPath(new URL('../', import.meta.url));
const entries = ['runtime', 'desk', 'discounts', 'filters', 'staff', 'cart', 'checkout', 'catalog', 'shopHeader'];
// Reuse one browser cache entry across classic deferred scripts (including
// pages that only allow scripts bearing the per-response CSP nonce).
const libraries = {
  'react': 'LigaRuntime.react',
  'react/jsx-runtime': 'LigaRuntime.jsx',
  'react-dom': 'LigaRuntime.dom',
  'react-dom/client': 'LigaRuntime.client',
  '@tanstack/react-query': 'LigaRuntime.query'
};
const only = process.env.UI_ENTRY;
if (only && !entries.includes(only)) throw Error('Unknown UI entry');
for (const name of only ? [only] : entries) {
  await build({
    root, configFile: false, publicDir: false, envDir: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production'), __LL_V2__: 'true' },
    build: {
      lib: { entry: 'ui/' + name + '.tsx', formats: ['iife'], name: 'LigaUI', fileName: () => name + '.js' },
      emptyOutDir: !only && name === entries[0],
      rolldownOptions: {
        external: name === 'runtime' ? [] : Object.keys(libraries),
        output: { globals: libraries },
        onLog(level, log, handler) {
          // These entries run entirely in the browser. RSC directives do not apply.
          if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('use client')) return;
          handler(level, log);
        }
      },
      target: 'es2020',
      sourcemap: false
    }
  });
}
