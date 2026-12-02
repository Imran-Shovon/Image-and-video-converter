import { cpSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = new URL('../', import.meta.url);
for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
  const destination = fileURLToPath(new URL(`public/pdfjs/${folder}/`, base));
  mkdirSync(destination, { recursive: true });
  cpSync(fileURLToPath(new URL(`node_modules/pdfjs-dist/${folder}/`, base)), destination, {
    recursive: true,
  });
}
