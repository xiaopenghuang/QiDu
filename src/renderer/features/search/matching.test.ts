import test from 'node:test';
import assert from 'node:assert/strict';
import { assemblePdfText, findTextMatches, MAX_PAGE_TEXT, MAX_SEARCH_MATCHES, MAX_SEARCH_QUERY } from './matching';

test('English and Chinese literal matching is case insensitive and regex-safe', () => {
  assert.deepEqual(findTextMatches('Read reading READING 阅读科研阅读', 'reading'), [{ start: 5, end: 12 }, { start: 13, end: 20 }]);
  assert.deepEqual(findTextMatches('文献阅读科研阅读', '阅读'), [{ start: 2, end: 4 }, { start: 6, end: 8 }]);
  assert.deepEqual(findTextMatches('abc [a.*] abc', '[a.*]'), [{ start: 4, end: 9 }]);
  assert.deepEqual(findTextMatches('abc', ''), []);
  assert.deepEqual(findTextMatches('abc', 'missing'), []);
  assert.deepEqual(findTextMatches('abc', 'x'.repeat(MAX_SEARCH_QUERY + 1)), []);
});

test('split PDF runs preserve phrase and CJK matching with geometry offsets', () => {
  const value = assemblePdfText([{ str: 'read' }, { str: '' }, { str: 'ing ' }, { str: 'workflow', hasEOL: true }, { str: 'next' }]);
  assert.equal(value.text, 'reading workflow next');
  assert.deepEqual(value.runs, [{ item: 0, start: 0, end: 4 }, { item: 1, start: 4, end: 4 }, { item: 2, start: 4, end: 8 }, { item: 3, start: 8, end: 16 }, { item: 4, start: 17, end: 21 }]);
  assert.deepEqual(findTextMatches(value.text, 'reading workflow'), [{ start: 0, end: 16 }]);
  assert.equal(assemblePdfText([{ str: '科研', hasEOL: true }, { str: '阅读' }]).text, '科研阅读');
  assert.equal(assemblePdfText([{ str: '𠮷', hasEOL: true }, { str: '科研' }]).text, '𠮷科研');
  assert.equal(assemblePdfText([{ str: 'line ', hasEOL: true }, { str: 'two' }]).text, 'line two');
});

test('Unicode lowercasing expansion retains original UTF16 highlight offsets', () => {
  assert.deepEqual(findTextMatches('İ READING 阅读', 'READING'), [{ start: 2, end: 9 }]);
  assert.deepEqual(findTextMatches('İ READING', 'i'), [{ start: 0, end: 1 }, { start: 6, end: 7 }]);
  assert.deepEqual(findTextMatches('𠮷READ𠮷read', 'read'), [{ start: 2, end: 6 }, { start: 8, end: 12 }]);
});

test('bounded matches and page assembly reject unsafe size rather than partial text', () => {
  assert.equal(findTextMatches('a'.repeat(6000), 'a').length, MAX_SEARCH_MATCHES);
  assert.equal(findTextMatches('a'.repeat(100), 'a', 2).length, 2);
  assert.deepEqual(findTextMatches('abc', 'a', 0), []);
  assert.equal(assemblePdfText([{ str: 'x'.repeat(MAX_PAGE_TEXT) }]).text.length, MAX_PAGE_TEXT);
  assert.throws(() => assemblePdfText([{ str: 'x'.repeat(MAX_PAGE_TEXT + 1) }]), /单页文本/);
});
