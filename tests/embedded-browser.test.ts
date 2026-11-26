import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { academicBrowserUrl, allowedAcademicBrowserUrl, allowedAcademicBrowserFrameUrl, upgradeCnkiBrowserUrl, browserBounds } from '../src/main/browser/embedded-browser-policy';
import { browserPdfFilename, saveBrowserPdf, validateBrowserPdf } from '../src/main/browser/embedded-browser-files';
import { academicSearchUrl } from '../src/shared/research';

test('download filenames preserve readable titles and reject unsafe filesystem names', () => {
  assert.equal(browserPdfFilename('Attention Is All You Need.pdf'), 'Attention Is All You Need.pdf');
  assert.equal(browserPdfFilename('研究报告.PDF'), '研究报告.pdf');
  assert.equal(browserPdfFilename(' paper.pdf.  '), 'paper.pdf');
  assert.equal(browserPdfFilename(''), 'paper.pdf');
  assert.equal(browserPdfFilename('..'), 'paper.pdf');
  assert.equal(browserPdfFilename('report'), 'report.pdf');
  assert.equal(browserPdfFilename('../paper.pdf'), '.._paper.pdf');
  assert.equal(browserPdfFilename('paper.pdf:stream'), 'paper.pdf_stream.pdf');
  for (const name of ['CON', 'aux.pdf', 'NUL.other.pdf', 'COM1.pdf', 'lpt9.pdf', 'COM¹.pdf', 'con .pdf']) assert.ok(browserPdfFilename(name).startsWith('_'), name);
  assert.ok(browserPdfFilename('a'.repeat(300) + '.pdf').length <= 155);
  assert.equal(browserPdfFilename('name .pdf'), 'name.pdf');
  assert.equal(browserPdfFilename('paper\\name?.pdf'), 'paper_name_.pdf');
});

test('all five academic search entry URLs are accepted', () => {
  for (const engine of ['google-scholar', 'semantic-scholar', 'pubmed', 'arxiv', 'cnki'] as const) {
    const result = academicBrowserUrl(academicSearchUrl({ engine, query: 'attention & graph' }));
    assert.equal(result.engine, engine); assert.equal(new URL(result.url).protocol, 'https:');
  }
  assert.equal(academicBrowserUrl('https://pmc.ncbi.nlm.nih.gov/articles/PMC1/pdf').engine, 'pubmed');
});
test('navigation rejects executable/local schemes, credentials and malformed addresses', () => {
  for (const value of ['file:///tmp/paper.pdf', 'javascript:alert(1)', 'data:text/html,hello', 'about:blank', 'ftp://example.org/paper.pdf', 'ms-settings:privacy', 'https://arxiv.org@evil.test/', 'https://user:secret@arxiv.org/', ' https://arxiv.org/', 'https://arxiv.org/\nfoo', 'https://arxiv.org\\@evil.test/', 'https://example.org:99999/']) assert.equal(allowedAcademicBrowserUrl(value), false, value);
  assert.throws(() => academicBrowserUrl({ url: 'https://arxiv.org' }));
});
test('ordinary browsing permits DOI, publishers, institutions and web ports without claiming search-source identity', () => {
  for (const url of ['https://doi.org/10.1038/example', 'https://www.nature.com/articles/example', 'https://login.library.example.edu:8443/', 'http://journal.example.org/', 'https://arxiv.org.evil.test/', 'https://evil.arxiv.org/', 'https://constructor/', 'https://__proto__/']) {
    assert.equal(allowedAcademicBrowserUrl(url), true, url);
    assert.equal(academicBrowserUrl(url).engine, null, url);
  }
});
test('Scholar verification and cross-site login pages are normal web navigation', () => {
  assert.equal(academicBrowserUrl('https://www.google.com/sorry/index?continue=https%3A%2F%2Fscholar.google.com%2Fscholar').engine, 'google-scholar');
  assert.equal(allowedAcademicBrowserUrl('https://www.google.com/sorry/'), true);
  for (const url of ['https://www.google.com/search?q=test', 'https://accounts.google.com/', 'https://sso.library.example.edu/']) assert.equal(allowedAcademicBrowserUrl(url), true, url);
  assert.equal(academicBrowserUrl('https://www.google.com.evil.test/sorry/index').engine, null);
});
test('verification and publisher frames work while local or executable documents stay blocked', () => {
  for (const host of ['www.google.com', 'www.recaptcha.net']) for (const path of ['api2/anchor', 'api2/bframe', 'enterprise/anchor', 'enterprise/bframe']) {
    const url = 'https://' + host + '/recaptcha/' + path + '?k=public-site-key';
    assert.equal(allowedAcademicBrowserFrameUrl(url), true, url);
    assert.equal(allowedAcademicBrowserUrl(url), true, url);
  }
  for (const url of ['https://challenges.cloudflare.com/widget', 'https://login.example.edu/', 'about:blank', 'about:srcdoc', 'blob:https://www.nature.com/fixture']) assert.equal(allowedAcademicBrowserFrameUrl(url), true, url);
  for (const url of ['file:///C:/library.pdf', 'javascript:alert(1)', 'https://user@www.google.com/recaptcha/api2/anchor', 'blob:file:///C:/secret', 'about:config']) assert.equal(allowedAcademicBrowserFrameUrl(url), false, url);
});
test('CNKI legacy HTTP navigation upgrades only the exact safe origin', () => {
  assert.equal(upgradeCnkiBrowserUrl('http://kns.cnki.net/kns8s/defaultresult/index?kw=research'), 'https://kns.cnki.net/kns8s/defaultresult/index?kw=research');
  for (const url of ['http://kns.cnki.net.evil.test/path', 'http://user@kns.cnki.net/path', 'http://kns.cnki.net:8080/path', 'http://other.cnki.net/path', 'http://www.google.com/sorry/index', 'https://kns.cnki.net/path', ' http://kns.cnki.net/path']) assert.equal(upgradeCnkiBrowserUrl(url), null, url);
  assert.equal(allowedAcademicBrowserUrl('http://kns.cnki.net/path'), true);
});
test('browser bounds accept hidden and exact finite integer rectangles only', () => {
  assert.equal(browserBounds(null), null);
  assert.deepEqual(browserBounds({ x: 10, y: 20, width: 800, height: 600 }), { x: 10, y: 20, width: 800, height: 600 });
  for (const value of [undefined, [], {}, { x: -1, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: NaN, height: 10 }, { x: 0, y: 0, width: 1.5, height: 10 }, { x: 0, y: 0, width: 100000, height: 10 }, { x: 0, y: 0, width: 10, height: 10, extra: true }]) assert.throws(() => browserBounds(value));
});
test('download publication validates PDF bytes and never overwrites originals or managed files', () => {
  const root = mkdtempSync(join(tmpdir(), 'qidu-browser-test-'));
  try {
    const managed = join(root, 'library'); mkdirSync(managed);
    const source = join(root, 'download.pdf'), original = join(root, 'original.pdf');
    writeFileSync(source, '%PDF-1.7\nnew content'); writeFileSync(original, '%PDF-1.7\noriginal');
    validateBrowserPdf(source);
    assert.throws(() => saveBrowserPdf(source, original, managed));
    assert.equal(readFileSync(original, 'utf8'), '%PDF-1.7\noriginal');
    assert.throws(() => saveBrowserPdf(source, join(managed, 'new.pdf'), managed));
    assert.throws(() => saveBrowserPdf(source, join(root, 'wrong.txt'), managed));
    assert.throws(() => saveBrowserPdf(source, join(root, 'original.pdf:stream.pdf'), managed));
    const target = join(root, 'new.pdf'); saveBrowserPdf(source, target, managed);
    assert.deepEqual(readFileSync(target), readFileSync(source));
    writeFileSync(source, '<html>access denied</html>');
    assert.throws(() => validateBrowserPdf(source));
    assert.throws(() => saveBrowserPdf(source, join(root, 'fake.pdf'), managed));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('download publication refuses symlink and junction parents', () => {
  const root = mkdtempSync(join(tmpdir(), 'qidu-browser-link-'));
  try {
    const managed = join(root, 'library'); mkdirSync(managed);
    const alias = join(root, 'alias'); symlinkSync(managed, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const source = join(root, 'download.pdf'); writeFileSync(source, '%PDF-1.7\nnew');
    assert.throws(() => saveBrowserPdf(source, join(alias, 'new.pdf'), managed));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
