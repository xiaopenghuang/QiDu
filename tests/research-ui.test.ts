import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BibliographicDetails, JournalRanking, JournalRankingResult, Paper, QiduAPI } from '../src/shared/contracts';
import { easyScholarKeyError, publicationSummary, rankingMetricCaption, rankingResultNotice, rankingRows, rankingTag } from '../src/renderer/features/research/publication-model';

const bibliography = (patch: Partial<BibliographicDetails> = {}): BibliographicDetails => ({ type: 'unknown', version: 'unknown', authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', ...patch });
const paper = (patch: Partial<Pick<Paper, 'bibliography' | 'doi' | 'venue'>> = {}): Pick<Paper, 'bibliography' | 'doi' | 'venue'> => ({ doi: '', venue: '', ...patch });

test('preprint evidence blocks ranking despite a journal-looking venue or conflicting published flag', () => {
  for (const details of [bibliography({ type: 'preprint', version: 'published' }), bibliography({ type: 'article-journal', version: 'preprint' })]) {
    const summary = publicationSummary(paper({ bibliography: details, venue: 'A journal' }));
    assert.equal(summary.kind, 'preprint'); assert.equal(summary.canQueryRanking, false); assert.match(summary.explanation, /不套用期刊分区/);
  }
});

test('an arXiv DOI is preprint identity even if bibliographic type says published', () => {
  for (const doi of ['10.48550/arXiv.1706.03762', 'https://doi.org/10.48550/arxiv.1706.03762']) {
    assert.equal(publicationSummary(paper({ doi, venue: 'A journal', bibliography: bibliography({ type: 'article-journal', version: 'published' }) })).kind, 'preprint');
  }
});

test('only an explicitly published journal with a venue enables ranking query', () => {
  const summary = publicationSummary(paper({ venue: 'A journal', bibliography: bibliography({ type: 'article-journal', version: 'published' }) }));
  assert.equal(summary.canQueryRanking, true); assert.equal(summary.label, '已发期刊'); assert.match(summary.explanation, /不是这篇论文的质量评分/);
  for (const details of [undefined, bibliography(), bibliography({ type: 'article-journal' }), bibliography({ version: 'published' })]) {
    assert.equal(publicationSummary(paper({ venue: 'A journal', bibliography: details })).canQueryRanking, false);
  }
  assert.equal(publicationSummary(paper({ venue: '  ', bibliography: bibliography({ type: 'article-journal', version: 'published' }) })).canQueryRanking, false);
});

test('conferences, books and chapters never inherit journal rankings', () => {
  for (const type of ['paper-conference', 'book', 'chapter'] as const) {
    const summary = publicationSummary(paper({ venue: 'Publication venue', bibliography: bibliography({ type, version: 'published' }) }));
    assert.equal(summary.canQueryRanking, false); assert.notEqual(summary.kind, 'journal');
  }
});

const ranking: JournalRanking = { venue: 'Fixture journal', source: 'easyscholar', sourceUrl: 'https://www.easyscholar.cc/', retrievedAt: '2026-11-01T00:00:00.000Z', identity: 'name-query-unverified', warnings: [], metrics: [
  { key: 'jcr', label: 'JCR', value: 'Q2', edition: '2024' },
  { key: 'cas', label: '中科院', value: '3区', edition: '2025' },
  { key: 'jcr', label: 'JCR', value: 'Q1', edition: null },
] };

test('ranking rows preserve every system, edition and provenance without collapsing to the best value', () => {
  const before = structuredClone(ranking);
  const rows = rankingRows(ranking);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => [row.label, row.value, row.edition]), [['JCR', 'Q2', '2024'], ['中科院', '3区', '2025'], ['JCR', 'Q1', null]]);
  assert.ok(rows.every(row => row.source === 'easyScholar'));
  assert.deepEqual(rows.map(row => row.caption), ['年版：2024', '年版：2025', '年版未提供']);
  assert.deepEqual(ranking, before);
});

test('Chinese core membership is readable without mutating provider evidence or other values', () => {
  const input: JournalRanking = { ...ranking, metrics: [
    { key: 'pku', label: '北大中文核心', value: '1', edition: null },
    { key: 'xju', label: '新疆大学期刊分区', value: '四区', edition: null },
    { key: 'cju', label: '长江大学期刊分级', value: 'T3石油、天然气工业类', edition: null },
    { key: 'futureCatalog', label: '其他评价（futureCatalog）', value: '1', edition: null },
  ] };
  const before = structuredClone(input);
  const rows = rankingRows(input);
  assert.deepEqual(rows.map(row => row.value), ['已收录', '四区', 'T3石油、天然气工业类', '1']);
  assert.deepEqual(input, before);
  const markup = renderToStaticMarkup(createElement(components.RankingDetails, { ranking: input }));
  for (const value of ['北大中文核心', '已收录', '新疆大学期刊分区', '四区', '长江大学期刊分级', 'T3石油、天然气工业类']) assert.ok(markup.includes(value));
  assert.doesNotMatch(markup, /JCR|SCI 分区/);
});
test('missing edition never substitutes the paper or retrieval year', () => {
  assert.equal(rankingMetricCaption({ key: 'x', label: 'JCR', value: 'Q1', edition: null }), '年版未提供');
  assert.equal(rankingMetricCaption({ key: 'x', label: 'JCR', value: 'Q1', edition: '  ' }), '年版未提供');
});

test('stale results remain explicitly stale after an online query failure', () => {
  assert.equal(rankingResultNotice({ state: 'error', ranking, message: 'offline' }), '更新失败，显示上次结果。');
  for (const state of ['cached', 'updated', 'not-queried', 'not-applicable'] satisfies JournalRankingResult['state'][]) {
    assert.equal(rankingResultNotice({ state, ranking: null, message: 'verbose provider message' }), '');
  }
  assert.equal(rankingResultNotice({ state: 'empty', ranking: null, message: 'verbose' }), '暂无分区或级别信息。');
  assert.match(rankingResultNotice({ state: 'not-configured', ranking: null, message: '' }), /设置.*密钥/);
});
test('compact tags name their own ranking system and preserve ambiguous values', () => {
  const metric = (key: string, value: string) => ({ key, value, label: key, edition: null });
  assert.equal(rankingTag(metric('pku', '1')).text, '北大中文核心');
  assert.equal(rankingTag(metric('cju', 'T3石油、天然气工业类')).text, '长江大学 T3');
  assert.equal(rankingTag(metric('cju', 'T30')).text, '长江大学 T30');
  assert.equal(rankingTag(metric('xju', '四区')).text, '新疆大学 四区');
  assert.equal(rankingTag(metric('sci', 'Q4')).text, 'SCI Q4');
});

test('key validation accepts only bounded printable ASCII without trimming or echoing secrets', () => {
  assert.equal(easyScholarKeyError('fake-test-key_NOT-A-REAL-KEY'), '');
  assert.equal(easyScholarKeyError('x'.repeat(256)), '');
  for (const key of ['', 'has space', 'has\ttab', 'ends\n', 'x'.repeat(257), '非ASCII', 'prefix' + String.fromCharCode(127)]) {
    const error = easyScholarKeyError(key); assert.ok(error); if (key) assert.equal(error.includes(key), false);
  }
});

// Bundle only local components in memory. No browser, Electron, network, real library or keys.
const compiled = buildSync({
  stdin: { contents: "export * from './src/renderer/features/research/PublicationInfo'; export * from './src/renderer/features/research/AcademicSearch'; export * from './src/renderer/features/research/ResearchSettings';", resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'tsx' },
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', loader: { '.css': 'empty' },
}).outputFiles[0].text;
const module = { exports: {} as Record<string, unknown> };
runInNewContext(compiled, { module, exports: module.exports, require: createRequire(import.meta.url) });
const components = module.exports as typeof import('../src/renderer/features/research/PublicationInfo') & typeof import('../src/renderer/features/research/AcademicSearch') & typeof import('../src/renderer/features/research/ResearchSettings');
const noAPI = new Proxy({} as QiduAPI, { get(_target, key) { throw new Error('Unexpected API access during static render: ' + String(key)); } });
const fullPaper = (patch: Partial<Paper> = {}): Paper => ({ id: 'fixture', title: 'Fixture title', bibliographicTitle: 'Fixture title', authors: '', year: 2026, venue: '', doi: '', sha256: 'a'.repeat(64), filename: 'fixture.pdf', pageCount: 1, lastPage: 1, status: 'unread', starred: false, tags: [], collectionId: null, addedAt: '', updatedAt: '', ...patch });

test('preprint UI is explicit and contains no journal lookup controls', () => {
  const markup = renderToStaticMarkup(createElement(components.PublicationInfo, { api: noAPI, paper: fullPaper({ venue: 'Journal-looking text', bibliography: bibliography({ type: 'preprint', version: 'published' }) }) }));
  assert.match(markup, /data-kind="preprint"/);
  assert.doesNotMatch(markup, /查询级别|LetPub|不套用期刊分区/);
});

test('ranking markup prioritizes tags and hides detailed values behind disclosure without disclaimers', () => {
  const markup = renderToStaticMarkup(createElement(components.RankingDetails, { ranking }));
  assert.match(markup, /easyScholar/); assert.match(markup, /journal-ranking-tags/);
  assert.match(markup, /<details class="ranking-metadata"><summary>详细指标/);
  assert.match(markup, /2024/); assert.match(markup, /2025/);
  assert.doesNotMatch(markup, /未独立核验|年版未提供|不是分区年版|质量评分|来源提示/);
  assert.equal((markup.match(/<dt>/g) ?? []).length, 3);
});

test('academic search offers five labelled providers and disabled empty submit without API access', () => {
  const markup = renderToStaticMarkup(createElement(components.AcademicSearch, { api: noAPI }));
  assert.equal((markup.match(/<option /g) ?? []).length, 5);
  assert.match(markup, /aria-label="学术检索词"/); assert.match(markup, /maxLength="500"/);
  assert.match(markup, /type="submit" disabled=""/); assert.match(markup, /系统浏览器/); assert.match(markup, /不会上传 PDF 或笔记/);
});

test('settings render a blank bounded password field, never requesting or exposing the stored secret', () => {
  const markup = renderToStaticMarkup(createElement(components.ResearchSettings, { api: noAPI, disabled: false, onBusyChange() {} }));
  assert.match(markup, /type="password"/); assert.match(markup, /maxLength="256"/); assert.match(markup, /autoComplete="off"/); assert.match(markup, /value=""/);
  assert.match(markup, /不回显已保存的密钥/); assert.match(markup, /不随文献备份导出/);
});


