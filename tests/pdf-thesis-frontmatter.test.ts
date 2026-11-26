import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmsThesisTitle, thesisCover } from '../src/main/metadata/pdf-thesis-frontmatter';
import type { PdfLayoutLine } from '../src/main/metadata/pdf-journal-frontmatter';

const line = (text: string, x: number, y: number, size = 16, width = text.length * size): PdfLayoutLine => ({ text, x, y, size, width });
const title = '深层储层裂缝扩展机理与预测方法研究';
const items = [line('题', 100, 375), line('目', 145, 375), line('深层储层裂缝扩展机理', 180, 378),
  line('研究', 180, 345), line('与预测方法研究', 180, 338)];
const fields = [line('学科专业机械工程', 100, 300), line('研究方向储层工程', 100, 260), line('硕 士 生王小明', 100, 225), line('指 导 教 师李教授', 100, 190), line('二○二六年六月', 200, 130)];
test('labelled thesis cover extracts low title, removes only overlapping duplicate fragment and reads explicit author/year', () => {
  assert.deepEqual(thesisCover(items, fields), { title, authors: '王小明', year: 2026 });
  assert.deepEqual(thesisCover([line('题目', 100, 375, 16, 61), ...items.slice(2)], fields), { title, authors: '王小明', year: 2026 });
});
test('cover extraction requires degree fields and an explicit bounded title label', () => {
  for (let index = 0; index < 4; index++) {
    const without = fields.filter((_, i) => i !== index);
    if (index !== 1) assert.equal(thesisCover(items, without), undefined);
  }
  assert.equal(thesisCover(items.slice(2), fields), undefined);
  assert.equal(thesisCover(items.map((item, i) => i >= 2 ? { ...item, y: 200 } : item), fields), undefined);
});
test('nonoverlapping or different text is not silently discarded from a cover', () => {
  assert.notEqual(thesisCover(items.map(item => item.text === '研究' ? { ...item, y: 360 } : item), fields)?.title, title);
  assert.notEqual(thesisCover(items.map(item => item.text === '研究' ? { ...item, text: '错误' } : item), fields)?.title, title);
});
test('independent abstract page corroborates only exact heading before abstract, including wrapped title', () => {
  const abstract = line('摘要', 270, 680, 15);
  assert.equal(confirmsThesisTitle([line('摘要', 270, 775, 10), line(title, 100, 715, 15), abstract], 842, title), true);
  assert.equal(confirmsThesisTitle([line('深层储层裂缝扩展机理', 100, 735, 15), line('与预测方法研究', 100, 715, 15), abstract], 842, title), true);
  assert.equal(confirmsThesisTitle([abstract, line(title, 100, 650, 15)], 842, title), false);
  assert.equal(confirmsThesisTitle([line('其他完全不同的论文题目', 100, 715, 15), abstract], 842, title), false);
  assert.equal(confirmsThesisTitle([line(title, 100, 715, 10), abstract], 842, title), false);
  assert.equal(confirmsThesisTitle([line(title, 100, 715, 15)], 842, title), false);
});
test('conflicting explicit cover authors or years stay empty rather than selecting one', () => {
  const result = thesisCover(items, [...fields, line('博士生张小华', 100, 210), line('2025年5月', 200, 110)]);
  assert.equal(result?.authors, ''); assert.equal(result?.year, null);
});
