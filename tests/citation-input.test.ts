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
