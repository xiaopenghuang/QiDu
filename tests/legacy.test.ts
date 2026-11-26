import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { LibraryService } from '../src/main/library/library';
import { parseLegacyData } from '../src/main/library/legacy';

interface LegacyState extends Record<string, unknown> {
  papers: Record<string, unknown>[]; folders: Record<string, unknown>[]; notes: Record<string, unknown>[];
  pages: Record<string, unknown>; highlights: Record<string, unknown>;
}
function legacy(): LegacyState {
  return {
    version: 1,
    papers: [
      { id: 'guide-1', title: '迁移指南', author: '研究者', year: 2024, venue: '科学', folder: 'methods', status: 'reading', progress: 50, starred: true, type: 'guide', pages: 4, content: '可保留正文', metadata: { source: 'prototype', nested: [true, null, 2] }, doi: '10.1/example', tags: ['方法'], arxiv: '2401.00001' },
      { id: 'local-2', title: '本地导入 PDF', author: '', year: null, folder: 'methods', status: 'unread', progress: 0, starred: false, color: '#999', rotate: 'r1', local: true, filename: 'origin.pdf', added: 1735689600000 },
    ],
    folders: [{ id: 'methods', name: '方法专题', color: '#abc', tag: '#eee', ink: '#111' }, { id: 'empty', name: '空专题' }],
    notes: [{ id: 'n1', paper: 'guide-1', text: '原有笔记', created: '2025-01-01T00:00:00.000Z', page: 2, demo: true }],
    pages: { 'guide-1': 3 }, highlights: { 'guide-1:2': ['研究摘录', '另一个摘录'] }, theme: 'dark', layout: 'list', lastPaper: 'guide-1',
  };
}
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'qidu-legacy-test-')); const root = join(temp, 'library'); let service = new LibraryService(root);
  t.after(() => { service.close(); rmSync(temp, { force: true, recursive: true }); });
  return { temp, root, service, restart: () => { service.close(); service = new LibraryService(root); return service; } };
}
function reorder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorder);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reorder(item)]));
  return value;
}

test('explicit legacy v1 import preserves groups, original metadata/content/notes/highlights/section without fake PDF', t => {
  const f = fixture(t); const source = legacy(), serialized = JSON.stringify(source);
  const report = f.service.importLegacyData(source); assert.equal(JSON.stringify(source), serialized); assert.equal(report.imported, 2); assert.equal(report.duplicates, 0);
  assert.ok(report.warnings.some(w => w.includes('PDF 原文'))); assert.ok(report.warnings.some(w => w.includes('坐标标注')));
  const snapshot = f.service.snapshot(); assert.deepEqual(snapshot.papers, []); assert.deepEqual(snapshot.notes, []); assert.deepEqual(snapshot.annotations, []); assert.deepEqual(snapshot.trash, []); assert.deepEqual(snapshot.textIndexes, []);
  assert.equal(snapshot.collections.length, 2); assert.equal(snapshot.topicNotes.length, 2); assert.deepEqual(readdirSync(join(f.root, 'objects')), []);
  const archive = snapshot.topicNotes.find(n => n.title === '旧版资料 · 迁移指南')!;
  assert.equal(snapshot.collections.find(c => c.id === archive.collectionId)?.name, '方法专题');
  for (const value of ['旧版资料归档（不是 PDF 文献）', '可保留正文', 'prototype', '10.1/example', '原有笔记', '研究摘录', '不转换为 PDF 阅读位置', '3']) assert.ok(archive.text.includes(value));
  const imported = snapshot.topicNotes.find(n => n.title === '旧版资料 · 本地导入 PDF')!; assert.ok(imported.text.includes('origin.pdf')); assert.ok(imported.text.includes('1735689600000'));
  assert.deepEqual(f.restart().snapshot(), snapshot);
});

test('literal prototype default-state arrays import original timezone demo notes', t => {
  const f = fixture(t);
  const source = {
    version: 1,
    folders: [
      {id:'llm',name:'大语言模型',color:'#779681',tag:'#e8efe6',ink:'#4c6d4a'},
      {id:'vision',name:'计算机视觉',color:'#88a3b4',tag:'#e7eef2',ink:'#516c7e'},
      {id:'generation',name:'生成式模型',color:'#b6a075',tag:'#f3ecdf',ink:'#84714c'},
    ],
    papers: [
      {id:'attention',title:'Attention Is All You Need',author:'Vaswani et al.',year:2017,venue:'NeurIPS 2017',folder:'llm',status:'reading',progress:36,starred:true,color:'#dfe9df',rotate:'-6deg',added:6,arxiv:'1706.03762'},
      {id:'lora',title:'LoRA: Low-Rank Adaptation of Large Language Models',author:'Hu et al.',year:2022,venue:'ICLR 2022',folder:'llm',status:'unread',progress:0,starred:false,color:'#e9e5d8',rotate:'5deg',added:5,arxiv:'2106.09685'},
      {id:'rag',title:'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks',author:'Lewis et al.',year:2020,venue:'NeurIPS 2020',folder:'llm',status:'reading',progress:18,starred:true,color:'#dee8ec',rotate:'-4deg',added:4,arxiv:'2005.11401'},
      {id:'vit',title:'An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale',author:'Dosovitskiy et al.',year:2021,venue:'ICLR 2021',folder:'vision',status:'unread',progress:0,starred:false,color:'#e5e3ec',rotate:'5deg',added:3,arxiv:'2010.11929'},
      {id:'diffusion',title:'Denoising Diffusion Probabilistic Models',author:'Ho et al.',year:2020,venue:'NeurIPS 2020',folder:'generation',status:'unread',progress:0,starred:false,color:'#e8e2d5',rotate:'-5deg',added:2,arxiv:'2006.11239'},
      {id:'bert',title:'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding',author:'Devlin et al.',year:2019,venue:'NAACL 2019',folder:'llm',status:'read',progress:100,starred:false,color:'#dce6e0',rotate:'4deg',added:1,arxiv:'1810.04805'},
    ],
    notes: [
      {id:'demo-note-1',paper:'attention',text:'注意力机制让每个词都能直接看见其他词。重要的不只是信息本身，还有信息之间的关系。',created:'2026-11-12T09:30:00+08:00',page:2,demo:true},
      {id:'demo-note-2',paper:'rag',text:'把“记住知识”和“使用知识”分开：先找到可信的资料，再组织回答。这也很像我们写论文的过程。',created:'2026-11-11T15:20:00+08:00',page:1,demo:true},
    ],
    theme:'light',layout:'grid',lastPaper:'attention',pages:{},highlights:{},
  };
  assert.equal(f.service.importLegacyData(source).imported, 6);
  const snapshot = f.service.snapshot(); assert.equal(snapshot.collections.length, 3); assert.equal(snapshot.topicNotes.length, 6); assert.deepEqual(snapshot.papers, []);
  assert.ok(snapshot.topicNotes.find(n => n.title.includes('Attention Is All You Need'))!.text.includes('2026-11-12T09:30:00+08:00'));
  assert.equal(f.service.importLegacyData(source).duplicates, 6); assert.deepEqual(f.restart().snapshot(), snapshot);
});

test('whole source canonical hash dedupe persists through restart and schema4 backup/restore', t => {
  const f = fixture(t); const source = legacy(); const parsed = parseLegacyData(source);
  assert.equal(parseLegacyData(reorder(source)).sha256, parsed.sha256); assert.match(parsed.sha256, /^[a-f0-9]{64}$/);
  f.service.importLegacyData(source); const snapshot = f.service.snapshot();
  assert.equal(f.service.importLegacyData(reorder(source)).duplicates, 2); assert.deepEqual(f.service.snapshot(), snapshot);
  const service = f.restart(); assert.equal(service.importLegacyData(source).duplicates, 2);
  const backup = join(f.temp, 'legacy-backup'); service.backup(backup);
  const manifest = JSON.parse(readFileSync(join(backup, 'manifest.json'), 'utf8')) as { schemaVersion: number; formatVersion: number; legacySources: { sha256: string; importedAt: string }[] };
  assert.equal(manifest.schemaVersion, 5); assert.equal(manifest.formatVersion, 1); assert.equal(manifest.legacySources.length, 1); assert.equal(manifest.legacySources[0].sha256, parsed.sha256);
  service.deleteTopicNote(snapshot.topicNotes[0].id); service.restore(backup); assert.deepEqual(service.snapshot(), snapshot); assert.equal(service.importLegacyData(source).duplicates, 2);
  const changed = legacy(); changed.papers[0].title = '真实变化'; assert.equal(service.importLegacyData(changed).imported, 2); assert.equal(service.snapshot().collections.length, 2); assert.equal(service.snapshot().topicNotes.length, 4);
});

test('legacy migration SQL failure rolls back folders, notes and dedupe source, allowing clean retry', t => {
  const f = fixture(t); const existing = f.service.createCollection('既有专题'); const prior = f.service.saveTopicNote(existing.id, '既有内容', 'keep'); const before = f.service.snapshot();
  const db = new DatabaseSync(join(f.root, 'library.sqlite'));
  try {
    db.exec("CREATE TRIGGER fail_legacy BEFORE INSERT ON topic_notes WHEN NEW.payload LIKE '%本地导入 PDF%' BEGIN SELECT RAISE(ABORT, 'forced legacy failure'); END;");
    assert.throws(() => f.service.importLegacyData(legacy()), /forced legacy failure/); assert.deepEqual(f.service.snapshot(), before);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM legacy_sources').get()?.count, 0);
    db.exec('DROP TRIGGER fail_legacy;'); assert.equal(f.service.importLegacyData(legacy()).imported, 2); assert.ok(f.service.snapshot().topicNotes.some(n => n.id === prior.id));
  } finally { db.close(); }
});

const malformed: [string, (state: LegacyState) => void][] = [
  ['version', s => { s.version = 2; }], ['root extra field', s => { s.unknown = 'field'; }], ['missing field', s => { delete s.version; }],
  ['folder missing', s => { s.papers[1].folder = 'missing'; }], ['note missing paper', s => { s.notes[0].paper = 'missing'; }],
  ['position missing paper', s => { s.pages.missing = 1; }], ['highlight missing paper', s => { s.highlights['missing:2'] = ['text']; }],
  ['duplicate folder id', s => { s.folders[1].id = 'methods'; }], ['duplicate folder name', s => { s.folders[1].name = '方法专题'; }],
  ['duplicate paper id', s => { s.papers[1].id = 'guide-1'; }], ['duplicate note id', s => { s.notes.push({ ...s.notes[0] }); }],
  ['blank title', s => { s.papers[0].title = '  '; }], ['bad year', s => { s.papers[0].year = '2024'; }], ['bad status', s => { s.papers[0].status = 'complete'; }],
  ['bad progress', s => { s.papers[0].progress = -1; }], ['bad star', s => { s.papers[0].starred = 1; }], ['bad local', s => { s.papers[1].local = 'true'; }],
  ['bad type', s => { s.papers[0].type = 'remote'; }], ['bad pages', s => { s.papers[0].pages = 0; }], ['unknown paper field', s => { s.papers[0].pdfBytes = 'fake'; }],
  ['bad note date', s => { s.notes[0].created = 'yesterday'; }], ['bad note page', s => { s.notes[0].page = 0; }], ['bad note text', s => { s.notes[0].text = '\0'; }],
  ['bad highlight syntax', s => { s.highlights['guide-1:02'] = ['x']; }], ['bad highlight text', s => { s.highlights['guide-1:2'] = [42]; }],
  ['bad position page', s => { s.pages['guide-1'] = 0; }], ['bad theme', s => { s.theme = 'blue'; }], ['bad layout', s => { s.layout = 'rows'; }],
  ['null pages', s => { s.pages = null as unknown as Record<string, unknown>; }], ['null highlights', s => { s.highlights = null as unknown as Record<string, unknown>; }],
  ['undefined JSON', s => { s.papers[0].metadata = { value: undefined }; }], ['non-JSON object', s => { s.papers[0].metadata = new Date(); }],
  ['oversized note', s => { s.notes[0].text = 'x'.repeat(1000001); }], ['oversized folder list', s => { s.folders = Array.from({ length: 10001 }, (_, i) => ({ id: String(i), name: String(i) })); }],
  ['sparse papers', s => { s.papers = new Array<Record<string, unknown>>(2); }],
];
for (const [name, change] of malformed) test('legacy malformed ' + name + ' is rejected without partial writes', t => {
  const f = fixture(t); f.service.saveTopicNote(f.service.createCollection('keep').id, 'keep', 'body'); const before = f.service.snapshot(), source = legacy(); change(source);
  assert.throws(() => f.service.importLegacyData(source)); assert.deepEqual(f.service.snapshot(), before); assert.ok(!existsSync(join(f.root, 'backups')));
});

test('legacy canonical parser rejects non-JSON roots and bounded depth/aggregate resource abuse', () => {
  for (const invalid of [null, [], 'json', 1, new Date(), { version: 1, papers: [], folders: [], notes: [], unknown: 1 }]) assert.throws(() => parseLegacyData(invalid));
  const nested = legacy(); let value: unknown = 'leaf'; for (let i = 0; i < 25; i++) value = { nested: value }; nested.papers[0].metadata = value; assert.throws(() => parseLegacyData(nested), /嵌套过深/);
  const large = legacy(); large.papers[0].metadata = { many: Array.from({ length: 40 }, () => 'x'.repeat(1000000)) }; assert.throws(() => parseLegacyData(large), /32 MiB/);
});
