import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { extractPdfMetadata, lookupCrossref, pickAutomaticMetadata, type CrossrefFetch } from '../src/main/metadata/metadata';
import type { BibliographicMetadata, MetadataLookup } from '../src/shared/contracts';

type PdfFixtureLine = { text: string; size: number; y: number; x?: number };
interface PdfFixture { title?: string; author?: string; subject?: string; creation?: string; xmp?: string; lines?: PdfFixtureLine[]; secondPage?: PdfFixtureLine[]; pages?: number }
function pdfString(value: string): string {
  if (/[^\x20-\x7e]/.test(value)) { let hex = 'FEFF'; for (let index = 0; index < value.length; index++) hex += value.charCodeAt(index).toString(16).padStart(4, '0'); return '<' + hex + '>'; }
  return '(' + value.replace(/[\\()]/g, '\\$&') + ')';
}
// Minimal, valid xref PDF built in memory, parsed by installed PDF.js rather than a mock.
function pdf(options: PdfFixture = {}): Uint8Array {
  const unicode = [...(options.lines ?? []), ...(options.secondPage ?? [])].some(line => /[^\x20-\x7e]/.test(line.text));
  const textOperand = (text: string): string => unicode ? '<' + Array.from(text).map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '>' : pdfString(text);
  const serialize = (lines: PdfFixtureLine[]): string => lines.map(line => 'BT /F1 ' + line.size + ' Tf 1 0 0 1 ' + (line.x ?? 72) + ' ' + line.y + ' Tm ' + textOperand(line.text) + ' Tj ET').join('\n');
  const stream = serialize(options.lines ?? []);
  const count = options.secondPage ? 2 : options.pages ?? 1;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R' + (options.xmp ? ' /Metadata 7 0 R' : '') + ' >>',
    '<< /Type /Pages /Kids [' + Array.from({ length: count }, () => '3 0 R').join(' ') + '] /Count ' + count + ' >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    unicode ? '<< /Type /Font /Subtype /Type0 /BaseFont /FixtureUnicode /Encoding /Identity-H /DescendantFonts [8 0 R] /ToUnicode 9 0 R >>' : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
    '<<' + (options.title ? ' /Title ' + pdfString(options.title) : '') + (options.author ? ' /Author ' + pdfString(options.author) : '') + (options.subject ? ' /Subject ' + pdfString(options.subject) : '') + (options.creation ? ' /CreationDate ' + pdfString(options.creation) : '') + ' >>',
  ];
  if (options.xmp) objects.push('<< /Type /Metadata /Subtype /XML /Length ' + Buffer.byteLength(options.xmp) + ' >>\nstream\n' + options.xmp + '\nendstream');
  else if (unicode) objects.push('<< >>');
  if (unicode) {
    const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /FixtureUnicode def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <0000> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end';
    objects.push('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /FixtureUnicode /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 10 0 R /DW 500 >>', '<< /Length ' + Buffer.byteLength(cmap) + ' >>\nstream\n' + cmap + '\nendstream', '<< /Type /FontDescriptor /FontName /FixtureUnicode /Flags 4 /FontBBox [0 -200 1000 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 900 /StemV 80 >>');
  }
  if (options.secondPage) {
    const second = objects.length + 1;
    const content = serialize(options.secondPage);
    objects[1] = `<< /Type /Pages /Kids [3 0 R ${second} 0 R] /Count 2 >>`;
    objects.push(objects[2].replace('/Contents 5 0 R', `/Contents ${second + 1} 0 R`), `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  let text = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(text)); text += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(text);
  text += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  text += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R /Info 6 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return new Uint8Array(Buffer.from(text));
}
const lines = [
  { text: 'Journal of Example Studies Volume 7', size: 10, y: 770 },
  { text: 'Reliable Retrieval for Research', size: 20, y: 700 },
  { text: 'Alice Smith and Bob Jones', size: 12, y: 660 },
  { text: 'doi: 10.1234/Example.2024.', size: 10, y: 600 },
  { text: 'Published online: 2024-05-10', size: 10, y: 580 },
  { text: 'Abstract', size: 12, y: 540 },
  { text: 'We evaluate a reproducible retrieval system.', size: 10, y: 400 },
];
const publisherTitle = 'Reliable Prediction Methods for Hydraulic Engineering';
const publisherSubject = 'Applied Artificial Intelligence, 154 (2025) 110935. doi:10.1234/publisher.2025';
const publisherLines = [
  { text: 'Applied Artificial Intelligence 154 (2025) 110935', size: 7, y: 752 },
  { text: 'Contents lists available at ScienceDirect', size: 8, y: 725 },
  { text: 'Applied Artificial Intelligence', size: 15, y: 697 },
  { text: 'journal homepage: www.publisher.test/journal', size: 8, y: 670 },
  { text: 'Research paper', size: 9, y: 639 },
  { text: 'Reliable Prediction Methods', size: 13.5, y: 617 },
  { text: 'for Hydraulic Engineering', size: 13.5, y: 600 },
  { text: 'a b *', size: 7, y: 585 },
  { text: 'Alice Smith, Bob Jones', size: 10.5, y: 580 },
  { text: 'Abstract', size: 9, y: 530 },
  { text: 'Ordinary scientific body text.', size: 8, y: 400 },
  { text: 'https://doi.org/10.1234/publisher.2025', size: 7, y: 90 },
  { text: 'Received 29 September 2024; Accepted 17 April 2025', size: 7, y: 80 },
];
test('publisher masthead larger than article title does not erase correct embedded fields', async () => {
  const result = await extractPdfMetadata(pdf({ title: publisherTitle, author: 'Alice Smith', subject: publisherSubject, lines: publisherLines }));
  assert.equal(result.metadata.title, publisherTitle); assert.equal(result.metadata.authors, 'Alice Smith; Bob Jones');
  assert.equal(result.metadata.doi, '10.1234/publisher.2025'); assert.equal(result.metadata.venue, 'Applied Artificial Intelligence');
  assert.equal(result.metadata.year, 2025); assert.equal(result.metadata.bibliography?.volume, '154');
  assert.equal(result.metadata.bibliography?.pages, '110935'); assert.equal(result.metadata.bibliography?.version, 'published');
  assert.equal(result.supersededPdfFields?.title, 'Applied Artificial Intelligence'); assert.deepEqual(result.warnings, []);
});
test('publisher running-header font corruption needs exact subject and masthead corroboration', async () => {
  const lines = publisherLines.map((line, index) => index === 0 ? { ...line, text: line.text.replace('Artificial', 'Artiϧcial') } : line);
  const result = await extractPdfMetadata(pdf({ title: publisherTitle, author: 'Alice Smith', subject: publisherSubject, lines }));
  assert.equal(result.metadata.title, publisherTitle); assert.equal(result.metadata.venue, 'Applied Artificial Intelligence');
  assert.equal(result.metadata.doi, '10.1234/publisher.2025');
  const mismatch = await extractPdfMetadata(pdf({ title: publisherTitle, subject: publisherSubject.replace('154', '155'), lines }));
  assert.equal(mismatch.metadata.venue, ''); assert.equal(mismatch.metadata.doi, '');
});
test('footer DOI is not accepted from subject alone, mismatched history, or arbitrary body citations', async () => {
  for (const altered of [
    publisherLines.filter(line => !line.text.startsWith('https://doi.org/')),
    publisherLines.map(line => line.text.startsWith('Received') ? { ...line, text: 'A cited study describes prior research.' } : line),
    publisherLines.map(line => line.text.startsWith('https://doi.org/') ? { ...line, text: 'https://doi.org/10.1234/cited' } : line),
    publisherLines.map(line => line.text.startsWith('https://doi.org/') ? { ...line, y: 350 } : line),
  ]) {
    const result = await extractPdfMetadata(pdf({ title: publisherTitle, subject: publisherSubject, lines: altered }));
    assert.equal(result.metadata.title, publisherTitle); assert.equal(result.metadata.doi, '');
  }
});
test('a stale embedded title does not authorize publisher-footer identity or legacy title repair', async () => {
  const result = await extractPdfMetadata(pdf({ title: 'An Unrelated Embedded Article Title', subject: publisherSubject, lines: publisherLines }));
  assert.equal(result.metadata.title, publisherTitle); assert.equal(result.metadata.doi, '');
  assert.equal(result.supersededPdfFields?.title, undefined);
});
test('actual Node legacy PDF.js reads embedded Unicode title, authors and page count without modifying bytes', async () => {
  const bytes = pdf({ title: '可靠文献检索系统研究', author: '张三; 李四', creation: 'D:20250101000000', pages: 2 }); const original = bytes.slice();
  const result = await extractPdfMetadata(bytes);
  assert.equal(result.metadata.title, '可靠文献检索系统研究'); assert.equal(result.metadata.authors, '张三; 李四'); assert.equal(result.metadata.year, null); assert.equal(result.pageCount, 2); assert.deepEqual(bytes, original);
});
test('actual first-page layout skips running journal header and identifies title, authors, DOI and publication year', async () => {
  const result = await extractPdfMetadata(pdf({ title: 'Microsoft Word - Document.docx', author: 'Adobe Acrobat', lines }));
  assert.deepEqual(result.metadata, { title: 'Reliable Retrieval for Research', authors: 'Alice Smith and Bob Jones', doi: '10.1234/example.2024', year: 2024, venue: '', titleSource: 'pdf', bibliography: { type: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', version: 'unknown', source: 'pdf' } });
});
test('actual XMP dc:title/dc:creator and prism bibliographic fields take precedence over generic Info', async () => {
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Verified Scientific Metadata</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Alice Smith</rdf:li><rdf:li>Bob Jones</rdf:li></rdf:Seq></dc:creator><prism:doi>10.5555/verified</prism:doi><prism:publicationDate>2023-09-01</prism:publicationDate><prism:publicationName>Example Journal</prism:publicationName></rdf:Description></rdf:RDF></x:xmpmeta>';
  const result = await extractPdfMetadata(pdf({ title: 'Untitled', xmp, creation: 'D:20260101' }));
  assert.deepEqual(result.metadata, { title: 'Verified Scientific Metadata', authors: 'Alice Smith; Bob Jones', doi: '10.5555/verified', year: 2023, venue: 'Example Journal', titleSource: 'pdf', bibliography: { type: 'unknown', authors: [{ literal: 'Alice Smith' }, { literal: 'Bob Jones' }], volume: '', issue: '', pages: '', publisher: '', url: '', version: 'unknown', source: 'pdf' } });
});
test('actual multiline title joins only adjacent equal-sized title lines', async () => {
  const result = await extractPdfMetadata(pdf({ lines: [{ text: 'Reliable Retrieval Methods', size: 20, y: 700 }, { text: 'for Scientific Discovery', size: 20, y: 675 }, { text: 'Alice Smith', size: 12, y: 640 }, { text: 'Body text contains a scientific abstract.', size: 10, y: 400 }] }));
  assert.equal(result.metadata.title, 'Reliable Retrieval Methods for Scientific Discovery'); assert.equal(result.metadata.authors, 'Alice Smith');
});
test('scan-like no-text page does not invent metadata or OCR, generic titles do not count', async () => {
  const result = await extractPdfMetadata(pdf({ title: 'Untitled', author: 'Administrator', creation: 'D:20241201' }));
  assert.deepEqual(result.metadata, { title: '', authors: '', doi: '', year: null, venue: '' }); assert.ok(result.warnings.some(value => value.includes('未执行OCR')));
});
test('ambiguous first-page DOIs and arbitrary body years stay unresolved; creation date is not publication', async () => {
  const result = await extractPdfMetadata(pdf({ creation: 'D:20260101', lines: [{ text: 'Unformatted body text dated 2020', size: 10, y: 700 }, { text: '10.1234/one and 10.1234/two', size: 10, y: 600 }] }));
  assert.equal(result.metadata.doi, ''); assert.equal(result.metadata.year, null); assert.equal(result.metadata.title, '');
});
test('first-page English and Chinese reference lists cannot supply DOI or title for the current paper', async () => {
  for (const heading of ['References', '参考文献']) {
    const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Reliable Retrieval for Research</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta>';
    const result = await extractPdfMetadata(pdf({ xmp, lines: [{ text: heading, size: 18, y: 700 }, { text: '10.1234/referenced-paper', size: 10, y: 600 }] }));
    assert.equal(result.metadata.doi, '');
  }
});
test('sole DOI citations in abstract or introduction prose never become the current paper DOI', async () => {
  for (const citation of ['Previous work (10.1234/cited) inspired this study.', 'See DOI: 10.1234/cited for the original method.', 'We extend https://doi.org/10.1234/cited with new experiments.']) {
    const result = await extractPdfMetadata(pdf({ title: 'Reliable Retrieval for Research', lines: [{ text: 'Reliable Retrieval for Research', size: 20, y: 700 }, { text: 'Abstract', size: 12, y: 580 }, { text: citation, size: 10, y: 400 }] }));
    assert.equal(result.metadata.title, 'Reliable Retrieval for Research'); assert.equal(result.metadata.doi, '');
  }
});

test('spaced Chinese body headings exclude standalone cited DOI lines from paper identity', async () => {
  for (const heading of ['摘 要', '摘　要：', '1 引 言', '相 关 工 作', '参 考 文 献']) {
    const result = await extractPdfMetadata(pdf({ lines: [
      { text: 'Reliable Retrieval for Research', size: 20, y: 700 },
      { text: heading, size: 12, y: 620 },
      { text: 'Our approach follows prior work at', size: 10, y: 590 },
      { text: 'https://doi.org/10.1234/cited', size: 10, y: 578 },
    ] }));
    assert.equal(result.metadata.doi, '', heading);
    assert.equal(result.metadata.title, 'Reliable Retrieval for Research');
  }
});

test('actual PDF Info and first-page display authors cannot be replaced by a conflicting preprint author', async () => {
  const title = 'Reliable Retrieval for Research';
  const preprint: BibliographicMetadata = { title, titleSource: 'openalex', authors: 'Bob Jones', year: 2024, doi: '10.48550/arxiv.2401.00001', venue: '', bibliography: { type: 'preprint', version: 'preprint', source: 'openalex', authors: [{ literal: 'Bob Jones' }], volume: '', issue: '', pages: '', publisher: '', url: 'https://doi.org/10.48550/arxiv.2401.00001' } };
  for (const fixture of [pdf({ title, author: 'Alice Smith' }), pdf({ title: 'Untitled', lines: [{ text: title, size: 20, y: 700 }, { text: 'Alice Smith', size: 12, y: 660 }, { text: 'Abstract', size: 12, y: 540 }] })]) {
    const local = (await extractPdfMetadata(fixture)).metadata;
    assert.equal(local.authors, 'Alice Smith'); assert.deepEqual(local.bibliography?.authors, []);
    assert.equal(pickAutomaticMetadata(local, { source: 'openalex', query: title, candidates: [preprint], notices: ['预印本'] }), null);
    const correct = { ...preprint, authors: 'Alice Smith; Bob Jones', bibliography: { ...preprint.bibliography!, authors: [{ literal: 'Alice Smith' }, { literal: 'Bob Jones' }] } };
    assert.equal(pickAutomaticMetadata(local, { source: 'openalex', query: title, candidates: [correct] })?.authors, 'Alice Smith; Bob Jones');
  }
});

test('actual folded body citations cannot supply DOI even when a DOI, link or field fills its own line', async () => {
  for (const heading of ['Abstract', '1. Introduction', '摘要', '一、引言']) {
    for (const identity of ['https://doi.org/10.1234/cited', '10.1234/cited', 'DOI: 10.1234/cited']) {
      const result = await extractPdfMetadata(pdf({ title: 'Reliable Retrieval for Research', lines: [{ text: heading, size: 12, y: 620 }, { text: 'Our approach follows prior work at', size: 10, y: 590 }, { text: identity, size: 10, y: 578 }, { text: 'and extends it with experiments', size: 10, y: 566 }] }));
      assert.equal(result.metadata.title, 'Reliable Retrieval for Research'); assert.equal(result.metadata.doi, '');
    }
  }
  // No recognised body heading does not authorize a lower-page identity line either.
  const low = await extractPdfMetadata(pdf({ title: 'Reliable Retrieval for Research', lines: [{ text: 'Our approach follows prior work at', size: 10, y: 440 }, { text: 'https://doi.org/10.1234/cited', size: 10, y: 428 }, { text: 'and extends it with experiments', size: 10, y: 416 }] }));
  assert.equal(low.metadata.doi, '');
});
test('explicit DOI fields and standalone bibliographic DOI links remain supported', async () => {
  for (const field of ['DOI: 10.1234/Current.', 'Digital Object Identifier: 10.1234/Current', 'https://doi.org/10.1234/Current', 'http://dx.doi.org/10.1234/Current', '10.1234/Current']) {
    const result = await extractPdfMetadata(pdf({ lines: [{ text: 'Reliable Retrieval for Research', size: 20, y: 700 }, { text: field, size: 10, y: 650 }, { text: 'We extend previous work (10.1234/cited).', size: 10, y: 400 }] }));
    assert.equal(result.metadata.doi, '10.1234/current');
  }
  const ambiguous = await extractPdfMetadata(pdf({ lines: [{ text: 'DOI: 10.1234/one', size: 10, y: 700 }, { text: 'DOI: 10.1234/two', size: 10, y: 650 }] }));
  assert.equal(ambiguous.metadata.doi, '');
});
test('filename-like Info title needs independent layout evidence; real named files remain supported', async () => {
  const hidden = await extractPdfMetadata(pdf({ title: '2020ICML线性注意力机制' }), '2020ICML线性注意力机制.pdf');
  assert.equal(hidden.metadata.title, ''); assert.equal(hidden.metadata.titleSource, undefined); assert.ok(hidden.warnings.some(w => w.includes('文件名相同')));
  const recovered = await extractPdfMetadata(pdf({ title: '2020ICML线性注意力机制', lines }), '2020ICML线性注意力机制.pdf');
  assert.equal(recovered.metadata.title, 'Reliable Retrieval for Research'); assert.equal(recovered.metadata.titleSource, 'pdf'); assert.ok(recovered.warnings.some(w => w.includes('冲突')));
  const named = await extractPdfMetadata(pdf({ title: 'Reliable Retrieval for Research', lines }), 'Reliable Retrieval for Research.pdf');
  assert.equal(named.metadata.title, 'Reliable Retrieval for Research');
});
test('conflicting embedded template title loses stale fields but preserves frontmatter DOI safety', async () => {
  const result = await extractPdfMetadata(pdf({ title: 'Some Completely Different Paper', author: 'Wrong Person', lines }));
  assert.equal(result.metadata.title, 'Reliable Retrieval for Research'); assert.equal(result.metadata.authors, 'Alice Smith and Bob Jones'); assert.equal(result.metadata.doi, '10.1234/example.2024'); assert.equal(result.metadata.titleSource, 'pdf');
});
test('short Chinese Info and layout titles remain reliable', async () => {
  assert.equal((await extractPdfMetadata(pdf({ title: '机器学习' }))).metadata.title, '机器学习');
  const result = await extractPdfMetadata(pdf({ lines: [{ text: '机器学习', size: 22, y: 700 }, { text: '张三', size: 10, y: 600 }, { text: '摘要', size: 12, y: 400 }] }));
  assert.equal(result.metadata.title, '机器学习'); assert.equal(result.metadata.titleSource, 'pdf');
});
test('invalid PDF fails rather than reporting invented success', async () => { await assert.rejects(extractPdfMetadata(new TextEncoder().encode('not a valid pdf document'))); });

const cnkiTitle = '机理和智能融合下压裂泵压预测及应用';
const cnkiDoi = '10.3969/j.issn.2096-1693.2024.04.044';
const cnkiLines = [
  { text: '石油科学通报 2024 年 8 月 第 9 卷第 4 期：586-603', size: 8.5, y: 756 },
  { text: cnkiTitle, size: 20, y: 680 },
  { text: '1 1,2* 1 1 1', size: 7, y: 647 },
  { text: '李格轩，陈志明，胡连博，廖新维，张来斌', size: 12, y: 643 },
  { text: '1 中国石油大学石油工程学院', size: 8, y: 620 },
  { text: '摘要 本文研究压裂泵压预测方法。', size: 10, y: 530 },
  { text: 'Pump pressure prediction and application based on mechanism and', size: 16, y: 256 },
  { text: 'intelligence', size: 16, y: 232 },
  { text: 'Abstract Efficient development of shale oil and gas.', size: 9.5, y: 137 },
  { text: '引用格式： 李格轩 , 陈志明 , 胡连博 , 廖新维 , 张来斌 . ' + cnkiTitle + ' . 石油科学通报 , 2024, 04: 586-603', size: 8, y: 96 },
  { text: 'LI Gexuan, CHEN Zhiming, HU Lianbo, LIAO Xinwei, ZHANG Laibin. Pump pressure prediction and application based on mechanism', size: 8, y: 84 },
  { text: 'and intelligence. Petroleum Science Bulletin, 2024, 04: 586-603. doi: ' + cnkiDoi, size: 8, y: 72 },
  { text: '©2016—2024 中国石油大学 清华大学出版社有限公司 www.cup.edu.cn/sykxtb', size: 8, y: 52 },
];
function assertCnki(result: Awaited<ReturnType<typeof extractPdfMetadata>>): void {
  assert.equal(result.metadata.title, cnkiTitle);
  assert.equal(result.metadata.authors, '李格轩，陈志明，胡连博，廖新维，张来斌');
  assert.equal(result.metadata.year, 2024); assert.equal(result.metadata.venue, '石油科学通报'); assert.equal(result.metadata.doi, cnkiDoi);
  assert.deepEqual(result.metadata.bibliography, { type: 'article-journal', authors: ['李格轩', '陈志明', '胡连博', '廖新维', '张来斌'].map(literal => ({ literal })), volume: '9', issue: '4', pages: '586-603', publisher: '', url: '', version: 'published', source: 'pdf' });
  assert.deepEqual(result.supersededPdfFields, { authors: 'CNKI', year: 2016 });
  assert.equal(result.identityConflict, undefined);
}
test('CNKI platform author, separate superscripts and bilingual self citation recover exact journal metadata', async () => {
  assertCnki(await extractPdfMetadata(pdf({ author: 'CNKI', lines: cnkiLines })));
});
test('superscript fragments above a split author baseline do not mask or reorder names', async () => {
  const split = cnkiLines.flatMap(line => line.y === 643 ? [
    { text: '李格轩', size: 12, y: 643, x: 72 }, { text: '，陈志明', size: 12, y: 643, x: 110 },
    { text: '，胡连博', size: 12, y: 643, x: 160 }, { text: '，廖新维', size: 12, y: 643, x: 210 }, { text: '，张来斌', size: 12, y: 643, x: 260 },
  ] : [line]);
  assertCnki(await extractPdfMetadata(pdf({ author: 'CNKI', lines: split })));
});
test('platform names alone never become authors and recovery evidence requires actual names', async () => {
  for (const author of ['CNKI', '中国知网', '万方数据', 'CQVIP', 'TTKN']) {
    const result = await extractPdfMetadata(pdf({ title: cnkiTitle, author }));
    assert.equal(result.metadata.authors, ''); assert.equal(result.supersededPdfFields, undefined);
  }
  const genuine = await extractPdfMetadata(pdf({ title: cnkiTitle, author: '李格轩' }));
  assert.equal(genuine.metadata.authors, '李格轩'); assert.equal(genuine.supersededPdfFields, undefined);
});
test('unrelated self citation titles, bibliography fields and English continuations cannot donate a footer DOI', async () => {
  const changes = [
    (text: string) => text.startsWith('引用格式') ? text.replace(cnkiTitle, '另一篇完全不同的研究') : text,
    (text: string) => text.startsWith('引用格式') ? text.replace('石油科学通报', '其他科学通报') : text,
    (text: string) => text.startsWith('引用格式') ? text.replace('2024', '2023') : text,
    (text: string) => text.startsWith('引用格式') ? text.replace('586-603', '1-20') : text,
    (text: string) => text.startsWith('LI Gexuan') ? text.replace('Pump pressure prediction and application based on mechanism', 'Unrelated analysis based on mechanism') : text,
    (text: string) => text.startsWith('LI Gexuan') ? '[1] ' + text : text,
    (text: string) => text.startsWith('LI Gexuan') ? text.replace('Pump pressure prediction and application based on mechanism', 'pressure prediction and application based on mechanism') : text,
    (text: string) => text.startsWith('and intelligence.') ? text.replace('2024', '2023') : text,
  ];
  for (const change of changes) {
    const result = await extractPdfMetadata(pdf({ author: 'CNKI', lines: cnkiLines.map(line => ({ ...line, text: change(line.text) })) }));
    assert.equal(result.metadata.doi, ''); assert.equal(result.metadata.year, 2024);
  }
  const reference = await extractPdfMetadata(pdf({ lines: cnkiLines.filter(line => line.y > 96 || line.y === 52).concat([{ text: '参考文献', size: 8, y: 96 }, { text: 'doi: ' + cnkiDoi, size: 8, y: 84 }]) }));
  assert.equal(reference.metadata.doi, '');
});
test('complete title anchored Chinese self citation supports its own DOI but stops before unrelated prose', async () => {
  const direct = cnkiLines.filter(line => ![84, 72].includes(line.y)).map(line => line.y === 96 ? { ...line, text: line.text + '. doi: ' + cnkiDoi } : line);
  assert.equal((await extractPdfMetadata(pdf({ lines: direct }))).metadata.doi, cnkiDoi);
  const unrelated = cnkiLines.filter(line => ![84, 72].includes(line.y)).concat([{ text: 'doi: 10.1234/cited-paper', size: 8, y: 84 }]);
  assert.equal((await extractPdfMetadata(pdf({ lines: unrelated }))).metadata.doi, '');
});
test('malformed publication headers and website copyright never supply publication fields or year repair evidence', async () => {
  for (const header of ['石油科学通报 2024 年 13 月 第 9 卷第 4 期：586-603', '石油科学通报 2024 年 8 月 第 9 卷第 4 期：603-586', '石油科学通报 2024年8月', '©2016—2024 第9卷第4期：586-603', '石油科学通报 2024 年 8 月 第 9 卷第 0 期：586-603']) {
    const result = await extractPdfMetadata(pdf({ lines: cnkiLines.map(line => line.y === 756 ? { ...line, text: header } : line) }));
    assert.equal(result.metadata.year, null); assert.equal(result.metadata.venue, ''); assert.equal(result.metadata.doi, ''); assert.equal(result.supersededPdfFields, undefined);
  }
});
test('self citation conflicts preserve embedded DOI and flag identity conflict', async () => {
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"><prism:doi>10.1234/embedded</prism:doi></rdf:Description></rdf:RDF></x:xmpmeta>';
  const result = await extractPdfMetadata(pdf({ xmp, lines: cnkiLines }));
  assert.equal(result.metadata.doi, '10.1234/embedded'); assert.equal(result.identityConflict, true);
});
test('embedded publication year and conflicting title do not manufacture legacy repair provenance', async () => {
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"><prism:publicationDate>2024-08-01</prism:publicationDate></rdf:Description></rdf:RDF></x:xmpmeta>';
  const withYear = await extractPdfMetadata(pdf({ xmp, lines: cnkiLines }));
  assert.equal(withYear.metadata.year, 2024); assert.equal(withYear.supersededPdfFields, undefined);
  const conflict = await extractPdfMetadata(pdf({ title: 'Another Completely Different Paper', author: 'CNKI', lines: cnkiLines }));
  assert.equal(conflict.supersededPdfFields?.authors, undefined);
});
test('actual user CNKI PDF extraction preserves source SHA256 and recovers all verified fields', { skip: process.env.QIDU_CNKI_ACTUAL_PDF !== '1' }, async () => {
  const diagnosis: unknown = JSON.parse(await readFile('reports/cnki-diagnosis.json', 'utf8'));
  assert.ok(diagnosis && typeof diagnosis === 'object' && 'source' in diagnosis && typeof diagnosis.source === 'string' && 'sha256' in diagnosis && typeof diagnosis.sha256 === 'string');
  const bytes = new Uint8Array(await readFile(diagnosis.source));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), diagnosis.sha256);
  const result = await extractPdfMetadata(bytes, diagnosis.source);
  assertCnki(result); assert.equal(result.pageCount, 18); assert.deepEqual(result.warnings, []);
  assert.equal(createHash('sha256').update(await readFile(diagnosis.source)).digest('hex'), diagnosis.sha256);
  console.log('Verified actual CNKI PDF:', JSON.stringify(result));
});

const sandRiskTitle = '数据-机理权重动态调节驱动的压裂砂堵风险预警模型';
const sandRiskDoi = '10.3969/j.issn.1006-768x.2026.01.25';
const sandRiskLines = [
  { text: '第 49 卷 第 1 期', size: 9, y: 760, x: 72 },
  { text: '钻 采 工 艺', size: 9, y: 760, x: 260 },
  { text: 'Vol. 49 No. 1', size: 8, y: 748 },
  { text: '数据- 机理权重动态调节驱动的', size: 20, y: 700 },
  { text: '压裂砂堵风险预警模型', size: 20, y: 675 },
  { text: '李雨峰，盛茂，庄晓莹，谷丽宏，田守嶒', size: 12, y: 640 },
  { text: '摘 要：有效预警压裂砂堵是安全高效作业的关键。', size: 9, y: 560 },
  { text: '关键词：压裂监测；风险预警', size: 9, y: 446 },
  { text: 'DOI：10. 3969/J. ISSN. 1006-768X. 2026. 01. 25', size: 8, y: 432 },
  { text: '引用格式：李雨峰，盛茂，庄晓莹，等 . ' + sandRiskTitle + '［ J ］. 钻采工艺，2026，49（1）：', size: 9, y: 418 },
  { text: '229-238', size: 9, y: 404 },
  { text: 'LI Yufeng, SHENG Mao, ZHUANG Xiaoying, et al. A Sand Screenout Early Warning Model', size: 9, y: 390 },
  { text: 'for Hydraulic Fracturing [J]. Drilling and Production Technology, 2026, 49(1):229-238', size: 9, y: 376 },
  { text: 'Abstract: Effective early warning of sand screenout.', size: 9, y: 220 },
];
function assertSandRisk(result: Awaited<ReturnType<typeof extractPdfMetadata>>): void {
  assert.equal(result.metadata.title, sandRiskTitle);
  assert.equal(result.metadata.authors, '李雨峰，盛茂，庄晓莹，谷丽宏，田守嶒');
  assert.equal(result.metadata.year, 2026); assert.equal(result.metadata.venue, '钻采工艺'); assert.equal(result.metadata.doi, sandRiskDoi);
  assert.deepEqual(result.metadata.bibliography, { type: 'article-journal', authors: ['李雨峰', '盛茂', '庄晓莹', '谷丽宏', '田守嶒'].map(literal => ({ literal })), volume: '49', issue: '1', pages: '229-238', publisher: '', url: '', version: 'published', source: 'pdf' });
  assert.equal(result.identityConflict, undefined); assert.equal(result.supersededPdfFields, undefined);
}
test('split journal header and cross-line exact self citation recover publication fields and adjacent spaced DOI', async () => {
  assertSandRisk(await extractPdfMetadata(pdf({ lines: sandRiskLines })));
  const wrapped = sandRiskLines.flatMap(line => line.y === 418 ? [
    { ...line, text: '引用格式：李雨峰，盛茂，庄晓莹，等 . 数据-机理权重动态调节驱动的' },
    { ...line, text: '压裂砂堵风险预警模型［J］. 钻采工艺，2026，49（1）：', y: 404 },
  ] : line.y <= 404 ? [{ ...line, y: line.y - 14 }] : [line]);
  assertSandRisk(await extractPdfMetadata(pdf({ lines: wrapped })));
});
test('cross-line self citation rejects wrong title, venue, volume, issue, malformed pages and missing journal marker', async () => {
  for (const [from, to] of [[sandRiskTitle, '另一篇完全不同的论文'], ['钻采工艺', '其他科学通报'], ['49（1）', '48（1）'], ['49（1）', '49（2）'], ['［ J ］', ''], ['229-238', '238-229']]) {
    const fixture = sandRiskLines.map(line => [418, 404].includes(line.y) ? { ...line, text: line.text.replace(from, to) } : line);
    const result = await extractPdfMetadata(pdf({ lines: fixture }));
    assert.equal(result.metadata.year, null, from); assert.equal(result.metadata.venue, '', from); assert.equal(result.metadata.doi, '', from);
    assert.equal(result.metadata.bibliography?.volume, ''); assert.equal(result.metadata.bibliography?.pages, '');
  }
});
test('self citation requires running venue and volume issue evidence above the title', async () => {
  for (const fixture of [sandRiskLines.filter(line => line.x !== 260), sandRiskLines.filter(line => line.text !== '第 49 卷 第 1 期'), sandRiskLines.map(line => line.y === 760 ? { ...line, y: 460 } : line)]) {
    const result = await extractPdfMetadata(pdf({ lines: fixture }));
    assert.equal(result.metadata.year, null); assert.equal(result.metadata.venue, ''); assert.equal(result.metadata.doi, '');
  }
});
test('nonadjacent DOI, intervening prose, trailing fields and prose DOI mentions cannot donate an identity', async () => {
  const variants = [
    sandRiskLines.map(line => line.y === 432 ? { ...line, y: 490 } : line),
    sandRiskLines.map(line => line.y === 432 ? { ...line, y: 446 } : line).filter(line => !line.text.startsWith('关键词')).concat([{ text: '额外说明：请参考相关研究。', size: 8, y: 432 }]),
    sandRiskLines.map(line => line.y === 432 ? { ...line, y: 362 } : line),
    sandRiskLines.map(line => line.y === 432 ? { ...line, text: '相关研究 DOI：10. 3969/J. ISSN. 1006-768X. 2026. 01. 25' } : line),
    sandRiskLines.map(line => line.y === 432 ? { ...line, text: line.text + ' see related research' } : line),
    sandRiskLines.map(line => line.y === 432 ? { ...line, text: line.text + ' 10.1234/another' } : line),
  ];
  for (const fixture of variants) {
    const result = await extractPdfMetadata(pdf({ lines: fixture }));
    assert.equal(result.metadata.year, 2026); assert.equal(result.metadata.venue, '钻采工艺'); assert.equal(result.metadata.doi, '');
  }
});
test('body citations and spaced body headings cannot unlock cross-line journal extraction', async () => {
  for (const heading of ['1. Introduction', '1 引 言', '背 景', '参 考 文 献', 'References']) {
    const fixture = sandRiskLines.concat([{ text: heading, size: 10, y: 470 }]);
    const result = await extractPdfMetadata(pdf({ lines: fixture }));
    assert.equal(result.metadata.year, null, heading); assert.equal(result.metadata.venue, '', heading); assert.equal(result.metadata.doi, '', heading);
  }
  const reference = sandRiskLines.map(line => line.y === 418 ? { ...line, text: line.text.replace('引用格式：', '[1] ') } : line);
  assert.equal((await extractPdfMetadata(pdf({ lines: reference }))).metadata.doi, '');
});
test('spaced abstract headings still stop ordinary DOI scanning without corroborated self citation', async () => {
  for (const heading of ['摘 要', '引 言', '参 考 文 献']) {
    const result = await extractPdfMetadata(pdf({ lines: [{ text: sandRiskTitle, size: 20, y: 700 }, { text: heading, size: 10, y: 620 }, { text: 'DOI: 10.1234/body', size: 10, y: 600 }] }));
    assert.equal(result.metadata.doi, '');
  }
});
test('self citation year comes from citation rather than DOI and journal names are not hard coded', async () => {
  const fixture = sandRiskLines.map(line => ({ ...line, text: line.text.replace('钻 采 工 艺', '新 型 材 料').replace('钻采工艺', '新型材料').replace('，2026，', '，2025，') }));
  const result = await extractPdfMetadata(pdf({ lines: fixture }));
  assert.equal(result.metadata.year, 2025); assert.equal(result.metadata.venue, '新型材料'); assert.equal(result.metadata.doi, sandRiskDoi);
});
test('adjacent self citation DOI conflicts preserve embedded identity and expose the conflict', async () => {
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"><prism:doi>10.1234/embedded</prism:doi></rdf:Description></rdf:RDF></x:xmpmeta>';
  const result = await extractPdfMetadata(pdf({ xmp, lines: sandRiskLines }));
  assert.equal(result.metadata.doi, '10.1234/embedded'); assert.equal(result.identityConflict, true);
});
test('Chinese title layout cleanup preserves English words, English hyphens and mixed-script boundaries', async () => {
  for (const title of ['Data - Mechanism Dynamic Weight Adjustment', '数据驱动 Machine Learning 风险预测']) {
    const result = await extractPdfMetadata(pdf({ lines: [{ text: title, size: 20, y: 700 }, { text: 'Abstract', size: 10, y: 400 }] }));
    assert.equal(result.metadata.title, title);
  }
});
test('actual sand risk PDF extraction preserves SHA256 and recovers verified bibliographic fields', { skip: process.env.QIDU_SAND_RISK_ACTUAL_PDF !== '1' }, async () => {
  const diagnosis: unknown = JSON.parse(await readFile('reports/sand-risk-diagnosis.json', 'utf8'));
  assert.ok(diagnosis && typeof diagnosis === 'object' && 'source' in diagnosis && typeof diagnosis.source === 'string' && 'sha256' in diagnosis && typeof diagnosis.sha256 === 'string');
  assert.equal(diagnosis.sha256, 'f6531a4e3c47d12a3671912bc2d3dd4ee3e1973bee191eb5ab7050cec57221e9');
  const bytes = new Uint8Array(await readFile(diagnosis.source));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), diagnosis.sha256);
  const result = await extractPdfMetadata(bytes, diagnosis.source);
  assertSandRisk(result); assert.equal(result.pageCount, 10); assert.deepEqual(result.warnings, []);
  assert.equal(createHash('sha256').update(await readFile(diagnosis.source)).digest('hex'), diagnosis.sha256);
  console.log('Verified actual sand risk PDF:', JSON.stringify(result));
});

function work(doi = '10.1234/example', title = 'Reliable Retrieval for Research'): Record<string, unknown> {
  return { DOI: doi, title: [title], type: 'journal-article', author: [{ given: 'Alice', family: 'Smith' }], 'container-title': ['Example Journal'], 'published-print': { 'date-parts': [[2024, 5, 10]] }, created: { 'date-parts': [[2026]] } };
}
function json(message: unknown, init: ResponseInit = {}): Response { return new Response(JSON.stringify({ status: 'ok', message }), { ...init, headers: { 'content-type': 'application/json' } }); }
const local: BibliographicMetadata = { title: 'Reliable Retrieval for Research', authors: '', year: null, doi: '', venue: '' };
test('DOI exact lookup sends only encoded DOI via fixed HTTPS GET; verifies returned DOI and publication fields', async () => {
  let request = ''; let options: RequestInit | undefined;
  const fetchImpl: CrossrefFetch = async (url, init) => { request = url; options = init; return json(work()); };
  const result = await lookupCrossref({ doi: 'https://doi.org/10.1234/EXAMPLE', title: 'private title' }, fetchImpl);
  assert.equal(request, 'https://api.crossref.org/works/10.1234%2Fexample'); assert.equal(options?.method, 'GET'); assert.equal(options?.redirect, 'error'); assert.equal(options?.body, undefined); assert.equal(options?.credentials, 'omit');
  assert.equal(result.candidates[0].year, 2024); assert.equal(result.candidates[0].authors, 'Alice Smith');
  assert.equal(pickAutomaticMetadata({ ...local, doi: '10.1234/example' }, result)?.venue, 'Example Journal');
  await assert.rejects(lookupCrossref({ doi: '10.1234/example' }, async () => json(work('10.1234/other'))), /DOI与查询不符/);
  await assert.rejects(lookupCrossref({ doi: '10.1234/example' }, async () => json({})), /DOI与查询不符/);
});
test('title query uses query.bibliographic candidates and only unique normalized exact title is automatic', async () => {
  const result = await lookupCrossref({ title: local.title }, async url => { const parsed = new URL(url); assert.equal(parsed.origin, 'https://api.crossref.org'); assert.equal(parsed.searchParams.get('query.bibliographic'), local.title); assert.equal(parsed.searchParams.get('query.title'), null); assert.equal(parsed.searchParams.get('rows'), '5'); return json({ items: [work(), work('10.1234/other', 'A Related Retrieval Study')] }); });
  assert.equal(result.candidates.length, 1); assert.equal(pickAutomaticMetadata(local, result)?.doi, '10.1234/example');
  const normalized = { ...local, title: 'Reliable retrieval: for research' }; assert.ok(pickAutomaticMetadata(normalized, result));
  assert.equal(pickAutomaticMetadata(local, { ...result, candidates: [...result.candidates, result.candidates[0]] }), null);
  assert.equal(pickAutomaticMetadata({ ...local, title: 'Similar Retrieval for Research' }, result), null);
  assert.equal(pickAutomaticMetadata({ ...local, doi: '10.1234/unrelated' }, result), null);
  assert.equal(pickAutomaticMetadata(local, { ...result, query: 'A stale unrelated lookup title' }), null);
});
test('candidate scores do not authorize fuzzy overwrites; exact DOI query cannot change conflicting local DOI', () => {
  const result: MetadataLookup = { source: 'crossref', query: '10.1234/example', candidates: [{ ...local, doi: '10.1234/example', title: 'A Different Paper Title' }] };
  assert.equal(pickAutomaticMetadata(local, result), null); assert.equal(pickAutomaticMetadata({ ...local, doi: '10.1234/example' }, result), null);
  assert.equal(pickAutomaticMetadata({ ...local, title: '', doi: '10.1234/example' }, result)?.title, 'A Different Paper Title');
  assert.equal(pickAutomaticMetadata({ ...local, title: 'Untitled', doi: '10.1234/example' }, result)?.title, 'A Different Paper Title');
  assert.equal(result.candidates[0].title, 'A Different Paper Title');
  assert.equal(pickAutomaticMetadata({ ...local, doi: '10.1234/another' }, result), null);
});
test('malformed queries reject without invoking fetch and do not allow arbitrary URLs', async () => {
  let calls = 0; const noFetch: CrossrefFetch = async () => { calls++; return json(work()); };
  for (const query of [{ doi: 'https://evil.example/pdf' }, { title: 'https://evil.example/pdf' }, { title: 'short' }, { title: 'x'.repeat(501) }, { doi: '10.1234/test?redirect=evil' }, { title: local.title, url: 'https://evil.example' }]) await assert.rejects(lookupCrossref(query, noFetch));
  assert.equal(calls, 0);
});
test('404 DOI is an empty lookup; rate limit errors, invalid payloads and content types are explicit', async () => {
  assert.equal((await lookupCrossref({ doi: '10.1234/none' }, async () => new Response(null, { status: 404 }))).candidates.length, 0);
  await assert.rejects(lookupCrossref({ title: local.title }, async () => new Response(null, { status: 429 })), /HTTP 429/);
  await assert.rejects(lookupCrossref({ title: local.title }, async () => new Response('<html>bad</html>', { headers: { 'content-type': 'text/html' } })), /响应类型无效/);
  await assert.rejects(lookupCrossref({ title: local.title }, async () => new Response('{bad', { headers: { 'content-type': 'application/json' } })), /有效JSON/);
  await assert.rejects(lookupCrossref({ title: local.title }, async () => json({})), /响应结构无效/);
});
test('redirects and foreign response origins are rejected even with a custom fetch implementation', async () => {
  await assert.rejects(lookupCrossref({ title: local.title }, async () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } })), /重定向/);
  const foreign = json({ items: [work()] }); Object.defineProperty(foreign, 'url', { value: 'https://evil.example/data' });
  await assert.rejects(lookupCrossref({ title: local.title }, async () => foreign), /重定向/);
});
test('response cap checks both declared and streamed bytes and cancels oversize streams', async () => {
  const declared = json(work()); declared.headers.set('content-length', String(1024 * 1024 + 1));
  await assert.rejects(lookupCrossref({ doi: '10.1234/example' }, async () => declared), /超过1MB/);
  let cancelled = false; const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel() { cancelled = true; } });
  await assert.rejects(lookupCrossref({ title: local.title }, async () => new Response(stream, { headers: { 'content-type': 'application/json' } })), /超过1MB/); assert.equal(cancelled, true);
});
test('8s timeout rejects a fetch that ignores AbortSignal, no unbounded network wait', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let signal: AbortSignal | null | undefined;
  const pending = lookupCrossref({ title: local.title }, (_url, init) => { signal = init.signal; return new Promise<Response>(() => undefined); });
  const rejected = assert.rejects(pending, /查询超时/); t.mock.timers.tick(8000); await rejected; assert.equal(signal?.aborted, true);
});

const onlineFirstTitle = '基于测井数据的煤体结构识别——以西部区块为例';
const onlineFirstDoi = '10.1234/issn.1001-1986.26.06.0001';
const coverLines = [
  { text: '煤田地质与勘探', size: 9, y: 750 },
  { text: '《煤田地质与勘探》网络首发论文', size: 15, y: 640 },
  { text: '题目：', size: 10, y: 590 },
  { text: '基于测井数据的煤体结构识别', size: 10, y: 590, x: 171 },
  { text: '——以西部区块为例', size: 10, y: 575, x: 171 },
  { text: '作者：', size: 10, y: 560 },
  { text: '张三，李小四，', size: 10, y: 560, x: 171 },
  { text: '王小五', size: 10, y: 545, x: 171 },
  { text: '收稿日期：2025-12-15', size: 10, y: 530 },
  { text: '网络首发日期：2026-11-19', size: 10, y: 515 },
  { text: '引用格式：张三，李小四，等．基于测井数据的煤体结构识别——', size: 10, y: 500 },
  { text: '以西部区块为例[J/OL]．煤田地质与勘探．', size: 10, y: 485, x: 171 },
  { text: 'https://link.cnki.net/urlid/61.1155.P.20261119.1300.001', size: 10, y: 470, x: 171 },
  { text: '网络首发：在编辑部工作流程中，稿件从录用到出版要经历不同阶段。', size: 9, y: 300 },
];
const articlePage = [
  { text: '煤田地质与勘探', size: 9, y: 753 },
  { text: 'doi: 10.1234/issn.1001 – 1986.26.06.0001', size: 10, y: 730 },
  { text: '基于测井数据的煤体结构识别', size: 20, y: 700 },
  { text: '——以西部区块为例', size: 20, y: 671 },
  { text: '张三，李小四，王小五', size: 12, y: 645 },
  { text: '摘要：基于独立煤层比较不同识别方法。', size: 11, y: 593 },
  { text: 'DOI: 10.1234/cited.work', size: 10, y: 560 },
];
test('CNKI online-first cover recovers wrapped title and authors, first publication year, and the article-page DOI', async () => {
  const result = await extractPdfMetadata(pdf({ author: 'CNKI', lines: coverLines, secondPage: articlePage }));
  assert.deepEqual(result.warnings, []); assert.equal(result.pageCount, 2);
  assert.equal(result.documentKind, 'cnki-online-first');
  assert.deepEqual(result.metadata, { title: onlineFirstTitle, authors: '张三，李小四，王小五', year: 2026, venue: '煤田地质与勘探',
    doi: onlineFirstDoi, titleSource: 'pdf', bibliography: { type: 'article-journal', authors: ['张三', '李小四', '王小五'].map(literal => ({ literal })),
      volume: '', issue: '', pages: '', publisher: '', url: 'https://link.cnki.net/urlid/61.1155.P.20261119.1300.001', version: 'published', source: 'pdf' } });
  assert.deepEqual(result.supersededPdfFields, { title: '《煤田地质与勘探》网络首发论文' });
});
test('CNKI cover fields require a corroborating citation and a valid first publication date', async () => {
  for (const cover of [coverLines.filter(line => !line.text.startsWith('引用格式：')),
    coverLines.map(line => ({ ...line, text: line.text.replace('等．基于测井数据', '等．基于物理模型') })),
    coverLines.map(line => ({ ...line, text: line.text.replace('2026-11-19', '2026-02-30') })),
  ]) {
    const result = await extractPdfMetadata(pdf({ lines: cover, secondPage: articlePage }));
    assert.equal(result.documentKind, undefined); assert.equal(result.supersededPdfFields, undefined);
    assert.equal(result.metadata.title, ''); assert.equal(result.metadata.doi, '');
  }
});
test('CNKI article-page DOI requires the matching masthead and complete title and rejects conflicting DOI fields', async () => {
  for (const article of [articlePage.filter(line => line.y !== 730),
    articlePage.map(line => line.y === 671 ? { ...line, text: '——以南部区块为例' } : line),
    articlePage.map(line => line.y === 753 ? { ...line, text: '某个其他期刊' } : line),
  ]) {
    const result = await extractPdfMetadata(pdf({ lines: coverLines, secondPage: article }));
    assert.equal(result.metadata.title, onlineFirstTitle); assert.equal(result.metadata.doi, '');
  }
  const result = await extractPdfMetadata(pdf({ lines: coverLines, secondPage: [...articlePage, { text: 'DOI: 10.1234/conflict', size: 10, y: 718 }] }));
  assert.equal(result.metadata.doi, ''); assert.equal(result.identityConflict, true); assert.equal(result.supersededPdfFields, undefined);
});
