import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInlineMarkdown, parseScholarlyMarkdown } from '../src/renderer/features/agent/agent-markdown-parser';

test('parseScholarlyMarkdown parses headings, GFM comparison tables, code blocks, lists, and blockquotes', () => {
  const md = [
    '## 方法对比矩阵',
    '',
    '| 模型 | 数据集 | 准确率 | 出处 |',
    '| :--- | :---: | ---: | --- |',
    '| **RFE-CF** | 准噶尔测井 | `94.2%` | [paper:p1|p.7] |',
    '| RF 基线 | 准噶尔测井 | 86.5% | [p.9] |',
    '',
    '> 关键结论：小样本跨井泛化能力显著提升 [p.12]。',
    '',
    '```python',
    'score = f1_score(y_true, y_pred)',
    '```',
    '',
    '- 优点：无需梯度反传',
    '- 局限：样本分布受限',
    '',
    '---',
    '',
    '1. 先核验特征选择',
    '2. 再核对消融实验',
  ].join('\n');

  const blocks = parseScholarlyMarkdown(md);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 2);

  const table = blocks[1];
  assert.equal(table.type, 'table');
  assert.deepEqual(table.alignments, ['left', 'center', 'right', 'left']);
  assert.equal(table.headers.length, 4);
  assert.equal(table.rows.length, 2);
  assert.deepEqual(table.rows[0][3], [{ type: 'citation', raw: '[paper:p1|p.7]', paperId: 'p1', page: 7, label: 'p.7' }]);
  assert.deepEqual(table.rows[1][3], [{ type: 'citation', raw: '[p.9]', page: 9, label: 'p.9' }]);

  assert.equal(blocks[2].type, 'blockquote');
  assert.equal(blocks[3].type, 'code');
  assert.equal(blocks[3].language, 'python');
  assert.equal(blocks[3].code, 'score = f1_score(y_true, y_pred)');

  assert.equal(blocks[4].type, 'list');
  assert.equal(blocks[4].ordered, false);
  assert.equal(blocks[4].items.length, 2);

  assert.equal(blocks[5].type, 'hr');

  assert.equal(blocks[6].type, 'list');
  assert.equal(blocks[6].ordered, true);
  assert.equal(blocks[6].items.length, 2);
});

test('parseInlineMarkdown parses citations, formatting, and safe http links while rejecting unsafe URLs', () => {
  const tokens = parseInlineMarkdown(
    '核心指标见 [paper:paper-1|p.3-5] 与 [第8页]，参考 [OpenAlex](https://openalex.org) 忽略 [bad](javascript:alert(1))。',
  );
  const cites = tokens.filter(t => t.type === 'citation');
  assert.equal(cites.length, 2);
  assert.deepEqual(cites[0], { type: 'citation', raw: '[paper:paper-1|p.3-5]', paperId: 'paper-1', page: 3, label: 'p.3-5' });
  assert.deepEqual(cites[1], { type: 'citation', raw: '[第8页]', page: 8, label: 'p.8' });

  const links = tokens.filter(t => t.type === 'link');
  assert.equal(links.length, 1);
  assert.deepEqual(links[0], { type: 'link', label: 'OpenAlex', href: 'https://openalex.org' });
});
