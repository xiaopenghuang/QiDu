import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomaticMetadataQueue, type AutomaticMetadataPorts } from '../src/main/metadata/automatic-metadata';
import type { BibliographicMetadata, MetadataLookup, Paper } from '../src/shared/contracts';
const local: BibliographicMetadata = { title: 'Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention', authors: 'Angelos Katharopoulos', year: 2020, venue: '', doi: '', titleSource: 'pdf' };
const match: BibliographicMetadata = { ...local, titleSource: 'pmlr', venue: 'ICML', bibliography: { type: 'paper-conference', authors: [{ given: 'Angelos', family: 'Katharopoulos' }], version: 'published', volume: '119', issue: '', pages: '5156-5165', publisher: 'PMLR', url: 'https://proceedings.mlr.press/v119/katharopoulos20a.html', source: 'pmlr', sourceUrl: 'https://proceedings.mlr.press/v119/katharopoulos20a.html' } };
const result: MetadataLookup = { candidates: [match], query: local.title, source: 'openalex' };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function setup(overrides: Partial<AutomaticMetadataPorts> = {}) {
  let paper: Paper | undefined = { id: 'p1', title: '我的线性注意力', bibliographicTitle: '', titleSource: 'filename', authors: '', year: null, venue: '', doi: '', tags: [], collectionId: null, starred: false, status: 'unread', filename: '2020ICML.pdf', sha256: 'a'.repeat(64), addedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', pageCount: 0, lastPage: 1 };
  const applied: BibliographicMetadata[] = []; const queries: { doi?: string; title?: string }[] = [];
  const done = deferred<void>();
  const queue = new AutomaticMetadataQueue({
    paper: () => paper && structuredClone(paper),
    extract: async () => ({ metadata: local, pageCount: 10, warnings: [] }),
    lookup: async query => { queries.push(query); return result; },
    apply: (_id, metadata, pages) => { assert.ok(paper); applied.push(metadata); const { title, ...fields } = metadata; paper = { ...paper, ...fields, bibliographicTitle: title, pageCount: pages }; },
    status: (_id, status) => { assert.ok(paper); paper.metadataStatus = status; if (!['queued', 'processing'].includes(status.state)) done.resolve(); },
    ...overrides,
  });
  return { queue, done: done.promise, applied, queries, get paper() { return paper; }, set paper(value: Paper | undefined) { paper = value; } };
}
test('import queue returns immediately; persists local then exact publication, keeping personal name', async () => {
  const started = deferred<void>(); const network = deferred<MetadataLookup>();
  const f = setup({ lookup: () => { started.resolve(); return network.promise; } });
  f.queue.enqueue('p1'); assert.equal(f.paper?.metadataStatus?.state, 'queued'); assert.equal(f.applied.length, 0);
  await started.promise; assert.equal(f.paper?.bibliographicTitle, local.title); assert.equal(f.paper?.metadataStatus?.state, 'processing');
  f.paper!.title = '自用名称'; f.paper!.lastPage = 4; f.paper!.tags = ['阅读中'];
  network.resolve(result); await f.done;
  assert.equal(f.paper?.title, '自用名称'); assert.equal(f.paper?.lastPage, 4); assert.deepEqual(f.paper?.tags, ['阅读中']);
  assert.equal(f.paper?.bibliography?.volume, '119'); assert.equal(f.paper?.metadataStatus?.state, 'ready'); assert.equal(f.applied.length, 2); f.queue.stop();
});
test('duplicate refresh is single flight; query comes from PDF, never nickname', async () => {
  const f = setup(); f.queue.enqueue('p1'); f.queue.enqueue('p1'); await f.done;
  assert.deepEqual(f.queries, [{ title: local.title, doi: '' }]); f.queue.stop();
});
test('offline extraction persists and 429 becomes non-blocking status', async () => {
  const f = setup({ lookup: async () => { throw new Error('OpenAlex请求受限（HTTP 429）'); } });
  f.queue.enqueue('p1'); await f.done; assert.equal(f.paper?.bibliographicTitle, local.title); assert.match(f.paper?.metadataStatus?.message ?? '', /429/); assert.equal(f.paper?.metadataStatus?.state, 'error'); f.queue.stop();
});

test('corroborated thesis identity stays partial when online enrichment fails, without inventing journal fields', async () => {
  const f = setup({ extract: async () => ({ metadata: { ...local, title: '基于物理模型的储层压力预测研究', authors: '王小明', year: 2026 }, pageCount: 85, warnings: [], documentKind: 'thesis' }), lookup: async () => { throw new Error('Offline'); } });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.paper?.metadataStatus?.state, 'partial'); assert.equal(f.paper?.bibliographicTitle, '基于物理模型的储层压力预测研究');
  assert.equal(f.paper?.authors, '王小明'); assert.equal(f.paper?.venue, ''); assert.equal(f.paper?.doi, ''); f.queue.stop();
});
test('ambiguous publication is not silently applied', async () => {
  const f = setup({ lookup: async () => ({ ...result, candidates: [match, match] }) });
  f.queue.enqueue('p1'); await f.done; assert.equal(f.applied.length, 1); assert.equal(f.paper?.metadataStatus?.state, 'partial'); f.queue.stop();
});
test('blank PDF never queries the personal name', async () => {
  const f = setup({ extract: async () => ({ metadata: { ...local, title: '', authors: '', year: null }, pageCount: 1, warnings: [] }) });
  f.queue.enqueue('p1'); await f.done; assert.equal(f.queries.length, 0); assert.equal(f.paper?.bibliographicTitle, ''); assert.equal(f.paper?.pageCount, 1); f.queue.stop();
});
test('manual citation edit during network prevents late overwrite', async () => {
  const started = deferred<void>(); const network = deferred<MetadataLookup>();
  const f = setup({ lookup: () => { started.resolve(); return network.promise; } });
  f.queue.enqueue('p1'); await started.promise; f.paper!.bibliographicTitle = 'Manually corrected title'; f.paper!.titleSource = 'manual';
  network.resolve(result); await f.done; assert.equal(f.paper?.bibliographicTitle, 'Manually corrected title'); assert.equal(f.applied.length, 1); f.queue.stop();
});
test('manual formal record is preserved without lookup or extraction', async () => {
  const f = setup({ extract: async () => { throw new Error('must not extract'); } }); f.paper!.bibliographicTitle = 'Verified manually'; f.paper!.titleSource = 'manual';
  f.queue.enqueue('p1'); await f.done; assert.equal(f.applied.length, 0); assert.equal(f.paper?.metadataStatus?.state, 'ready'); f.queue.stop();
});
test('explicit saved-citation update skips PDF extraction and fills an exact title despite abbreviated authors', async () => {
  const f = setup({ extract: async () => { throw new Error('must not re-extract wrong PDF title'); } });
  Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'manual', authors: 'Katharopoulos A, et al.', year: 2019 });
  f.queue.enqueue('p1', true, true); await f.done;
  assert.equal(f.queries[0].title, local.title); assert.equal(f.paper?.bibliography?.source, 'pmlr'); assert.equal(f.paper?.year, 2020);
  assert.equal(f.paper?.title, '我的线性注意力'); assert.equal(f.paper?.metadataStatus?.state, 'ready'); f.queue.stop();
});
test('failed saved-citation update keeps the corrected title and parsed fields', async () => {
  const f = setup({ extract: async () => { throw new Error('must not extract'); }, lookup: async () => { throw new Error('offline'); } });
  Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'manual', authors: 'A, et al.' });
  f.queue.enqueue('p1', true, true); await f.done;
  assert.equal(f.paper?.bibliographicTitle, local.title); assert.equal(f.paper?.authors, 'A, et al.'); assert.equal(f.applied.length, 0); f.queue.stop();
});
test('saved-citation update never adopts a different title or multiple exact candidates', async () => {
  for (const candidates of [[{ ...match, title: 'A different title' }], [match, match]]) {
    const f = setup({ lookup: async () => ({ ...result, candidates }) });
    Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'manual' });
    f.queue.enqueue('p1', true, true); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.paper?.bibliographicTitle, local.title); f.queue.stop();
  }
});
test('a saved citation queued while PDF identification is running is processed next', async () => {
  const extracting = deferred<void>(); const extracted = deferred<{ metadata: BibliographicMetadata; pageCount: number; warnings: string[] }>();
  const f = setup({ extract: async () => { extracting.resolve(); return extracted.promise; } });
  f.queue.enqueue('p1'); await extracting.promise;
  Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'manual', authors: 'A, et al.' });
  f.queue.enqueue('p1', true, true);
  extracted.resolve({ metadata: { ...local, title: 'Wrong PDF title' }, pageCount: 10, warnings: [] });
  // The cancelled old job may settle first; wait for the requested replacement.
  for (let attempt = 0; attempt < 50 && f.paper?.titleSource !== 'pmlr'; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.paper?.titleSource, 'pmlr'); assert.equal(f.queries.length, 1); f.queue.stop();
});
test('citation edits after enqueue cancel the earlier authorization before lookup starts', async () => {
  const f = setup({ extract: async () => { throw new Error('must not extract'); } });
  Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'manual' });
  f.queue.enqueue('p1', true, true); f.paper!.authors = 'New manual author'; await f.done;
  assert.equal(f.queries.length, 0); assert.equal(f.applied.length, 0); assert.equal(f.paper?.authors, 'New manual author'); f.queue.stop();
});
test('manual blank title and corrected authors are preserved without extraction or lookup', async () => {
  const f = setup({ extract: async () => { throw new Error('must not extract'); } });
  f.paper!.bibliographicTitle = ''; f.paper!.authors = 'Verified by me'; f.paper!.titleSource = 'manual';
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 0); assert.equal(f.queries.length, 0); assert.equal(f.paper?.authors, 'Verified by me');
  assert.equal(f.paper?.metadataStatus?.state, 'ready'); f.queue.stop();
});
test('legacy trusted formal title is queried without replacing it with re-extracted metadata', async () => {
  const f = setup(); delete f.paper!.bibliographicTitle;
  f.paper!.title = 'Verified publication title'; f.paper!.titleSource = 'crossref';
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 0); assert.equal(f.queries[0]?.title, 'Verified publication title'); f.queue.stop();
});
test('reset or stop during network never writes into restored or closed storage', async () => {
  for (const action of ['reset', 'stop', 'trash'] as const) {
    const started = deferred<void>(); const network = deferred<MetadataLookup>(); const resolved = deferred<void>();
    const f = setup({ lookup: async () => { started.resolve(); const value = await network.promise; resolved.resolve(); return value; } });
    f.queue.enqueue('p1'); await started.promise;
    if (action === 'trash') f.paper = undefined; else f.queue[action]();
    network.resolve(result); await resolved.promise; await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.applied.length, 1); f.queue.stop();
  }
});
const preprint: BibliographicMetadata = { ...local, titleSource: 'openalex', doi: '10.48550/arxiv.2006.16236', bibliography: { type: 'preprint', authors: [{ given: 'Angelos', family: 'Katharopoulos' }], version: 'preprint', volume: '', issue: '', pages: '', publisher: '', url: 'https://arxiv.org/abs/2006.16236' } };
const preprintResult: MetadataLookup = { source: 'openalex', query: local.title, candidates: [preprint], notices: ['出版源暂不可用，保留可靠预印本信息'] };
test('reliable preprint notices do not discard authors/year; version remains explicit and partial', async () => {
  const f = setup({ lookup: async () => preprintResult });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 2); assert.equal(f.paper?.title, '我的线性注意力');
  assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020);
  assert.equal(f.paper?.doi, preprint.doi); assert.equal(f.paper?.bibliography?.version, 'preprint');
  assert.equal(f.paper?.bibliography?.pages, ''); assert.equal(f.paper?.metadataStatus?.state, 'partial');
  assert.match(f.paper?.metadataStatus?.message ?? '', /已自动获取预印本信息/);
  assert.match(f.paper?.metadataStatus?.message ?? '', /出版源暂不可用/); f.queue.stop();
});
test('preprint retries with no match, identity conflict, or network error keep stored bibliography', async () => {
  const attempts = [async () => ({ ...preprintResult, candidates: [] }), async () => ({ ...preprintResult, warnings: ['作者身份冲突'] }), async () => { throw new Error('HTTP 429'); }];
  for (const lookup of attempts) {
    const f = setup({ lookup }); const { title, ...fields } = preprint;
    Object.assign(f.paper!, fields, { bibliographicTitle: title, lastPage: 4 });
    f.queue.enqueue('p1'); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.paper?.title, '我的线性注意力'); assert.equal(f.paper?.lastPage, 4);
    assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020);
    assert.equal(f.paper?.doi, preprint.doi); assert.deepEqual(f.paper?.bibliography, preprint.bibliography);
    assert.match(f.paper?.metadataStatus?.message ?? '', /已保留/); f.queue.stop();
  }
});
test('sparse same-preprint retry cannot erase stored authors or year', async () => {
  const sparse = { ...preprint, authors: '', year: null, bibliography: { ...preprint.bibliography!, authors: [] } };
  const f = setup({ lookup: async () => ({ ...preprintResult, candidates: [sparse] }) });
  const { title, ...fields } = preprint; Object.assign(f.paper!, fields, { bibliographicTitle: title });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020);
  assert.deepEqual(f.paper?.bibliography?.authors, preprint.bibliography?.authors); f.queue.stop();
});
test('published record never downgrades to a preprint on refresh', async () => {
  const f = setup({ lookup: async () => preprintResult });
  const { title, ...fields } = match; Object.assign(f.paper!, fields, { bibliographicTitle: title });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 0); assert.equal(f.paper?.bibliography?.version, 'published');
  assert.equal(f.paper?.bibliography?.pages, '5156-5165'); assert.equal(f.paper?.doi, ''); f.queue.stop();
});
test('known preprint upgrades atomically only after verified publication identity', async () => {
  const f = setup(); const { title, ...fields } = preprint; Object.assign(f.paper!, fields, { bibliographicTitle: title });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.paper?.bibliography?.version, 'published'); assert.equal(f.paper?.bibliography?.pages, '5156-5165');
  assert.equal(f.paper?.doi, ''); assert.equal(f.paper?.title, '我的线性注意力'); f.queue.stop();
});
test('manual edit still wins over a late usable preprint', async () => {
  const started = deferred<void>(); const network = deferred<MetadataLookup>();
  const f = setup({ lookup: () => { started.resolve(); return network.promise; } });
  f.queue.enqueue('p1'); await started.promise; f.paper!.authors = 'My verified author'; f.paper!.titleSource = 'manual';
  network.resolve(preprintResult); await f.done;
  assert.equal(f.paper?.authors, 'My verified author'); assert.equal(f.paper?.doi, ''); assert.equal(f.applied.length, 1); f.queue.stop();
});
test('empty re-extraction cannot erase saved authors and year without a formal title', async () => {
  const f = setup({ extract: async () => ({ metadata: { ...local, title: '', authors: '', year: null }, pageCount: 1, warnings: [] }) });
  Object.assign(f.paper!, { titleSource: 'pdf', authors: local.authors, year: 2020 });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 0); assert.equal(f.queries.length, 0);
  assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020); assert.equal(f.paper?.bibliographicTitle, '');
  assert.match(f.paper?.metadataStatus?.message ?? '', /已保留现有/); f.queue.stop();
});
test('a later PDF parse can recover the title without blanking saved fields', async () => {
  const f = setup({ extract: async () => ({ metadata: { ...local, authors: '', year: null }, pageCount: 10, warnings: [] }) });
  Object.assign(f.paper!, { titleSource: 'pdf', authors: local.authors, year: 2020 });
  f.queue.enqueue('p1', false); await f.done;
  assert.equal(f.paper?.bibliographicTitle, local.title); assert.equal(f.paper?.authors, local.authors);
  assert.equal(f.paper?.year, 2020); assert.equal(f.applied.length, 1); f.queue.stop();
});
test('recovered PDF title never joins saved fields with conflicting DOI, year, or authors', async () => {
  for (const conflict of [{ doi: '10.1234/other' }, { year: 2021 }, { authors: 'Another Author' }]) {
    const f = setup({ extract: async () => ({ metadata: { ...local, doi: '10.1234/current', ...conflict }, pageCount: 10, warnings: [] }) });
    Object.assign(f.paper!, { titleSource: 'pdf', authors: local.authors, year: 2020, doi: '10.1234/current' });
    f.queue.enqueue('p1', false); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.paper?.bibliographicTitle, '');
    assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020); assert.equal(f.paper?.doi, '10.1234/current'); f.queue.stop();
  }
});
const unknownPdfDetails = { type: 'unknown' as const, version: 'unknown' as const, authors: [], volume: '', issue: '', pages: '', publisher: '', url: '', source: 'pdf' as const };
test('old title-only PDF recovers arxiv identity before querying and resolves a same-title collision', async () => {
  const extracted = { ...local, authors: '', year: null, doi: preprint.doi, bibliography: unknownPdfDetails };
  const chapter = { ...preprint, doi: '10.1201/other-chapter', authors: 'Other Person', year: 2025 };
  const queries: { doi?: string; title?: string }[] = [];
  const f = setup({ extract: async () => ({ metadata: extracted, pageCount: 15, warnings: [] }),
    lookup: async query => { queries.push(query); assert.equal(f.paper?.doi, preprint.doi); return { ...preprintResult, candidates: [chapter, preprint] }; } });
  Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'pdf', bibliography: structuredClone(unknownPdfDetails), lastPage: 3, tags: ['kept'] });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 2); assert.deepEqual(queries, [{ title: local.title, doi: preprint.doi }]);
  assert.equal(f.paper?.authors, preprint.authors); assert.equal(f.paper?.year, 2020); assert.equal(f.paper?.bibliography?.version, 'preprint');
  assert.equal(f.paper?.title, '我的线性注意力'); assert.equal(f.paper?.lastPage, 3); assert.deepEqual(f.paper?.tags, ['kept']); f.queue.stop();
});
test('offline or failed lookup still persists newly recovered PDF DOI without clearing saved fields', async () => {
  for (const online of [false, true]) {
    const f = setup({ extract: async () => ({ metadata: { ...local, authors: '', year: null, doi: preprint.doi }, pageCount: 15, warnings: [] }),
      lookup: async () => { throw new Error('HTTP 429'); } });
    Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'pdf', authors: local.authors, year: 2020, bibliography: structuredClone(unknownPdfDetails) });
    f.queue.enqueue('p1', online); await f.done;
    assert.equal(f.applied.length, 1); assert.equal(f.paper?.doi, preprint.doi); assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020);
    assert.deepEqual(f.paper?.bibliography, unknownPdfDetails); assert.equal(f.paper?.metadataStatus?.state, online ? 'error' : 'partial'); f.queue.stop();
  }
});
test('re-extracted identity cannot join a conflicting title, DOI, year, author or venue', async () => {
  for (const conflict of [{ title: 'A Different Formal Title' }, { doi: '10.1234/other' }, { year: 2021 }, { authors: 'Other Person' }, { venue: 'Other Venue' }]) {
    const f = setup({ extract: async () => ({ metadata: { ...local, doi: preprint.doi, venue: 'Known Venue', ...conflict }, pageCount: 10, warnings: [] }) });
    Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'pdf', authors: local.authors, year: 2020, doi: preprint.doi, venue: 'Known Venue', bibliography: structuredClone(unknownPdfDetails) });
    f.queue.enqueue('p1', false); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.paper?.doi, preprint.doi); assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.venue, 'Known Venue'); f.queue.stop();
  }
});
test('PDF retry fills only missing author/year/title and ignores an empty or changed extraction', async () => {
  const f = setup(); Object.assign(f.paper!, { titleSource: 'pdf', bibliography: structuredClone(unknownPdfDetails) });
  f.queue.enqueue('p1', false); await f.done;
  assert.equal(f.paper?.bibliographicTitle, local.title); assert.equal(f.paper?.authors, local.authors); assert.equal(f.paper?.year, 2020); f.queue.stop();
});
test('versioned or remote-provenance bibliography cannot acquire local arxiv identity on retry', async () => {
  for (const patch of [{ titleSource: 'crossref' as const }, { bibliography: { ...unknownPdfDetails, type: 'paper-conference' as const, version: 'published' as const } },
    { bibliography: { ...unknownPdfDetails, type: 'preprint' as const, version: 'preprint' as const } }, { bibliography: { ...unknownPdfDetails, source: 'openalex' as const } },
    { bibliography: { ...unknownPdfDetails, pages: '1-10' } }, { venue: 'Known Journal' }]) {
    const f = setup({ extract: async () => ({ metadata: { ...local, doi: preprint.doi }, pageCount: 10, warnings: [] }) });
    Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'pdf', bibliography: structuredClone(unknownPdfDetails), ...patch });
    f.queue.enqueue('p1', false); await f.done; assert.equal(f.applied.length, 0); assert.equal(f.paper?.doi, ''); f.queue.stop();
  }
});
test('manual edit during extraction prevents recovered DOI from being persisted', async () => {
  const started = deferred<void>(); const extraction = deferred<{ metadata: BibliographicMetadata; pageCount: number; warnings: string[] }>();
  const f = setup({ extract: () => { started.resolve(); return extraction.promise; } });
  Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'pdf', bibliography: structuredClone(unknownPdfDetails) });
  f.queue.enqueue('p1'); await started.promise; f.paper!.authors = 'Manually checked'; f.paper!.titleSource = 'manual';
  extraction.resolve({ metadata: { ...local, doi: preprint.doi }, pageCount: 10, warnings: [] }); await f.done;
  assert.equal(f.applied.length, 0); assert.equal(f.queries.length, 0); assert.equal(f.paper?.doi, ''); assert.equal(f.paper?.authors, 'Manually checked'); f.queue.stop();
});
test('conflicting PDF identities block local recovery and title-only fallback lookup', async () => {
  for (const known of [false, true]) {
    const f = setup({ extract: async () => ({ metadata: { ...local, doi: preprint.doi }, pageCount: 15,
      identityConflict: true, warnings: ['首页存在多个arXiv身份，未采用arXiv编号'] }) });
    if (known) Object.assign(f.paper!, { bibliographicTitle: local.title, titleSource: 'pdf', doi: '10.1234/kept', authors: 'Saved Author', year: 2020 });
    f.queue.enqueue('p1'); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.queries.length, 0); assert.equal(f.paper?.doi, known ? '10.1234/kept' : '');
    assert.equal(f.paper?.authors, known ? 'Saved Author' : ''); assert.equal(f.paper?.metadataStatus?.state, 'partial');
    assert.match(f.paper?.metadataStatus?.message ?? '', /冲突/); f.queue.stop();
  }
});
test('ordinary PDF parse warnings do not suppress a reliable local identity', async () => {
  const f = setup({ extract: async () => ({ metadata: local, pageCount: 10, warnings: ['PDF内嵌元数据无法读取'] }) });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.queries.length, 1); assert.equal(f.paper?.bibliographicTitle, local.title); f.queue.stop();
});
test('explicit offline import performs only local extraction', async () => {
  const f = setup(); f.queue.enqueue('p1', false); await f.done;
  assert.equal(f.queries.length, 0); assert.equal(f.paper?.bibliographicTitle, local.title); f.queue.stop();
});

const chineseJournal: BibliographicMetadata = { title: '机理和智能融合下压裂泵压预测及应用', authors: '李格轩; 陈志明; 胡连博; 廖新维; 张来斌', year: 2024, venue: '石油科学通报', doi: '10.3969/j.issn.2096-1693.2024.04.044', titleSource: 'pdf', bibliography: { type: 'article-journal', version: 'published', authors: ['李格轩', '陈志明', '胡连博', '廖新维', '张来斌'].map(literal => ({ literal })), volume: '9', issue: '4', pages: '586-603', publisher: '', url: '', source: 'pdf' } };
function oldChinesePaper(f: ReturnType<typeof setup>) {
  Object.assign(f.paper!, { bibliographicTitle: chineseJournal.title, titleSource: 'pdf', authors: 'CNKI', year: 2016, bibliography: structuredClone(unknownPdfDetails), lastPage: 7, tags: ['保留标签'] });
}
test('retry repairs legacy platform author and copyright year from exact PDF evidence even when network fails', async () => {
  for (const online of [false, true]) {
    const f = setup({ extract: async () => ({ metadata: chineseJournal, pageCount: 18, warnings: [], supersededPdfFields: { authors: 'CNKI', year: 2016 } }), lookup: async () => { throw new Error('HTTP 503'); } });
    oldChinesePaper(f); f.queue.enqueue('p1', online); await f.done;
    assert.equal(f.applied.length, 1); assert.equal(f.paper?.authors, chineseJournal.authors); assert.equal(f.paper?.year, 2024);
    assert.equal(f.paper?.venue, chineseJournal.venue); assert.equal(f.paper?.doi, chineseJournal.doi); assert.deepEqual(f.paper?.bibliography, chineseJournal.bibliography);
    assert.equal(f.paper?.title, '我的线性注意力'); assert.equal(f.paper?.lastPage, 7); assert.deepEqual(f.paper?.tags, ['保留标签']); f.queue.stop();
  }
});
test('repair evidence never overwrites different old values, manual records, or versioned bibliography', async () => {
  for (const patch of [{ authors: '人工确认作者' }, { year: 2021 }, { doi: '10.1234/other' }, { bibliographicTitle: '另一篇论文的题名' }, { titleSource: 'manual' as const }, { bibliography: { ...unknownPdfDetails, version: 'published' as const } }, { bibliography: { ...unknownPdfDetails, authors: [{ literal: '人工确认作者' }] } }]) {
    const f = setup({ extract: async () => ({ metadata: chineseJournal, pageCount: 18, warnings: [], supersededPdfFields: { authors: 'CNKI', year: 2016 } }) });
    oldChinesePaper(f); Object.assign(f.paper!, patch); const before = structuredClone(f.paper); f.queue.enqueue('p1', false); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.paper?.authors, before?.authors); assert.equal(f.paper?.year, before?.year); assert.equal(f.paper?.doi, before?.doi); f.queue.stop();
  }
});
test('platform-looking author alone cannot authorize correction without matching extraction evidence', async () => {
  const f = setup({ extract: async () => ({ metadata: chineseJournal, pageCount: 18, warnings: [] }) });
  oldChinesePaper(f); f.queue.enqueue('p1', false); await f.done; assert.equal(f.applied.length, 0); f.queue.stop();
});
test('spaced Chinese legacy title and structured authors allow journal recovery before a failed lookup', async () => {
  const title = '数据-机理权重动态调节驱动的压裂砂堵风险预警模型';
  const legacyTitle = '数据- 机理权重动态调节驱动的 压裂砂堵风险预警模型';
  const authors = ['李雨峰', '盛茂', '庄晓莹', '谷丽宏', '田守嶒'];
  const metadata: BibliographicMetadata = { title, authors: authors.join('，'), year: 2026, venue: '钻采工艺', doi: '10.3969/j.issn.1006-768x.2026.01.25', titleSource: 'pdf', bibliography: { ...unknownPdfDetails, type: 'article-journal', version: 'published', authors: authors.map(literal => ({ literal })), volume: '49', issue: '1', pages: '229-238' } };
  const f = setup({ extract: async () => ({ metadata, pageCount: 10, warnings: [] }), lookup: async query => { assert.equal(query.doi, metadata.doi); throw new Error('HTTP 503'); } });
  Object.assign(f.paper!, { bibliographicTitle: legacyTitle, titleSource: 'pdf', authors: metadata.authors, bibliography: { ...unknownPdfDetails, authors: authors.map(literal => ({ literal })) }, lastPage: 2, tags: ['保留'] });
  f.queue.enqueue('p1'); await f.done;
  assert.equal(f.applied.length, 1); assert.equal(f.paper?.bibliographicTitle, legacyTitle);
  assert.equal(f.paper?.year, 2026); assert.equal(f.paper?.venue, metadata.venue); assert.equal(f.paper?.doi, metadata.doi); assert.deepEqual(f.paper?.bibliography, metadata.bibliography);
  assert.equal(f.paper?.title, '我的线性注意力'); assert.equal(f.paper?.lastPage, 2); assert.deepEqual(f.paper?.tags, ['保留']); assert.match(f.paper?.metadataStatus?.message ?? '', /503/); f.queue.stop();
});

test('same-identity incomplete local bibliography gains verified journal fields on offline retry', async () => {
  const f = setup({ extract: async () => ({ metadata: chineseJournal, pageCount: 18, warnings: [] }) });
  oldChinesePaper(f); Object.assign(f.paper!, { authors: chineseJournal.authors, year: 2024 }); f.queue.enqueue('p1', false); await f.done;
  assert.equal(f.paper?.venue, chineseJournal.venue); assert.deepEqual(f.paper?.bibliography, chineseJournal.bibliography); f.queue.stop();
});

test('retry repairs an exact old masthead-only PDF record and retains personal organization offline', async () => {
  const f = setup({ extract: async () => ({ metadata: chineseJournal, pageCount: 18, warnings: [], supersededPdfFields: { title: 'Publisher Journal Masthead' } }) });
  Object.assign(f.paper!, { bibliographicTitle: 'Publisher Journal Masthead', titleSource: 'pdf', bibliography: structuredClone(unknownPdfDetails), lastPage: 3, tags: ['my-tag'] });
  f.queue.enqueue('p1', false); await f.done;
  assert.equal(f.paper?.bibliographicTitle, chineseJournal.title); assert.equal(f.paper?.doi, chineseJournal.doi);
  assert.equal(f.paper?.title, '我的线性注意力'); assert.equal(f.paper?.lastPage, 3); assert.deepEqual(f.paper?.tags, ['my-tag']);
  assert.equal(f.applied.length, 1); f.queue.stop();
});
test('masthead repair cannot replace manual, sourced, or independently populated bibliography', async () => {
  for (const patch of [{ titleSource: 'manual' as const }, { authors: 'Alice' }, { year: 2024 }, { doi: '10.1234/other' }, { venue: 'Other journal' }, { bibliographicTitle: 'A different title' }, { bibliography: { ...unknownPdfDetails, version: 'published' as const } }]) {
    const f = setup({ extract: async () => ({ metadata: chineseJournal, pageCount: 18, warnings: [], supersededPdfFields: { title: 'Publisher Journal Masthead' } }) });
    Object.assign(f.paper!, { bibliographicTitle: 'Publisher Journal Masthead', titleSource: 'pdf', bibliography: structuredClone(unknownPdfDetails) }, patch);
    const before = structuredClone(f.paper); f.queue.enqueue('p1', false); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.paper?.bibliographicTitle, before?.bibliographicTitle); f.queue.stop();
  }
});


const cnkiOnlineFirst: BibliographicMetadata = {
  title: '基于测井数据的煤体结构识别——以西部区块为例', titleSource: 'pdf', authors: '张三，李小四，王小五',
  doi: '10.1234/online-first', venue: '煤田地质与勘探', year: 2026,
  bibliography: { type: 'article-journal', authors: [{ literal: '张三' }, { literal: '李小四' }, { literal: '王小五' }],
    volume: '', issue: '', pages: '', publisher: '', url: 'https://link.cnki.net/urlid/61.1155.P.20261119.1300.001', version: 'published', source: 'pdf' },
};
test('explicit PDF retry completes a matching manual CNKI citation while preserving the saved title and author text', async () => {
  const f = setup({ extract: async () => ({ metadata: cnkiOnlineFirst, pageCount: 17, warnings: [], documentKind: 'cnki-online-first' }) });
  Object.assign(f.paper!, { title: '我的名字', titleSource: 'manual', bibliographicTitle: cnkiOnlineFirst.title.replace('——', ' — '), authors: '张三,李小四,等' });
  f.queue.enqueue('p1', true, false, true); await f.done;
  assert.equal(f.paper?.title, '我的名字'); assert.equal(f.paper?.titleSource, 'manual'); assert.equal(f.paper?.bibliographicTitle, cnkiOnlineFirst.title.replace('——', ' — '));
  assert.equal(f.paper?.authors, '张三,李小四,等'); assert.equal(f.paper?.year, 2026); assert.equal(f.paper?.venue, cnkiOnlineFirst.venue); assert.equal(f.paper?.doi, cnkiOnlineFirst.doi);
  assert.deepEqual(f.paper?.bibliography?.authors, cnkiOnlineFirst.bibliography?.authors); assert.equal(f.queries.length, 0); f.queue.stop();
});
test('a manual CNKI citation with conflicting fields is left intact by a PDF retry', async () => {
  for (const patch of [{ authors: '其他作者,等' }, { bibliographicTitle: '用户裁定的其他题名' }, { year: 2024 }, { venue: '其他期刊' }, { doi: '10.1234/manual' }]) {
    const f = setup({ extract: async () => ({ metadata: cnkiOnlineFirst, pageCount: 17, warnings: [], documentKind: 'cnki-online-first' }) });
    Object.assign(f.paper!, { titleSource: 'manual', bibliographicTitle: cnkiOnlineFirst.title }, patch);
    f.queue.enqueue('p1', true, false, true); await f.done;
    assert.equal(f.applied.length, 0); assert.equal(f.queries.length, 0); f.queue.stop();
  }
});


test('saving a CNKI online-first citation keeps its pages and link and fills PDF DOI without provider lookup', async () => {
  const f = setup({ extract: async () => ({ metadata: cnkiOnlineFirst, pageCount: 17, warnings: [], documentKind: 'cnki-online-first' }) });
  assert.ok(cnkiOnlineFirst.bibliography);
  Object.assign(f.paper!, { titleSource: 'manual', bibliographicTitle: cnkiOnlineFirst.title, authors: '张三,李小四,等', venue: cnkiOnlineFirst.venue,
    bibliography: { ...cnkiOnlineFirst.bibliography, source: undefined, pages: '1-16', authors: [] } });
  f.queue.enqueue('p1', true, true); await f.done;
  assert.equal(f.paper?.bibliography?.pages, '1-16'); assert.equal(f.paper?.bibliography?.url, cnkiOnlineFirst.bibliography.url);
  assert.equal(f.paper?.doi, cnkiOnlineFirst.doi); assert.equal(f.paper?.year, 2026); assert.equal(f.paper?.titleSource, 'manual');
  assert.deepEqual(f.paper?.bibliography?.authors, cnkiOnlineFirst.bibliography.authors); assert.equal(f.queries.length, 0); f.queue.stop();
});
test('a different CNKI link does not let a same-title PDF fill the saved citation DOI', async () => {
  const f = setup({ extract: async () => ({ metadata: cnkiOnlineFirst, pageCount: 17, warnings: [], documentKind: 'cnki-online-first' }) });
  assert.ok(cnkiOnlineFirst.bibliography);
  Object.assign(f.paper!, { titleSource: 'manual', bibliographicTitle: cnkiOnlineFirst.title, authors: '张三,李小四,等', venue: cnkiOnlineFirst.venue,
    bibliography: { ...cnkiOnlineFirst.bibliography, pages: '1-16', url: cnkiOnlineFirst.bibliography.url.replace(/001$/, '002'), authors: [] } });
  f.queue.enqueue('p1', true, true); await f.done;
  assert.equal(f.paper?.doi, ''); assert.equal(f.paper?.bibliography?.pages, '1-16');
  assert.deepEqual(f.queries, [{ doi: '', title: cnkiOnlineFirst.title }]); assert.equal(f.applied.length, 0); f.queue.stop();
});
