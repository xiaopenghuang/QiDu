import { build as bundle } from 'esbuild';
import { build as viteBuild } from 'vite';
import { cp, mkdir } from 'node:fs/promises';
await bundle({ entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.cjs', bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'node:sqlite', 'pdfjs-dist/*'], sourcemap: true });
await bundle({ entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload/index.cjs', bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], sourcemap: true });
await viteBuild();
for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
  await mkdir('dist/renderer/pdf-assets/' + folder, { recursive: true });
  await cp('node_modules/pdfjs-dist/' + folder, 'dist/renderer/pdf-assets/' + folder, { recursive: true });
}
await mkdir('dist/assets/icons', { recursive: true });
await cp('assets/icons', 'dist/assets/icons', { recursive: true });
await mkdir('dist/skills', { recursive: true });
await cp('skills', 'dist/skills', { recursive: true });
console.log('Desktop main/preload/renderer, skills and offline PDF assets built.');
