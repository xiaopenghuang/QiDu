import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const errorInfo = error => ({ name: error?.name ?? 'Error', message: String(error?.message ?? error), stack: error?.stack });
export const delay = ms => new Promise(done => setTimeout(done, ms));
export const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; } };
export const jsonFile = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

/** Atomic Windows/native desktop slot. Never steal or delete somebody else's/stale slot. */
export async function acquireNativeSlot(runId) {
  const path = resolve(tmpdir(), 'qidu-native-smoke-slot');
  const owner = { runId, token: randomUUID(), pid: process.pid, createdAt: new Date().toISOString() };
  try { await mkdir(path); }
  catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let existing;
    try { existing = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8')); } catch { existing = 'unreadable owner'; }
    throw new Error('Native slot is already held; do not remove automatically: ' + path + ' owner=' + JSON.stringify(existing));
  }
  try { await jsonFile(join(path, 'owner.json'), owner); }
  catch (error) { await rm(path, { recursive: true, force: true }); throw error; }
  let released = false;
  return {
    path, owner,
    async release() {
      if (released) return;
      const current = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'));
      assert.deepEqual(current, owner, 'Native slot owner changed; leave it untouched');
      await rm(path, { recursive: true }); released = true;
    },
  };
}

export async function makeIsolation(runId) {
  const root = resolve(await mkdtemp(join(tmpdir(), 'qidu-p2-professional-')));
  const owner = { runId, token: randomUUID(), pid: process.pid, root };
  try {
    await jsonFile(join(root, '.p2-smoke-owner.json'), owner);
    const dataDir = join(root, 'app-data'); const chromiumDir = join(root, 'chromium'); const sourceDir = join(root, 'sources');
    await mkdir(dataDir); await mkdir(chromiumDir); await mkdir(sourceDir); await mkdir(join(root, 'exports')); await mkdir(join(root, 'backups'));
    return { root, dataDir, chromiumDir, sourceDir, owner };
  } catch (error) {
    // mkdtemp allocated this path in this invocation, including when the owner write failed.
    try {
      const actual = await realpath(root); const temp = await realpath(tmpdir()); const rel = relative(temp, actual);
      assert.ok(actual === root && rel && !isAbsolute(rel) && !rel.startsWith('..' + sep) && rel !== '..' && rel.startsWith('qidu-p2-professional-'), 'Setup rollback target mismatch');
      await rm(actual, { recursive: true });
    } catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Native isolation setup and rollback failed; retained root: ' + root); }
    throw error;
  }
}
export async function removeIsolation(isolation) {
  assert.ok(isAbsolute(isolation.root));
  const root = await realpath(isolation.root); const temp = await realpath(tmpdir()); const rel = relative(temp, root);
  assert.ok(rel && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel), 'Cleanup target must be a child of OS tmpdir');
  assert.ok(rel.startsWith('qidu-p2-professional-'), 'Cleanup prefix mismatch');
  assert.deepEqual(JSON.parse(await readFile(join(root, '.p2-smoke-owner.json'), 'utf8')), isolation.owner);
  await rm(root, { recursive: true });
  return { root, ownerVerified: true, removed: true };
}

/** Real selectable Helvetica text, outlines, four PDF highlight colors. No PDF.js substitute. */
export function fixturePdf(label, count, tiny = false) {
  assert.ok(count >= 2);
  const objects = [null, '', '']; const kids = []; const sizes = [];
  const fontId = 3 + count * 2; const infoId = fontId + 1; const outlineId = infoId + 1;
  const firstOutlineId = outlineId + 1; const secondOutlineId = outlineId + 2; const firstHighlightId = outlineId + 3;
  objects[1] = '<< /Type /Catalog /Pages 2 0 R /Outlines ' + outlineId + ' 0 R /PageMode /UseOutlines >>';
  for (let n = 1; n <= count; n++) {
    const [width, height] = tiny ? [8, 8] : [595, 842];
    const pageId = 3 + (n - 1) * 2; const contentId = pageId + 1;
    sizes.push({ page: n, width, height }); kids.push(pageId + ' 0 R');
    const annots = !tiny && n <= 2 ? ' /Annots [' + (firstHighlightId + (n - 1) * 2) + ' 0 R ' + (firstHighlightId + (n - 1) * 2 + 1) + ' 0 R]' : '';
    objects[pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' ' + height + '] /Resources << /Font << /F1 ' + fontId + ' 0 R >> >> /Contents ' + contentId + ' 0 R' + annots + ' >>';
    const lines = tiny ? [[0.2, 6.8, 'Tiny ' + n]] : [
      [38, 786, label + ' page ' + n + ' START selectable original text.'],
      [38, 754, 'Native PDF worker, drawing, preload and IPC remain production.'],
      [38, 722, 'Unique page ' + n + ' quote anchored by sha256 and rectangles.'],
      [38, 110, 'Cross-page selection ' + label + ' page ' + n + ' near bottom.'],
      [38, 78, label + ' page ' + n + ' END selectable original text.'],
    ];
    const stream = lines.map(([x, y, text]) => 'BT /F1 ' + (tiny ? 0.45 : 13) + ' Tf 1 0 0 1 ' + x + ' ' + y + ' Tm (' + text + ') Tj ET').join('\n');
    objects[contentId] = '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream';
  }
  objects[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + count + ' >>';
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[infoId] = '<< /Title (' + label + ' native P2 fixture) /Author (Qidu Acceptance) >>';
  objects[outlineId] = '<< /Type /Outlines /First ' + firstOutlineId + ' 0 R /Last ' + secondOutlineId + ' 0 R /Count 2 >>';
  objects[firstOutlineId] = '<< /Title (Chapter one page 1) /Parent ' + outlineId + ' 0 R /Next ' + secondOutlineId + ' 0 R /Dest [3 0 R /XYZ null null null] >>';
  objects[secondOutlineId] = '<< /Title (Chapter two page 2) /Parent ' + outlineId + ' 0 R /Prev ' + firstOutlineId + ' 0 R /Dest [5 0 R /XYZ null null null] >>';
  if (!tiny) {
    const colors = [[1, 1, 0], [0, 1, 0], [0, 0.5, 1], [1, 0.3, 0.7]];
    for (let i = 0; i < colors.length; i++) {
      const y = i % 2 === 0 ? 778 : 746;
      objects[firstHighlightId + i] = '<< /Type /Annot /Subtype /Highlight /Rect [38 ' + y + ' 210 ' + (y + 15) + '] /QuadPoints [38 ' + (y + 15) + ' 210 ' + (y + 15) + ' 38 ' + y + ' 210 ' + y + '] /C [' + colors[i].join(' ') + '] /Contents (Fixture color ' + i + ') /F 4 >>';
    }
  }
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  for (let id = 1; id < objects.length; id++) { assert.ok(objects[id]); offsets[id] = Buffer.byteLength(pdf); pdf += id + ' 0 obj\n' + objects[id] + '\nendobj\n'; }
  const xref = Buffer.byteLength(pdf); pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  const bytes = Buffer.from(pdf + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info ' + infoId + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
  return { bytes, sha256: sha256(bytes), sizes, pages: count, tiny, nativePdfHighlightColors: tiny ? [] : ['yellow', 'green', 'blue', 'pink'] };
}

/** Installs only a bounded MAIN fetch transport BEFORE production constructors capture fetch. */
export async function writeBootstrap(root, mainEntry) {
  const path = join(root, 'bootstrap.cjs');
  const bootstrap = [
    'globalThis.__p2Transport = { calls: [], blocked: [] };',
    'globalThis.fetch = async (input, init) => {',
    ' const url = new URL(String(input)); const log = globalThis.__p2Transport;',
    ' log.calls.push({ url: url.href, method: init?.method, credentials: init?.credentials, redirect: init?.redirect, body: init?.body === undefined ? null : String(init.body), at: new Date().toISOString() });',
    ' if (url.origin === "https://api.crossref.org" && url.pathname.startsWith("/works/")) {',
    '  const doi = decodeURIComponent(url.pathname.slice(7));',
    '  if (globalThis.__p2FetchHold) { globalThis.__p2FetchEntered = true; await new Promise(done => { globalThis.__p2FetchRelease = done; }); }',
    '  return new Response(JSON.stringify({ status: "ok", message: { DOI: doi, title: ["Deterministic isolated provider fixture"], author: [{ given: "Ada", family: "Native" }], type: "journal-article", "container-title": ["Local Test Journal"], "published-print": { "date-parts": [[2024, 1, 2]] }, volume: "3", issue: "1", page: "10-14", publisher: "Qidu fixture" } }), { status: 200, headers: { "content-type": "application/json" } });',
    ' }',
    ' if (url.origin === "https://api.crossref.org" && url.pathname === "/works") return new Response(JSON.stringify({ status: "ok", message: { items: [] } }), { headers: { "content-type": "application/json" } });',
    ' if (url.origin === "https://api.openalex.org") return new Response(JSON.stringify({ meta: { count: 0 }, results: [] }), { headers: { "content-type": "application/json" } });',
    ' log.blocked.push(url.href); throw new Error("Unexpected external URL in isolated P2 smoke: " + url.href);',
    '};',
    'require(' + JSON.stringify(resolve(mainEntry)) + ');',
  ].join('\n') + '\n';
  await writeFile(path, bootstrap); return path;
}

export function annotationAnchor(annotation) {
  const { id, paperId, sha256: hash, page, quote, rects, createdAt } = annotation;
  return { id, paperId, sha256: hash, page, quote, rects, createdAt };
}
export function assertNormalizedAnnotations(annotations, paper) {
  assert.ok(annotations.length > 0);
  for (const item of annotations) {
    assert.equal(item.paperId, paper.id); assert.equal(item.sha256, paper.sha256);
    assert.ok(Number.isInteger(item.page) && item.page >= 1 && item.page <= paper.pageCount);
    assert.ok(item.quote.trim() && item.rects.length);
    for (const rect of item.rects) {
      for (const value of Object.values(rect)) assert.ok(Number.isFinite(value));
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0);
      assert.ok(rect.x + rect.width <= 1.000001 && rect.y + rect.height <= 1.000001);
    }
  }
}

/** Snapshot actual DOM positions; caller compares complete mathematical visible range, not just count. */
export async function visibleSlotEvidence(panel, sizes, scale) {
  return panel.evaluate((element, { sizes, scale }) => {
    const viewport = element.querySelector('.reader-viewport'); const flow = element.querySelector('[data-continuous-pages]');
    if (!viewport || !flow) throw new Error('Continuous viewport is missing');
    const box = viewport.getBoundingClientRect(); const top = box.top + viewport.clientTop; const bottom = top + viewport.clientHeight;
    const flowTop = flow.getBoundingClientRect().top; const expectedVisible = []; let offset = 0;
    for (const size of sizes) {
      const height = Math.max(1, size.height * scale);
      if (flowTop + offset + height > top && flowTop + offset < bottom) expectedVisible.push(size.page);
      offset += height + 16;
    }
    const slots = [...flow.querySelectorAll('[data-pdf-page][data-page-number]')].map(slot => {
      const r = slot.getBoundingClientRect();
      return { page: Number(slot.dataset.pageNumber), top: r.top, bottom: r.bottom, height: r.height,
        visible: r.bottom > top && r.top < bottom, deferred: slot.hasAttribute('data-pdf-page-deferred'),
        ariaLabel: slot.getAttribute('aria-label'), canvas: slot.querySelectorAll('canvas').length,
        text: slot.querySelectorAll('.textLayer').length,
        textState: slot.querySelector('[data-annotation-text-state]')?.getAttribute('data-annotation-text-state'),
        deferredStatus: slot.querySelector('.reader-page-deferred')?.textContent ?? null };
    });
    return { viewportHeight: viewport.clientHeight, scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight, flowHeight: flow.style.height, flowMinHeight: flow.style.minHeight, flowTop,
      expectedVisible, actualVisible: slots.filter(slot => slot.visible).map(slot => slot.page), slots,
      canvases: flow.querySelectorAll('canvas').length, textLayers: flow.querySelectorAll('.textLayer').length };
  }, { sizes, scale });
}
