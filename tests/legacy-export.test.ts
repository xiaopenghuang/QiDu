import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const script = readFileSync(new URL('../scripts/export-legacy-browser.js', import.meta.url), 'utf8');
function run(raw: string | null) {
  let reads = 0, writes = 0, clicks = 0, removed = 0, revoked = 0, blob: Blob | null = null;
  const anchor = { href: '', download: '', click() { clicks++; }, remove() { removed++; } };
  const context = {
    localStorage: { getItem(key: string) { assert.equal(key, 'qidu.reader.v1'); reads++; return raw; }, setItem() { writes++; }, removeItem() { writes++; }, clear() { writes++; } },
    Blob, URL: { createObjectURL(value: Blob) { blob = value; return 'blob:test'; }, revokeObjectURL(value: string) { assert.equal(value, 'blob:test'); revoked++; } },
    document: { createElement(name: string) { assert.equal(name, 'a'); return anchor; }, body: { append(value: unknown) { assert.equal(value, anchor); } } },
    setTimeout(callback: () => void) { callback(); }, console: { info() {} },
  };
  runInNewContext(script, context);
  return { reads, writes, clicks, removed, revoked, blob: blob as Blob | null, filename: anchor.download };
}
test('explicit export copies raw legacy JSON without mutating original storage', async () => {
  const raw = JSON.stringify({ version:1, papers:[],folders:[],notes:[],theme:'light' });
  const result = run(raw); assert.equal(result.reads, 1); assert.equal(result.writes, 0); assert.equal(result.clicks, 1); assert.equal(result.removed, 1); assert.equal(result.revoked, 1); assert.equal(result.filename, 'qidu-prototype-v1.json'); assert.equal(await result.blob?.text(), raw);
});
test('missing or malformed origin data never downloads or overwrites it', () => {
  assert.throws(() => run(null), /当前来源没有/); assert.throws(() => run('{broken'), /JSON|Unexpected|Expected/);
  assert.throws(() => run(JSON.stringify({version:2,papers:[],folders:[],notes:[]})), /格式无效/);
});
