import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Wraps Vite's CommonJS library output in the DSH client module-loader contract.
 * Run this hook after Vite's own render/minify hooks so the wrapper itself is emitted verbatim.
 */
function moduleLoaderWrapper() {
  return {
    name: 'dsh-pr-tracker-module-loader',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk' || !output.isEntry) continue;
        output.code = [
          'window.__ModuleLoader__.load({',
          "  id: 'dsh-pr-tracker',",
          '  factory: function (require) {',
          "    'use strict';",
          '    var module = { exports: {} };',
          '    var exports = module.exports;',
          output.code,
          '    return module.exports;',
          '  }',
          '});',
          ''
        ].join('\n');
      }
    }
  };
}

export default defineConfig({
  plugins: [react({ jsxRuntime: 'classic' }), moduleLoaderWrapper()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    copyPublicDir: false,
    sourcemap: false,
    cssCodeSplit: false,
    target: 'es2022',
    lib: {
      entry: 'src/client.tsx',
      formats: ['cjs'],
      fileName: () => 'client.js'
    },
    rollupOptions: {
      // The host provides React through the module-loader's `require` function,
      // exactly like the original client.js. Never bundle a second React copy:
      // its hooks dispatcher would not be connected to the host's ReactDOM.
      external: ['react'],
      output: {
        exports: 'named'
      }
    }
  }
});
