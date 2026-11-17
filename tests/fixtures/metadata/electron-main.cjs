// Isolated main process: tsx's CJS hook preserves the main bundle's __filename branch.
require('tsx/cjs');
const { app } = require('electron');
const { extractPdfMetadata } = require('../../../src/main/metadata.ts');
function fixture() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>', '<< /Length 0 >>\nstream\n\nendstream', '<< /Title (Electron Main Metadata Verification) /Author (Alice Smith) >>'];
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info 5 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return new Uint8Array(Buffer.from(pdf));
}
globalThis.metadataCheck = app.whenReady().then(async () => {
  const bytes = fixture(); const original = bytes.slice(); const result = await extractPdfMetadata(bytes);
  return { result, preserved: Buffer.from(bytes).equals(Buffer.from(original)), electron: process.versions.electron, node: process.versions.node, processType: process.type };
}).catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
