import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath, transformWithEsbuild } from 'vite'

// Alias @nightmarket/tiao subpaths to package sources so edits HMR without a rebuild.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const tiaoSrc = path.join(repoRoot, 'packages/tiao/src')
const styles = normalizePath(path.join(tiaoSrc, 'core/styles.css'))

const aliases = [
  { find: /^@nightmarket\/tiao$/, replacement: path.join(tiaoSrc, 'lazy/index.ts') },
  { find: /^@nightmarket\/tiao\/core$/, replacement: path.join(tiaoSrc, 'core/index.ts') },
  { find: /^@nightmarket\/tiao\/styles\.css$/, replacement: path.join(tiaoSrc, 'core/styles.css') },
  { find: /^@nightmarket\/tiao\/react$/, replacement: path.join(tiaoSrc, 'react/index.ts') },
  {
    find: /^@nightmarket\/tiao\/perf-pane$/,
    replacement: path.join(tiaoSrc, 'perf-pane/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/export-pane$/,
    replacement: path.join(tiaoSrc, 'export-pane/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/plugin-fps$/,
    replacement: path.join(tiaoSrc, 'plugin-fps/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/plugin-bezier$/,
    replacement: path.join(tiaoSrc, 'plugin-bezier/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/plugin-radio-grid$/,
    replacement: path.join(tiaoSrc, 'plugin-radio-grid/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/plugin-media$/,
    replacement: path.join(tiaoSrc, 'plugin-media/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/plugin-thumbnails$/,
    replacement: path.join(tiaoSrc, 'plugin-thumbnails/index.ts'),
  },
  {
    find: /^@nightmarket\/tiao\/plugin-camera$/,
    replacement: path.join(tiaoSrc, 'plugin-camera/index.ts'),
  },
]

const { version } = JSON.parse(
  readFileSync(path.join(repoRoot, 'packages/tiao/package.json'), 'utf8'),
)

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'tiao-styles',
      apply: 'build',
      enforce: 'pre',
      async load(id) {
        if (id !== `${styles}?raw`) return
        // Match the package build. Vite's ?inline also rewrites colors and merges rules.
        const { code } = await transformWithEsbuild(readFileSync(styles, 'utf8'), styles, {
          loader: 'css',
          minifyWhitespace: true,
          sourcemap: false,
        })
        return `export default ${JSON.stringify(code)}`
      },
    },
  ],
  // the docs show the version the package will publish as
  define: { __TIAO_VERSION__: JSON.stringify(version) },
  resolve: {
    alias: aliases,
  },
})
