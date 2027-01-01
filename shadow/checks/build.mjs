import { fileURLToPath } from 'node:url';
// CI runs the suite with NODE_ENV=test. Build exactly the same production
// JSX as the Railway image, without local file names or development helpers.
process.env.NODE_ENV = 'production';
const { build } = await import('vite');

const root = fileURLToPath(new URL('../', import.meta.url));
const entries = ['runtime', 'desk', 'discounts', 'filters', 'staff', 'cart', 'checkout', 'catalog', 'shopHeader',
  'phone', 'application', 'deskTheme', 'deskSeries', 'deskFilters', 'deskNotes', 'address', 'delivery',
  'logistics', 'logisticsForms', 'sharing', 'kennel', 'workspace', 'server'];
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
  if (name === 'server') {
    await build({
      root, configFile: false, publicDir: false, envDir: false,
      build: {
        ssr: 'ui/server.tsx', emptyOutDir: false, target: 'node24',
        rolldownOptions: { output: { format: 'cjs', entryFileNames: 'server.cjs' } }
      }
    });
    continue;
  }
  await build({
    root, configFile: false, publicDir: false, envDir: false,
    // Export the shared privacy filter as ESM. This lets the bundler remove
    // server-only address provider code from the customer/manager bundle.
    plugins: name === 'delivery' ? [{
      name: 'delivery-address-privacy',
      transform(code, id) {
        if (!id.endsWith('/src/delivery/geo.js')) return;
        const end = 'module.exports = { status, suggest, resolve, toHouse };';
        if (!code.includes(end)) throw Error('Check delivery privacy export');
        return code.replace(end, 'export { toHouse };');
      }
    }] : [],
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
