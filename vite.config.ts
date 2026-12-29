import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vitest/config'

/** The fonts bundled into the site, whose SIL Open Font Licence must travel with them. */
const FONT_PACKAGES = ['space-grotesk', 'dm-sans', 'jetbrains-mono']

/** Copies each bundled font's licence from its package into dist/third-party/, so the notices never drift. */
function fontLicences(): Plugin {
  return {
    name: 'font-licences',
    apply: 'build',
    generateBundle() {
      for (const name of FONT_PACKAGES) {
        const source = readFileSync(join(import.meta.dirname, 'node_modules', '@fontsource', name, 'LICENSE'), 'utf8')
        this.emitFile({ type: 'asset', fileName: `third-party/${name}-LICENSE.txt`, source })
      }
    },
  }
}

export default defineConfig({
  base: '/triage-desk/',
  root: '.',
  plugins: [fontLicences()],
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      // The landing page at the root, the app at app/, and the privacy page at privacy/.
      input: {
        main: join(import.meta.dirname, 'index.html'),
        app: join(import.meta.dirname, 'app', 'index.html'),
        privacy: join(import.meta.dirname, 'privacy', 'index.html'),
      },
    },
  },
  test: { include: ['tests/**/*.test.ts'] },
})
