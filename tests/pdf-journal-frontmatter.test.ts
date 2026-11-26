import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleSelfCitation, type PdfLayoutLine } from '../src/main/metadata/pdf-journal-frontmatter';
const title = '深层储层裂缝扩展机理研究';
const authors = '张小明，王小华，李小刚，陈新';
const line = (text: string, y: number, size = 9): PdfLayoutLine => ({ text, x: 70, y, size, width: 450 });
const rows = [line('工程机械', 780), line('ENGINEERING MACHINERY 2024 年第52 卷第3 期— 1 0 —', 766),
  line(title, 690, 20), line(authors, 650, 14),
  line(`张小明, 王小华, 李小刚, 等. ${title}[ J ] . 工程机械, 2024 , 52`, 590), line('( 3 ) : 10-15.', 576),
  line('摘要: 本文研究裂缝扩展。', 520, 10), line('关键词: 裂缝扩展', 420, 10),
  line('中图分类号: TE357 文献标识码: A DOI: 10. 12345 / journal. 2024001', 398, 10), line('1 引言', 310, 12)];
const extract = (lines = rows, names = authors) => articleSelfCitation(lines, 842, 2, title, names);
test('independent running header + exact unlabelled self citation + author prefix corroborate journal identity', () => {
  assert.deepEqual(extract(), { header: { venue: '工程机械', year: 2024, volume: '52', issue: '3', pages: '10-15' }, dois: ['10.12345/journal.2024001'] });
});
test('mismatched title, journal, year, volume, issue, pages or authors cannot identify another article', () => {
  for (const [before, after] of [[title, '另一篇不同研究'], ['工程机械', '其他学报'], ['2024', '2023'], ['52', '51'], ['( 3 )', '( 4 )'], ['10-15', '15-10'], ['张小明', '陈小海']]) {
    const changed = rows.map((row, i) => i === 4 || i === 5 ? { ...row, text: row.text.replace(before, after) } : row);
    assert.equal(extract(changed), undefined, before);
  }
  assert.equal(extract(rows, ''), undefined);
  assert.equal(extract(rows, '张小明，王小华'), undefined);
});
test('body references, distant continuation and duplicate self citations are refused', () => {
  assert.equal(extract(rows.map((row, i) => i === 5 ? { ...row, y: 530 } : row)), undefined);
  assert.equal(extract([...rows.slice(0, 4), rows[6], ...rows.slice(4, 6)]), undefined);
  assert.equal(extract([...rows.slice(0, 6), ...rows.slice(4, 6), ...rows.slice(6)]), undefined);
});
test('DOI exception requires classification strip; unrelated/low/body DOI lines cannot supply identity', () => {
  for (const substitute of [line('DOI: 10.12345/cited', 398), line('中图分类号: TE357 文献标识码: A DOI: 10.12345/cited', 100), line('上一项研究 DOI: 10.12345/cited', 398)]) {
    assert.deepEqual(extract(rows.map((row, i) => i === 8 ? substitute : row))?.dois, []);
  }
  assert.deepEqual(extract([...rows.slice(0, 8), line('1 引言', 410), rows[8]])?.dois, []);
});
test('all corroborated DOI fields are returned for caller conflict detection, never silently pick first', () => {
  const second = line('中图分类号: TE357 文献标识码: A DOI: 10.12345/conflict', 380);
  assert.deepEqual(extract([...rows.slice(0, 9), second, rows[9]])?.dois, ['10.12345/journal.2024001', '10.12345/conflict']);
});
