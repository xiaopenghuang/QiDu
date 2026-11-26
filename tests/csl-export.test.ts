import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import type { Paper } from '../src/shared/contracts';
import { formatCslBibliography, validateCitationExportOptions } from '../src/main/academic/csl-export';
import { CSL_LOCALES, CSL_STYLES } from '../src/main/academic/csl-assets';
function paper(id = 'p1', patch: Partial<Paper> = {}): Paper {
  return { id, title: 'My private nickname', bibliographicTitle: 'Reliable Research Methods', titleSource: 'crossref', authors: 'Ada Lovelace; Research Group', year: 2020, venue: 'Journal of Research', doi: '10.1234/methods', tags: [], collectionId: null, starred: false, status: 'unread', filename: 'file.pdf', sha256: 'a'.repeat(64), addedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', pageCount: 1, lastPage: 1, bibliography: { type: 'article-journal', version: 'published', authors: [{ given: 'Ada', family: 'Lovelace' }, { literal: 'Research Group' }], volume: '12', issue: '3', pages: '15-25', publisher: 'Research Press', url: 'https://doi.org/10.1234/methods' }, ...patch };
}
test('real pinned CSL XML + bundled locales render APA/IEEE/GB offline, with no custom formatter', () => {
  const original = globalThis.fetch; globalThis.fetch = async () => { throw new Error('network forbidden'); };
  try {
    for (const style of ['apa', 'ieee', 'gb-t-7714-2015-numeric'] as const) {
      assert.match(CSL_STYLES[style], /<bibliography/); assert.match(CSL_STYLES[style], /creativecommons.org/);
      const result = formatCslBibliography([paper()], { style });
      assert.match(result.text, /Reliable research methods|Reliable Research Methods/);
      assert.doesNotMatch(result.text, /My private nickname|file.pdf|2026/); assert.deepEqual(result.entryIds, [['p1']]);
      assert.deepEqual(result.warnings, []); assert.match(result.text, /Lovelace/i); assert.match(result.text, /2020/);
      if (style !== 'apa') assert.match(result.text, /^\[1\]/);
    }
    assert.match(CSL_LOCALES['zh-CN'], /xml:lang="zh-CN"/); assert.match(CSL_LOCALES['en-US'], /xml:lang="en-US"/);
  } finally { globalThis.fetch = original; }
});
test('APA sorts according to CSL author-date keys; numeric styles retain selection sequence', () => {
  const a = paper('z', { bibliography: { ...paper().bibliography!, authors: [{ family: 'Zulu', given: 'Alice' }] } });
  const b = paper('a', { bibliography: { ...paper().bibliography!, authors: [{ family: 'Alpha', given: 'Bob' }] } });
  assert.deepEqual(formatCslBibliography([a, b], { style: 'apa' }).entryIds, [['a'], ['z']]);
  assert.deepEqual(formatCslBibliography([a, b], { style: 'ieee' }).entryIds, [['z'], ['a']]);
  assert.deepEqual(formatCslBibliography([a, b], { style: 'gb-t-7714-2015-numeric' }).entryIds, [['z'], ['a']]);
});
test('Chinese authors and organizations retain exact order without surname guessing', () => {
  const p = paper('zh', { bibliographicTitle: '机器学习研究方法', bibliography: { ...paper().bibliography!, authors: [{ literal: '张三' }, { literal: '中国科学研究组' }] } });
  const output = formatCslBibliography([p], { style: 'gb-t-7714-2015-numeric', locale: 'zh-CN' }).text;
  assert.match(output, /张三/); assert.match(output, /中国科学研究组/); assert.ok(output.indexOf('张三') < output.indexOf('中国科学研究组'));
});
test('unknown/missing fields produce warnings, never invented import date or filename; preprint excludes published fields', () => {
  const missing = formatCslBibliography([paper('empty', { bibliographicTitle: '', titleSource: 'filename', authors: '', year: null, bibliography: undefined })], { style: 'apa' });
  assert.ok(missing.warnings.some(w => w.includes('缺少正式题名'))); assert.ok(missing.warnings.some(w => w.includes('出版年份'))); assert.doesNotMatch(missing.text, /2026|file.pdf|private nickname/);
  const preprint = formatCslBibliography([paper('pre', { bibliography: { ...paper().bibliography!, version: 'preprint' } })], { style: 'apa' });
  assert.ok(preprint.warnings.some(w => w.includes('预印本'))); assert.doesNotMatch(preprint.text, /Journal of Research|Research Press|15[–-]25|12\(3\)/);
});
test('legacy names remain semicolon literals and plain-text markup is not interpreted as HTML', () => {
  const output = formatCslBibliography([paper('legacy', { bibliography: undefined, authors: 'Doe, Jane; 研究机构', bibliographicTitle: 'Methods <script>alert(1)</script> & findings' })], { style: 'ieee' });
  assert.ok(output.warnings.some(w => w.includes('旧文本'))); assert.match(output.text, /Doe, Jane/); assert.match(output.text, /研究机构/);
  assert.match(output.text, /<script>alert\(1\)<\/script> & findings/); assert.doesNotMatch(output.text, /&amp;|&lt;script/);
  const literal = formatCslBibliography([paper('literal', { bibliographicTitle: 'Literal &lt;b&gt; tags & tests' })], { style: 'ieee' });
  assert.match(literal.text, /Literal &lt;b&gt; tags & tests/);
  const upper = formatCslBibliography([paper('upper', { bibliography: { ...paper().bibliography!, authors: [{ literal: 'Research & Development <Group>' }] } })], { style: 'gb-t-7714-2015-numeric' });
  assert.match(upper.text, /RESEARCH & DEVELOPMENT <GROUP>/); assert.doesNotMatch(upper.text, /&AMP;|&LT;/);
});
test('style/locale/unknown options/empty/duplicate/oversized selection rejected', () => {
  for (const options of [{ style: 'custom' }, { style: 'apa', locale: 'xx' }, { style: 'apa', url: 'https://evil.test/style.csl' }, null]) assert.throws(() => validateCitationExportOptions(options));
  assert.throws(() => formatCslBibliography([], { style: 'apa' })); assert.throws(() => formatCslBibliography([paper(), paper()], { style: 'apa' }));
  assert.throws(() => formatCslBibliography(Array.from({ length: 1001 }, (_, n) => paper('p' + n)), { style: 'apa' }));
});
test('1000 item permitted boundary has reproducible local timing (not a performance guarantee)', () => {
  const start = performance.now(); const result = formatCslBibliography(Array.from({ length: 1000 }, (_, n) => paper('p' + n)), { style: 'ieee' });
  assert.equal(result.entryIds.length, 1000); console.log('CSL IEEE 1000 entries elapsed ms:', Math.round(performance.now() - start));
});
