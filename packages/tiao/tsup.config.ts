import { resolve } from 'node:path'
import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    index: 'src/lazy/index.ts',
    'index.production': 'src/lazy/production.ts',
    core: 'src/core/index.ts',
    react: 'src/react/index.ts',
    'react.production': 'src/react/production.ts',
    'perf-pane': 'src/perf-pane/index.ts',
    'export-pane': 'src/export-pane/index.ts',
    'plugin-fps': 'src/plugin-fps/index.ts',
    'plugin-bezier': 'src/plugin-bezier/index.ts',
    'plugin-bezier.production': 'src/plugin-bezier/production.ts',
    'plugin-radio-grid': 'src/plugin-radio-grid/index.ts',
    'plugin-media': 'src/plugin-media/index.ts',
    'plugin-thumbnails': 'src/plugin-thumbnails/index.ts',
    'plugin-camera': 'src/plugin-camera/index.ts',
    'plugin-camera.production': 'src/plugin-camera/production.ts',
  },
  format: ['esm'],
  dts: true,
  clean: true,
  splitting: true,
  external: ['react', 'mediabunny', 'motion'],
  loader: { '.css': 'text', '.woff2': 'dataurl' },
  esbuildPlugins: [
    {
      name: 'tiao-styles',
      setup(build) {
        // Load the same compact stylesheet for manual imports and automatic injection.
        build.onResolve({ filter: /^\.\/styles\.css\?raw$/ }, async ({ resolveDir }) => {
          const source = resolve(resolveDir, 'styles.css')
          const outfile = resolve('dist/tiao.css')
          await build.esbuild.build({ entryPoints: [source], outfile, minifyWhitespace: true })
          return { path: outfile, watchFiles: [source] }
        })
      },
    },
  ],
})
