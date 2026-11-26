import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractPdfMetadata } from '../src/main/metadata/metadata';

interface Line { text: string; x?: number; y: number; size?: number; rotated?: boolean }
const title = 'Attention Is All You Need';
const doi = '10.48550/arxiv.1706.03762';
const banner = 'arXiv:1706.03762v7 [cs.CL] 2 Aug 2023';
const firstPage: Line[] = [{ text: title, x: 211.488, y: 629.957, size: 17.2154 }, { text: 'Abstract', y: 397.219 }, { text: 'We describe a new network architecture.', y: 370 }];
const side: Line = { text: banner, x: 32, y: 237, size: 20, rotated: true };
const pdfString = (value: string): string => '(' + value.replace(/[\\()]/g, '\\$&') + ')';
// Real PDF.js parses these in-memory PDFs; the rotated fixture mirrors the user's
// 15-page PDF's exact [0,20,-20,0,32,237] banner and title position/font size.
function pdf(lines: Line[], knownDoi = '', embeddedTitle = '', rotate = 0): Uint8Array {
  const nl = String.fromCharCode(10);
  const stream = lines.map(line => 'BT /F1 ' + (line.size ?? 10) + ' Tf ' + (line.rotated ? '0 1 -1 0 ' : '1 0 0 1 ') + (line.x ?? 72) + ' ' + line.y + ' Tm ' + pdfString(line.text) + ' Tj ET').join(nl);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Rotate ' + rotate + ' /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ['<< /Length ' + Buffer.byteLength(stream) + ' >>', 'stream', stream, 'endstream'].join(nl),
    '<< /Title ' + pdfString(embeddedTitle) + (knownDoi ? ' /DOI ' + pdfString(knownDoi) : '') + ' >>',
  ];
  let body = '%PDF-1.7' + nl; const offsets: number[] = [];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(body)); body += [(index + 1) + ' 0 obj', object, 'endobj', ''].join(nl); }
  const xref = Buffer.byteLength(body);
  body += ['xref', '0 ' + (objects.length + 1), '0000000000 65535 f ', ...offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n '), ''].join(nl);
  body += ['trailer', '<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info 6 0 R >>', 'startxref', xref, '%%EOF', ''].join(nl);
  return new Uint8Array(Buffer.from(body));
}

test('actual-shaped rotated arXiv sidebar yields versionless DOI without changing title, year or bytes', async () => {
  const bytes = pdf([...firstPage, side]); const original = bytes.slice();
  const result = await extractPdfMetadata(bytes, 'unrelated-personal-name.pdf');
  assert.equal(result.metadata.title, title); assert.equal(result.metadata.titleSource, 'pdf'); assert.equal(result.metadata.doi, doi);
  assert.equal(result.metadata.year, null, '2023 banner date is revision date, not publication year'); assert.equal(result.metadata.authors, '');
  assert.deepEqual(result.warnings, []); assert.deepEqual(bytes, original);
});

test('front-matter modern and legacy arXiv fields normalize versions but never join the title', async () => {
  for (const [text, expected] of [['arXiv:1706.03762v7', doi], ['arXiv:0704.0001v2', '10.48550/arxiv.0704.0001'], ['arXiv:hep-th/9901001v3', '10.48550/arxiv.hep-th/9901001']]) {
    const result = await extractPdfMetadata(pdf([...firstPage, { text, size: 17.2154, y: 610 }]));
    assert.equal(result.metadata.title, title); assert.equal(result.metadata.doi, expected);
  }
});

test('body, references, prose and unlabelled identifiers cannot supply arXiv identity', async () => {
  for (const heading of ['Abstract', '1. Introduction', 'References']) {
    const result = await extractPdfMetadata(pdf([{ text: title, size: 20, y: 730 }, { text: heading, y: 680 }, { text: 'arXiv:1706.03762v7', y: 650 }]));
    assert.equal(result.metadata.doi, '', heading);
  }
  for (const text of ['Previous work arXiv:1706.03762v7', 'See arXiv:1706.03762v7 for details.', '1706.03762v7']) {
    const result = await extractPdfMetadata(pdf([...firstPage, { text, y: 700 }])); assert.equal(result.metadata.doi, '', text);
  }
  const low = await extractPdfMetadata(pdf([...firstPage, { text: 'arXiv:1706.03762v7', y: 200 }])); assert.equal(low.metadata.doi, '');
});

test('filename identity alone is private and does not become a DOI', async () => {
  const result = await extractPdfMetadata(pdf(firstPage), '1706.03762v7.pdf'); assert.equal(result.metadata.doi, '');
  const noTitle = await extractPdfMetadata(pdf([side]), '1706.03762v7.pdf'); assert.equal(noTitle.metadata.title, ''); assert.equal(noTitle.metadata.doi, '');
});

test('rotated non-margin and incomplete side references are excluded, including large watermark title pollution', async () => {
  for (const line of [{ ...side, x: 200 }, { ...side, text: 'arXiv:1706.03762v7' }, { ...side, text: 'arXiv:1706.03762v7 [cs.CL]' }, { ...side, text: 'Unrelated Large Watermark', y: 640, size: 30 }]) {
    const result = await extractPdfMetadata(pdf([...firstPage, line])); assert.equal(result.metadata.title, title); assert.equal(result.metadata.doi, '');
  }
});

test('multiple arXiv identities are refused independent of ordering while duplicate identity is harmless', async () => {
  const other = { text: 'arXiv:2301.01234v1', y: 700 };
  for (const lines of [[side, other], [other, side]]) {
    const result = await extractPdfMetadata(pdf([...firstPage, ...lines])); assert.equal(result.metadata.doi, ''); assert.ok(result.warnings.some(w => w.includes('多个arXiv'))); assert.equal(result.identityConflict, true);
  }
  const duplicate = await extractPdfMetadata(pdf([...firstPage, side, { text: 'arXiv:1706.03762v1', y: 700 }])); assert.equal(duplicate.metadata.doi, doi);
});

test('known Info or front-matter DOI conflicts retain the known DOI, never replace it with arXiv', async () => {
  for (const known of ['10.1234/published', '10.48550/arxiv.2401.12345']) {
    const embedded = await extractPdfMetadata(pdf([...firstPage, side], known)); assert.equal(embedded.metadata.doi, known); assert.ok(embedded.warnings.some(w => w.includes('冲突'))); assert.equal(embedded.identityConflict, true);
    const layout = await extractPdfMetadata(pdf([...firstPage, side, { text: 'DOI: ' + known, y: 700 }])); assert.equal(layout.metadata.doi, known); assert.ok(layout.warnings.some(w => w.includes('冲突'))); assert.equal(layout.identityConflict, true);
  }
  const same = await extractPdfMetadata(pdf([...firstPage, side], doi)); assert.equal(same.metadata.doi, doi); assert.deepEqual(same.warnings, []);
});

test('arXiv fallback cannot bypass multiple front-matter DOI ambiguity', async () => {
  for (const first of ['10.1234/one', doi]) {
    const result = await extractPdfMetadata(pdf([...firstPage, side, { text: 'DOI: ' + first, y: 700 }, { text: 'DOI: 10.1234/two', y: 680 }]));
    assert.equal(result.metadata.doi, ''); assert.equal(result.identityConflict, true);
  }
});

test('PDF page Rotate never changes baseline coordinates used for title and sidebar identity', async () => {
  for (const rotate of [90, 180, 270]) {
    const result = await extractPdfMetadata(pdf([...firstPage, side], '', '', rotate));
    assert.equal(result.metadata.title, title); assert.equal(result.metadata.doi, doi); assert.equal(result.identityConflict, undefined);
  }
});

test('malformed arXiv IDs, months, versions and banner suffixes remain untrusted', async () => {
  for (const text of ['arXiv:1713.03762v7', 'arXiv:1700.03762', 'arXiv:1706.123', 'arXiv:1706.03762v0', 'arXiv:hep-th/9913001v2', 'arXiv:1706.03762v7 [cs.CL] 40 Aug 2023', 'arXiv:1706.03762v7 [cs.CL] 2 Aug 2023 extra']) {
    const result = await extractPdfMetadata(pdf([...firstPage, { text, y: 700 }])); assert.equal(result.metadata.doi, '', text);
  }
});
