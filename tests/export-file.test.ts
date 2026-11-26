import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeExportFile } from '../src/main/library/export-file';
function fixture() { const root = mkdtempSync(join(tmpdir(), 'qidu-export-')); const library = join(root, 'library'); mkdirSync(library); return { root, library }; }
test('exports new allowed files without clobbering existing targets', () => {
  const { root, library } = fixture(); try { const target = join(root, 'out.bib'); writeExportFile(target, 'citation', 'bibtex', library); assert.equal(readFileSync(target, 'utf8'), 'citation'); assert.throws(() => writeExportFile(target, 'replacement', 'bibtex', library), /目标文件已存在/); assert.equal(readFileSync(target, 'utf8'), 'citation'); } finally { rmSync(root, { recursive: true }); }
});
test('CSL text export uses UTF-8 and preserves all existing-file protections', () => {
  const { root, library } = fixture(); try {
    const target = join(root, 'references.txt'); writeExportFile(target, '中文参考文献 — naïve\n', 'text', library);
    assert.equal(readFileSync(target, 'utf8'), '中文参考文献 — naïve\n');
    assert.throws(() => writeExportFile(target, 'changed', 'text', library), /目标文件已存在/);
    assert.throws(() => writeExportFile(join(library, 'references.txt'), 'text', 'text', library), /受管理/);
    assert.throws(() => writeExportFile(join(root, 'references.pdf'), 'text', 'text', library), /扩展名/);
  } finally { rmSync(root, { recursive: true }); }
});
test('export cannot modify managed library files or use another extension', () => {
  const { root, library } = fixture(); try { const original = join(library, 'original.pdf'); writeFileSync(original, '%PDF-immutable'); assert.throws(() => writeExportFile(original, 'citation', 'bibtex', library), /受管理/); assert.throws(() => writeExportFile(join(library, 'out.bib'), 'citation', 'bibtex', library), /受管理/); assert.throws(() => writeExportFile(join(root, 'out.pdf'), 'citation', 'bibtex', library), /扩展名/); assert.equal(readFileSync(original, 'utf8'), '%PDF-immutable'); } finally { rmSync(root, { recursive: true }); }
});
test('export rejects linked destination and linked ancestors', () => {
  const { root, library } = fixture(); try { const link = join(root, 'linked'); symlinkSync(library, link, process.platform === 'win32' ? 'junction' : 'dir'); assert.throws(() => writeExportFile(join(link, 'out.bib'), 'citation', 'bibtex', library), /符号链接/); assert.equal(existsSync(join(library, 'out.bib')), false); const destination = join(root, 'linked.bib'); mkdirSync(destination); assert.throws(() => writeExportFile(destination, 'citation', 'bibtex', library), /目标文件已存在/); } finally { rmSync(root, { recursive: true }); }
});
