import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'

// package.json holds the only declaration of the app version; tauri.conf.json points to it.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

const BROWSER_TEST = 'src/accessibility.test.ts'

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  // MapLibre 6 loads its worker from a file next to its entry; pre-bundling moves the entry and breaks that path.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  worker: { format: 'es' },
  // Vitest's default is 5 s, which the property tests of the engine exceed on a loaded machine. Longer limits stay on the tests themselves.
  // On two cores, Vitest would keep one free and run the test files one after the other.
  // Vitest empties imported style sheets; the sidebar test reads this one.
  test: {
    css: { include: /index\.css\?raw$/ },
    testTimeout: 30_000,
    maxWorkers: availableParallelism() <= 2 ? 2 : undefined,
    // The browser test draws the map on the processor: beside the others, it pushes those that measure a time past their limit. It runs after them.
    projects: [
      { extends: true, test: { name: 'unit', exclude: [...configDefaults.exclude, BROWSER_TEST], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'browser', include: [BROWSER_TEST], sequence: { groupOrder: 1 } } },
    ],
  },
})
