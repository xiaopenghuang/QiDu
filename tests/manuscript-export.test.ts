import test from 'node:test';
import assert from 'node:assert/strict';
import type { Paper } from '../src/shared/contracts';
import {
  buildCiteKeyMap,
  convertTextToGbt7714Manuscript,
  convertTextToLatexManuscript,
  exportMatrixToLatex,
  formatPaperBibtex,
  formatPaperGbt7714,
} from '../src/shared/manuscript-export';

function makePaper(partial: Partial<Paper> & { id: string; title: string }): Paper {
  return {
    authors: '',
    year: 2025,
    venue: '',
    doi: '',
    tags: [],
    collectionId: null,
    starred: false,
    status: 'reading',
    filename: `${partial.id}.pdf`,
    sha256: 'a'.repeat(64),
    addedAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:00:00.000Z',
    pageCount: 12,
    lastPage: 1,
    ...partial,
  };
}

const p1 = makePaper({
  id: 'paper-mamba',
  title: 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces',
  authors: 'Albert Gu; Tri Dao',
  year: 2024,
  venue: 'COLM',
  doi: '10.48550/arXiv.2312.00752',
  bibliography: {
    type: 'paper-conference',
    authors: [{ given: 'Albert', family: 'Gu' }, { given: 'Tri', family: 'Dao' }],
    volume: '',
    issue: '',
    pages: '1-15',
    publisher: 'COLM',
    url: 'https://doi.org/10.48550/arXiv.2312.00752',
    version: 'published',
  },
});

const p2 = makePaper({
  id: 'paper-ssd',
  title: 'Transformers are SSMs: Generalized Models and Efficient Algorithms Through Structured State Space Duality',
  authors: 'Tri Dao; Albert Gu',
  year: 2024,
  venue: 'ICML',
  doi: '10.48550/arXiv.2405.21060',
  bibliography: {
    type: 'paper-conference',
    authors: [{ given: 'Tri', family: 'Dao' }, { given: 'Albert', family: 'Gu' }],
    volume: '235',
    issue: '',
    pages: '10041-10071',
    publisher: 'PMLR',
    url: 'https://doi.org/10.48550/arXiv.2405.21060',
    version: 'published',
  },
});

const p3 = makePaper({
  id: 'paper-zh',
  title: '吉木萨尔页岩油压裂施工曲线智能预测方法',
  authors: '张伟; 李明; 王强; 赵磊',
  year: 2025,
  venue: '石油钻探技术',
  doi: '10.11911/syztjs.2025001',
  bibliography: {
    type: 'article-journal',
    authors: [{ literal: '张伟' }, { literal: '李明' }, { literal: '王强' }, { literal: '赵磊' }],
    volume: '53',
    issue: '2',
    pages: '45-52',
    publisher: '',
    url: '',
    version: 'published',
  },
});

test('buildCiteKeyMap generates collision-free deterministic BibTeX keys', () => {
  const dup = makePaper({ id: 'paper-mamba-2', title: 'Mamba Extension', authors: 'Albert Gu', year: 2024 });
  const map = buildCiteKeyMap([p1, dup, p2, p3]);
  assert.equal(map.get('paper-mamba'), 'Gu2024Mamba');
  assert.equal(map.get('paper-mamba-2'), 'Gu2024Mambaa');
  assert.equal(map.get('paper-ssd'), 'Dao2024Transformers');
  assert.match(map.get('paper-zh') ?? '', /^Ref2025[A-Za-z0-9]+$/);
});

test('convertTextToLatexManuscript converts adjacent multi-paper citations to \\cite{} and builds .bib', () => {
  const md = '选择性状态空间模型显著提升了长序列吞吐 [paper:paper-mamba|p.3], [paper:paper-ssd|p.4]，在压裂曲线预测中也有应用 [paper:paper-zh|p.2]。';
  const out = convertTextToLatexManuscript(md, [p1, p2, p3]);

  assert.equal(out.citedPaperIds.length, 3);
  assert.match(out.body, /\\cite\{Gu2024Mamba,Dao2024Transformers\}/);
  assert.match(out.body, /\\cite\{Ref2025/);
  assert.match(out.references, /@inproceedings\{Gu2024Mamba,/);
  assert.match(out.references, /booktitle = \{COLM\}/);
  assert.match(out.references, /@article\{Ref2025/);
  assert.match(out.combined, /% ====== References \(\.bib\) ======/);
});

test('convertTextToLatexManuscript supports single-paper [p.X] with defaultPaperId', () => {
  const out = convertTextToLatexManuscript('核心架构见图示 [p.3] 与公式推导 [p.4]。', [p1], { defaultPaperId: 'paper-mamba' });
  assert.deepEqual(out.citedPaperIds, ['paper-mamba']);
  assert.equal(out.body, '核心架构见图示 \\cite{Gu2024Mamba} 与公式推导 \\cite{Gu2024Mamba}。');
});

test('convertTextToGbt7714Manuscript assigns sequential numeric citations and formats GB/T 7714 bibliography', () => {
  const md = '已有研究表明压裂施工压力预测有效 [paper:paper-zh|p.2]，同时 SSM 框架加速了长序列建模 [paper:paper-mamba|p.3][paper:paper-ssd|p.5]。';
  const out = convertTextToGbt7714Manuscript(md, [p1, p2, p3]);

  assert.deepEqual(out.citedPaperIds, ['paper-zh', 'paper-mamba', 'paper-ssd']);
  assert.match(out.body, /\[1\]/);
  assert.match(out.body, /\[2, 3\]/);
  assert.match(out.references, /^\[1\] 张伟, 李明, 王强, 等\. 吉木萨尔页岩油压裂施工曲线智能预测方法\[J\]\. 石油钻探技术, 2025, 53\(2\): 45-52\. DOI:10\.11911\/syztjs\.2025001\./m);
  assert.match(out.references, /^\[2\] Gu Albert, Dao Tri\. Mamba: Linear-Time Sequence Modeling with Selective State Spaces\[C\]\. COLM, 2024: 1-15\./m);
  assert.match(out.combined, /## 参考文献/);
});

test('exportMatrixToLatex outputs valid booktabs table with \\cite{} and escaped special characters', () => {
  const out = exportMatrixToLatex(
    [
      { id: 'method', label: 'Core Method & Gain', promptHint: '' },
      { id: 'metrics', label: 'Metrics (%)', promptHint: '' },
    ],
    [p1, p2],
    [
      { paperId: 'paper-mamba', columnId: 'method', value: 'Selective SSM_block with 5x throughput [p.3]', pages: [3], source: 'agent', updatedAt: '' },
      { paperId: 'paper-mamba', columnId: 'metrics', value: '86.8% memory drop [p.8]', pages: [8], source: 'agent', updatedAt: '' },
    ],
    'Mamba Survey Matrix',
  );

  assert.match(out.body, /\\begin\{table\*\}\[htbp\]/);
  assert.match(out.body, /\\toprule/);
  assert.match(out.body, /Core Method \\& Gain & Metrics \(\\%\)/);
  assert.match(out.body, /~\\cite\{Gu2024Mamba\}/);
  assert.match(out.body, /Selective SSM\\_block with 5x throughput/);
  assert.match(out.body, /86\.8\\% memory drop/);
  assert.doesNotMatch(out.body, /\[p\.3\]/);
  assert.match(out.references, /@inproceedings\{Gu2024Mamba,/);
  assert.match(out.references, /@inproceedings\{Dao2024Transformers,/);
  assert.ok(formatPaperBibtex(p3, 'Zhang2025Shale').includes('@article{Zhang2025Shale,'));
  assert.ok(formatPaperGbt7714(p3, 1).startsWith('[1] 张伟, 李明, 王强, 等.'));
});
