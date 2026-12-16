import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vite';
import { fontLicenses, siteFonts } from './src/site/static-assets.ts';

const resolve = createRequire(import.meta.url).resolve;
export default defineConfig({
  plugins: [{
    name: 'public-site-local-fonts',
    apply: 'build',
    generateBundle() {
      for (const [name, filename] of siteFonts) {
        const file = resolve(`${name}/files/${filename}`);
        this.emitFile({ type: 'asset', fileName: `_hws/${filename}`, source: readFileSync(file) });
      }
      for (const [name, filename] of fontLicenses) {
        const sample = siteFonts.find(([family]) => family === name)![1];
        const license = join(dirname(resolve(`${name}/files/${sample}`)), '..', 'LICENSE');
        this.emitFile({ type: 'asset', fileName: `_hws/${filename}`, source: readFileSync(license) });
      }
    },
  }],
});
