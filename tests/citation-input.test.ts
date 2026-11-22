import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citationInputPatch, parseCitationInput } from '../src/shared/citation-input';

test('GB/T citation extracts Chinese title and publication fields without treating 等 as a complete author list', () => {
  const citation = '[1] 李雨峰, 盛茂, 庄晓莹, 等. 数据-机理权重动态调节驱动的压裂砂堵风险预警模型[J]. 钻采工艺, 2026, 49(1):229-238. DOI:10.3969/j.issn.1006-768x.2026.01.25';
  const parsed = parseCitationInput(citation);
  assert.equal(parsed.title, '数据-机理权重动态调节驱动的压裂砂堵风险预警模型');
  assert.equal(parsed.venue, '钻采工艺'); assert.equal(parsed.year, 2026);
  assert.equal(parsed.volume, '49'); assert.equal(parsed.issue, '1'); assert.equal(parsed.pages, '229-238');
  assert.equal(parsed.doi, '10.3969/j.issn.1006-768x.2026.01.25');
  assert.deepEqual(citationInputPatch(parsed).bibliography?.authors, []);
});
test('APA and numbered English citations retain the article title, not authors or journal', () => {
  const apa = parseCitationInput('Zhang, T., Zhong, Y., & Gong, J. (2025). Enhanced Transformer for wellhead pressure forecasting. Engineering Applications of Artificial Intelligence, 154, 110935. https://doi.org/10.1016/j.engappai.2025.110935');
  const numbered = parseCitationInput('Zhang T, Zhong Y. Enhanced Transformer for wellhead pressure forecasting. Engineering Applications of Artificial Intelligence. 2025;154:110935.');
  for (const parsed of [apa, numbered]) {
    assert.equal(parsed.title, 'Enhanced Transformer for wellhead pressure forecasting'); assert.equal(parsed.year, 2025);
    assert.equal(parsed.venue, 'Engineering Applications of Artificial Intelligence'); assert.equal(parsed.volume, '154'); assert.equal(parsed.pages, '110935');
  }
  assert.equal(apa.doi, '10.1016/j.engappai.2025.110935');
});
test('BibTeX nested braces and RIS repeated authors parse without a server or runtime dependency', () => {
  const bib = parseCitationInput('@article{zhang2025, title={A {Transformer} for Prediction}, author={Zhang, Tao and Zhong, Yuan}, journal={Engineering Journal}, year={2025}, volume=154, pages={11--20}, doi={10.1234/test}}');
  assert.equal(bib.title, 'A Transformer for Prediction'); assert.equal(bib.authors, 'Zhang, Tao; Zhong, Yuan'); assert.equal(bib.pages, '11-20');
  const ris = parseCitationInput('TY  - JOUR\nTI  - A Transformer for Prediction\nAU  - Zhang, Tao\nAU  - Zhong, Yuan\nJO  - Engineering Journal\nPY  - 2025/06/01\nVL  - 154\nSP  - 11\nEP  - 20\nDO  - 10.1234/test\nER  -');
  assert.deepEqual(ris, bib);
});
test('title-only correction clears old citation identity without changing personal name or tags', () => {
  const patch = citationInputPatch(parseCitationInput('A New Corrected Scientific Title'));
  assert.equal(patch.bibliographicTitle, 'A New Corrected Scientific Title'); assert.equal(patch.doi, ''); assert.equal(patch.venue, '');
  assert.equal(patch.titleSource, 'manual'); assert.equal(patch.title, undefined); assert.equal(patch.tags, undefined);
  assert.deepEqual(patch.bibliography?.authors, []); assert.equal(patch.bibliography?.source, undefined);
});
test('unsupported references require a confirmed title; malformed/multiple/oversized inputs are rejected', () => {
  const parsed = parseCitationInput('Unclear reference 2025 with no recognizable boundaries');
  assert.equal(parsed.title, ''); assert.throws(() => citationInputPatch(parsed), /题名/);
  for (const text of ['', 'x'.repeat(20001), '@article{x,title={unclosed', '@article{x,title={one}}\n@article{y,title={two}}', 'TY  - JOUR\nTY  - JOUR', '[1] first\n[2] second']) assert.throws(() => parseCitationInput(text));
  assert.throws(() => citationInputPatch({ ...parseCitationInput('A Scientific Title'), doi: 'javascript:bad' }), /DOI/);
});


test('CNKI online-first citation preserves pages and Markdown URL; access date is not publication year', () => {
  const title = '基于递归特征消除与级联森林算法的煤体结构识别——以准噶尔盆地南部阜康西区块为例';
  const url = 'https://link.cnki.net/urlid/61.1155.P.20261119.1341.002';
  const prefix = `[1]王义媚,李鑫,桑树勋,等.${title}[J/OL].煤田地质与勘探`;
  for (const link of [`[${url}](${url}).\\`, `${url}。`]) {
    const result = parseCitationInput(`${prefix},1-16[2026-11-20].${link}`);
    const patch = citationInputPatch(result);
    assert.equal(patch.bibliographicTitle, title); assert.equal(patch.authors, '王义媚,李鑫,桑树勋,等');
    assert.equal(patch.venue, '煤田地质与勘探'); assert.equal(patch.year, null); assert.equal(patch.doi, '');
    assert.equal(patch.bibliography?.pages, '1-16'); assert.equal(patch.bibliography?.url, url);
    assert.equal(patch.bibliography?.volume, ''); assert.equal(patch.bibliography?.issue, '');
  }
  const journalOnly = parseCitationInput(`${prefix}.[${url}](${url})`);
  assert.equal(journalOnly.venue, '煤田地质与勘探'); assert.equal(journalOnly.pages, '');
  const dated = parseCitationInput(`${prefix},2025,17(3):1–16[2026-11-20].https://doi.org/10.1234/example.`);
  assert.equal(dated.year, 2025); assert.equal(dated.doi, '10.1234/example');
  const doiLink = 'https://doi.org/10.1234/example';
  assert.equal(parseCitationInput(`${prefix},1-16[2026-11-20].[DOI](${doiLink}).`).doi, '10.1234/example');
  assert.equal(parseCitationInput(`${prefix},1-16[2026-11-20].https://example.test/10.1234/example.`).doi, '');
  assert.equal(dated.volume, '17'); assert.equal(dated.issue, '3'); assert.equal(dated.pages, '1-16');
  const rejected = parseCitationInput(`${prefix},1-16[2026-11-20].[全文](https://user:password@example.test/paper).`);
  assert.equal(rejected.pages, '1-16'); assert.equal(citationInputPatch(rejected).bibliography?.url, '');
});
