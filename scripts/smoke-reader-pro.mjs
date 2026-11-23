import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import { acquireNativeSlot, alive, delay, errorInfo, makeIsolation, removeIsolation, writeBootstrap } from './p2-smoke-helpers.mjs';

const rootDir = resolve('.');
const runId = 'reader-pro-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const reportDir = join(rootDir, 'reports', 'reader-pro-20261123');
const reportPath = join(reportDir, 'acceptance.json');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makeFixturePdf(pages = 6) {
  const objects = [null, '<< /Type /Catalog /Pages 2 0 R /Outlines 3 0 R >>', '', '<< /Type /Outlines /First 4 0 R /Last 4 0 R /Count 1 >>', '<< /Title (Section 1 Introduction) /Parent 3 0 R /Dest [5 0 R /Fit] >>'];
  const kids = [];
  const page6Obj = 5 + (pages - 1) * 2;
  const linkAnnotObj = 5 + pages * 2 + 2;
  for (let p = 1; p <= pages; p++) {
    const pageObj = 5 + (p - 1) * 2;
    const contentObj = pageObj + 1;
    kids.push(pageObj + ' 0 R');
    const lines = p === 1
      ? [
        'BT /F1 16 Tf 56 776 Td (Physics-informed domain adaptation framework - Page 1) Tj ET',
        // Multi-word separate Tj runs (mirrors Elsevier PDFs where every word is its own span)
        'BT /F1 11 Tf 56 736 Td (Pressure) Tj 48 0 Td (prediction) Tj 54 0 Td (can) Tj 24 0 Td (be) Tj 18 0 Td (simulated) Tj 54 0 Td (through) Tj 44 0 Td (numerical) Tj 54 0 Td (models.) Tj ET',
        'BT /F1 11 Tf 56 708 Td (Line B: Underline annotation target sentence on page 1.) Tj ET',
        'BT /F1 11 Tf 56 680 Td (Line C: Squiggly annotation target sentence on page 1.) Tj ET',
        'BT /F1 11 Tf 56 652 Td (Line D: Strikethrough annotation target sentence on page 1.) Tj ET',
        'BT /F1 11 Tf 56 624 Td (Line E: Domain adaptation search keyword needle for reader pro [1].) Tj ET',
        // Abstract block (upper right, like Elsevier) followed by whitespace gap and 2-column body below
        'BT /F1 11 Tf 210 580 Td (ABSTRACT) Tj ET',
        'BT /F1 10 Tf 210 560 Td (Abstract) Tj 42 0 Td (first) Tj 22 0 Td (sentence) Tj 46 0 Td (for) Tj 18 0 Td (drag) Tj 26 0 Td (selection) Tj 46 0 Td (check.) Tj ET',
        'BT /F1 10 Tf 210 544 Td (Abstract) Tj 42 0 Td (second) Tj 38 0 Td (line) Tj 22 0 Td (ends) Tj 28 0 Td (cleanly) Tj 38 0 Td (here.) Tj ET',
        // Two-column body below Abstract with generous vertical whitespace gap (y = 480)
        'BT /F1 11 Tf 56 480 Td (1. Introduction) Tj ET',
        'BT /F1 10 Tf 56 460 Td (Left column body text must not be selected when dragging Abstract.) Tj ET',
        'BT /F1 10 Tf 320 480 Td (Right column body text must stay unselected too.) Tj ET',
      ].join('\n')
      : p === pages
        ? [
          'BT /F1 18 Tf 56 760 Td (References - Page ' + p + ') Tj ET',
          'BT /F1 11 Tf 56 320 Td ([1] Gou L. et al. Hybrid deep learning for wellhead pressure forecasting, 2025.) Tj ET',
        ].join('\n')
        : [
          'BT /F1 18 Tf 56 760 Td (Physics-informed domain adaptation framework - Page ' + p + ') Tj',
          '/F1 12 Tf 0 -36 Td (Line A: Selectable highlight evidence for floating popover verification.) Tj',
          '0 -28 Td (Line B: Underline annotation target sentence on page ' + p + '.) Tj',
          '0 -28 Td (Line C: Squiggly annotation target sentence on page ' + p + '.) Tj',
          '0 -28 Td (Line D: Strikethrough annotation target sentence on page ' + p + '.) Tj',
          '0 -28 Td (Line E: Domain adaptation search keyword needle for reader pro.) Tj ET',
        ].join('\n');
    const annotsEntry = p === 1 ? ' /Annots [' + linkAnnotObj + ' 0 R]' : '';
    objects[pageObj] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ' + (5 + pages * 2) + ' 0 R >> >> /Contents ' + contentObj + ' 0 R' + annotsEntry + ' >>';
    objects[contentObj] = '<< /Length ' + Buffer.byteLength(lines) + ' >>\nstream\n' + lines + '\nendstream';
  }
  objects[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + pages + ' >>';
  const fontObj = 5 + pages * 2;
  const infoObj = fontObj + 1;
  objects[fontObj] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[infoObj] = '<< /Title (Physics-informed domain adaptation framework) /Author (M. Kavianpour; P. Kavianpour) >>';
  objects[linkAnnotObj] = '<< /Type /Annot /Subtype /Link /Rect [370 618 420 638] /Border [0 0 0] /Dest [' + page6Obj + ' 0 R /XYZ 56 320 null] >>';
  let pdf = '%PDF-1.7\n';
  const offsets = [0];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(pdf);
    pdf += i + ' 0 obj\n' + objects[i] + '\nendobj\n';
  }
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n';
  for (const off of offsets.slice(1)) pdf += String(off).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(pdf + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info ' + infoObj + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n', 'latin1');
}

const report = { passed: false, runId, startedAt: new Date().toISOString(), checks: [], screenshots: [], pageErrors: [], consoleErrors: [], error: null };
let slot; let isolation; let app; let page; let observedPids = [];

async function launch(bootstrap, dataDir, chromiumDir) {
  const env = { ...process.env, QIDU_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [bootstrap, '--user-data-dir=' + chromiumDir], env, timeout: 60000 });
  const child = app.process();
  if (child.pid) observedPids.push(child.pid);
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1360, height: 860 });
  page.on('pageerror', err => report.pageErrors.push(errorInfo(err)));
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()); });
  const pids = await app.evaluate(({ app }) => app.getAppMetrics().map(m => m.pid));
  observedPids = [...new Set([...observedPids, ...pids])];
}

async function stopApp() {
  if (!app) return;
  const closing = app;
  const pids = await closing.evaluate(({ app }) => app.getAppMetrics().map(m => m.pid)).catch(() => []);
  observedPids = [...new Set([...observedPids, ...pids])];
  await closing.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => { });
  await closing.close().catch(() => { });
  app = undefined; page = undefined;
  for (let i = 0; i < 60 && observedPids.some(alive); i++) await delay(100);
}

async function selectLine(textFragment) {
  const span = page.locator('[data-annotation-page="1"] .textLayer span').filter({ hasText: textFragment }).first();
  await expect(span).toBeVisible({ timeout: 20000 });
  await span.evaluate(el => {
    const layer = el.closest('.textLayer');
    layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    document.dispatchEvent(new Event('selectionchange'));
  });
}

await mkdir(reportDir, { recursive: true });
try {
  slot = await acquireNativeSlot(runId);
  isolation = await makeIsolation(runId);
  const bootstrap = await writeBootstrap(isolation.root, join(rootDir, 'dist', 'main', 'index.cjs'));
  const pdfPath = join(isolation.root, 'domain-adaptation.pdf');
  const pdfBytes = makeFixturePdf(6);
  const pdfHash = sha256(pdfBytes);
  await writeFile(pdfPath, pdfBytes, { flag: 'wx' });

  await launch(bootstrap, isolation.dataDir, isolation.chromiumDir);
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, [pdfPath]);
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers.filter(p => p.pageCount === 6).length, { timeout: 30000 }).toBe(1);
  const closeImport = page.getByRole('button', { name: '关闭导入报告', exact: true });
  if (await closeImport.isVisible()) await closeImport.click();

  // 0. Library UI polish: differentiated nav icons, sort, density toggle, quick star, Ctrl+K search shortcut
  await expect(page.getByLabel('排序文献', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '紧凑视图', exact: true })).toBeVisible();
  await page.locator('.paper-star-btn').first().click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).papers[0].starred).toBe(true);
  await page.keyboard.press('Control+k');
  await expect(page.getByLabel('检索文献、笔记和批注', { exact: true })).toBeFocused();
  await page.locator('.paper-row').first().focus();
  const shot0 = join(reportDir, '00-polished-library-workspace.png');
  await page.screenshot({ path: shot0 });
  report.screenshots.push(shot0);
  await page.getByRole('button', { name: '紧凑视图', exact: true }).click();
  await expect(page.locator('.paper-list')).toHaveClass(/is-compact/);
  await page.getByRole('button', { name: '舒适视图', exact: true }).click();
  report.checks.push('library-sort-density-quick-star-and-ctrl-k');

  await page.locator('.paper-row').first().getByRole('button', { name: '阅读', exact: true }).click();
  await expect(page.locator('[data-annotation-page="1"] .textLayer span').first()).toBeVisible({ timeout: 30000 });

  // 1. Modern chrome: pinned Home tab aligned with document tab, compact + button, expandable annotation ribbon
  const homeBtn = page.getByRole('button', { name: '首页（文献库）', exact: true });
  await expect(homeBtn).toBeVisible();
  await expect(page.locator('.reader-header h2')).toHaveCount(0);
  const alignment = await page.evaluate(() => {
    const home = document.querySelector('.reader-home-tab')?.getBoundingClientRect();
    const tab = document.querySelector('.reader-document-tab-shell.is-active > [role="tab"]')?.getBoundingClientRect();
    const plus = document.querySelector('.reader-library-toggle')?.getBoundingClientRect();
    if (!home || !tab || !plus) return null;
    const homeMid = home.top + home.height / 2;
    const tabMid = tab.top + tab.height / 2;
    const plusMid = plus.top + plus.height / 2;
    return { homeHeight: home.height, tabHeight: tab.height, homeMid, tabMid, plusMid, diffHomeTab: Math.abs(homeMid - tabMid), diffPlusTab: Math.abs(plusMid - tabMid) };
  });
  assert.ok(alignment && alignment.diffHomeTab <= 1.5 && alignment.diffPlusTab <= 1.5, 'Top bar alignment off: ' + JSON.stringify(alignment));
  await page.getByRole('button', { name: '注释工具栏', exact: true }).click();
  await expect(page.getByRole('toolbar', { name: '注释样式快捷栏', exact: true })).toBeVisible();
  const shot1 = join(reportDir, '01-modern-chrome-and-ribbon.png');
  await page.screenshot({ path: shot1 });
  report.screenshots.push(shot1);
  report.checks.push('modern-tab-bar-alignment-and-annotation-ribbon');

  // 2. Selection popover stays quiet (no sidebar auto-open), dismisses on outside click & Escape,
  // merges multi-word line into 1 smooth strip without blue selection outline, and guards 2-column whitespace drag!
  const popover = page.getByRole('toolbar', { name: '选区快捷工具栏', exact: true });
  await selectLine('Line B:');
  await expect(popover).toBeVisible();
  // Sidebar must NOT auto-open on plain text selection
  await expect(page.getByRole('button', { name: '阅读批注', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.reader-side-panel')).toBeHidden();
  // Clicking blank area of PDF page must immediately dismiss the floating popover
  const vpBox0 = await page.locator('.reader-viewport').boundingBox();
  assert.ok(vpBox0);
  await page.mouse.click(vpBox0.x + vpBox0.width - 30, vpBox0.y + 40);
  await expect(popover).toHaveCount(0);

  // Select multi-word line ("Pressure prediction can be simulated through numerical models.")
  await page.locator('[data-annotation-page="1"] .textLayer').evaluate(layer => {
    const spans = [...layer.querySelectorAll('span')];
    const startSpan = spans.find(s => s.textContent?.includes('Pressure'));
    const endSpan = spans.find(s => s.textContent?.includes('models.'));
    if (!startSpan?.firstChild || !endSpan?.firstChild) throw new Error('Multi-word spans missing');
    layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    const range = document.createRange();
    range.setStart(startSpan.firstChild, 0);
    range.setEnd(endSpan.firstChild, endSpan.textContent.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(popover).toBeVisible();
  const shot2 = join(reportDir, '02-selection-floating-popover.png');
  await page.screenshot({ path: shot2 });
  report.screenshots.push(shot2);
  await popover.getByRole('button', { name: '一键松绿高亮', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).annotations.length).toBe(1);
  await expect(popover).toHaveCount(0);
  const firstAnn = (await page.evaluate(() => window.qidu.snapshot())).annotations[0];
  assert.equal(firstAnn.rects.length, 1, 'Multi-word single line must merge into 1 clean strip, got ' + firstAnn.rects.length);
  await expect(page.locator('.reader-mark.is-selected')).toHaveCount(0);

  // Real mouse drag across Abstract into whitespace gap below Abstract: must NOT select "1. Introduction" or Right column!
  await page.locator('[data-annotation-page="1"] .textLayer .endOfContent').waitFor({ state: 'attached' });
  await page.locator('.reader-viewport').evaluate(el => { el.scrollTop = 260; });
  await delay(120);
  const dragPts = await page.locator('[data-annotation-page="1"] .textLayer').evaluate(layer => {
    const spans = [...layer.querySelectorAll('span')];
    const first = spans.find(s => s.textContent?.includes('Abstract'));
    const last = spans.find(s => s.textContent?.includes('here.'));
    const intro = spans.find(s => s.textContent?.includes('1. Introduction'));
    const vp = layer.closest('.reader-viewport')?.getBoundingClientRect();
    if (!first || !last || !intro || !vp) throw new Error('Abstract / Introduction spans missing');
    const r1 = first.getBoundingClientRect();
    const r2 = last.getBoundingClientRect();
    const r3 = intro.getBoundingClientRect();
    return {
      start: { x: r1.left + 2, y: r1.top + r1.height / 2 },
      // Intentionally drag into the blank gap halfway between Abstract and 1. Introduction!
      end: { x: r2.right + 12, y: Math.min(vp.bottom - 20, (r2.bottom + r3.top) / 2) },
    };
  });
  await page.mouse.move(dragPts.start.x, dragPts.start.y);
  await page.mouse.down();
  await page.mouse.move(dragPts.end.x, dragPts.end.y, { steps: 18 });
  await page.mouse.up();
  await expect(popover).toBeVisible();
  const draggedQuote = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  assert.ok(draggedQuote.includes('Abstract'), 'Abstract text should be selected: ' + draggedQuote);
  assert.ok(!draggedQuote.includes('Introduction') && !draggedQuote.includes('Right column'), 'Whitespace drag must not jump into Introduction/Right column, got: ' + draggedQuote);
  // Press Escape to dismiss popover cleanly, then scroll back to top
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await page.locator('.reader-viewport').evaluate(el => { el.scrollTop = 0; });
  await delay(120);

  await selectLine('Line B:');
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: '下划线标注', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).annotations.length).toBe(2);

  await selectLine('Line C:');
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: '波浪线标注', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).annotations.length).toBe(3);

  await selectLine('Line D:');
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: '快捷评论', exact: true }).click();
  await popover.getByLabel('快捷评论输入', { exact: true }).fill('Key ablation result to cite in section 3');
  await popover.getByLabel('快捷评论样式', { exact: true }).selectOption('strikethrough');
  await popover.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).annotations.length).toBe(4);
  // Sticky comment pin must appear on page for commented annotation
  await expect(page.locator('[data-annotation-comment-pin]')).toHaveCount(1);
  report.checks.push('quiet-popover-dismiss-line-merge-multicolumn-and-comment-pin');

  // 2b. Page jump history (Alt+Left/Right + toolbar buttons), Ctrl+wheel zoom, and shortcuts cheat sheet
  const pageInput = page.getByLabel('页码，输入后按回车跳转', { exact: true });
  await pageInput.fill('4');
  await pageInput.press('Enter');
  await expect(pageInput).toHaveValue('4');
  await page.getByRole('button', { name: '后退到上一个阅读位置', exact: true }).click();
  await expect(pageInput).toHaveValue('1');
  await page.getByRole('button', { name: '前进到下一个阅读位置', exact: true }).click();
  await expect(pageInput).toHaveValue('4');
  await page.getByRole('button', { name: '后退到上一个阅读位置', exact: true }).click();
  await expect(pageInput).toHaveValue('1');
  await page.getByRole('button', { name: '阅读快捷键说明', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '阅读快捷键说明', exact: true })).toBeVisible();
  const shotShortcuts = join(reportDir, '06-reader-shortcuts-and-comment-pin.png');
  await page.screenshot({ path: shotShortcuts });
  report.screenshots.push(shotShortcuts);
  await page.getByRole('button', { name: '关闭快捷键说明', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '阅读快捷键说明', exact: true })).toHaveCount(0);

  // 2c. Click embedded PDF citation Link annotation [1] -> jumps to Page 6 reference target & Alt+Left returns to Page 1!
  const page1Stage = page.locator('[data-annotation-page="1"]');
  await expect(page1Stage).toHaveAttribute('data-pdf-link-count', '1');
  const stageBox = await page1Stage.boundingBox();
  assert.ok(stageBox);
  // Link rect is [370 618 420 638] on [0 0 595 842] => center x = 395/595, y = (842 - 628)/842
  await page.mouse.click(stageBox.x + (395 / 595) * stageBox.width, stageBox.y + ((842 - 628) / 842) * stageBox.height);
  await expect(pageInput).toHaveValue('6', { timeout: 10000 });
  await expect(page.locator('.reader-toast')).toContainText('已跳转至第 6 页');
  await page.getByRole('button', { name: '后退到上一个阅读位置', exact: true }).click();
  await expect(pageInput).toHaveValue('1', { timeout: 10000 });

  // 2d. Dual-track selection translation (stubbed DeepL in main process via net.fetch + floating translation card)
  await app.evaluate(({ net }) => {
    const origFetch = net.fetch.bind(net);
    globalThis.__origNetFetchForSmoke = net.fetch;
    net.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('api-free.deepl.com/v2/translate')) {
        return new Response(JSON.stringify({
          translations: [{ text: '用于专业阅读器验证的域适应检索关键词示例 [1]。' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(input, init);
    };
  });
  await page.evaluate(async () => {
    await window.qidu.updateTranslationSettings({
      defaultProvider: 'deepl',
      provider: 'deepl',
      config: { apiKey: 'smoke-test-deepl-key:fx' },
    });
  });
  await selectLine('Line E:');
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: '翻译选中文本', exact: true }).click();
  const translateRegion = page.getByRole('region', { name: '划词翻译结果', exact: true });
  await expect(translateRegion).toBeVisible();
  await expect(translateRegion).toContainText('用于专业阅读器验证的域适应检索关键词示例 [1]。', { timeout: 10000 });
  const shotTranslate = join(reportDir, '08-selection-translation-popover.png');
  await page.screenshot({ path: shotTranslate });
  report.screenshots.push(shotTranslate);
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await app.evaluate(({ net }) => {
    if (globalThis.__origNetFetchForSmoke) {
      net.fetch = globalThis.__origNetFetchForSmoke;
      delete globalThis.__origNetFetchForSmoke;
    }
  });
  report.checks.push('page-jump-history-pdf-citation-link-translation-and-shortcuts');

  // 3. Area box drag annotation + direct click existing annotation quick bubble (recolor) + polished confirm dialog screenshot
  await page.locator('[data-annotation-comment-pin]').first().click();
  const commentBubble = page.getByRole('dialog', { name: '批注快捷操作', exact: true });
  await expect(commentBubble).toBeVisible();
  await commentBubble.getByRole('button', { name: '快捷删除批注', exact: true }).click();
  const confirmModal = page.locator('dialog.qidu-confirm');
  await expect(confirmModal).toBeVisible();
  const shotConfirm = join(reportDir, '07-polished-confirm-dialog.png');
  await page.screenshot({ path: shotConfirm });
  report.screenshots.push(shotConfirm);
  await confirmModal.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirmModal).toHaveCount(0);

  await page.getByRole('button', { name: '区域框选批注', exact: true }).click();
  const pageBox = await page.locator('[data-annotation-page="1"]').boundingBox();
  const vpBox = await page.locator('.reader-viewport').boundingBox();
  assert.ok(pageBox && vpBox);
  const dragX1 = pageBox.x + 120;
  const dragX2 = pageBox.x + 480;
  const dragY1 = vpBox.y + 520;
  const dragY2 = vpBox.y + 600;
  await page.mouse.move(dragX1, dragY1);
  await page.mouse.down();
  await page.mouse.move(dragX2, dragY2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).annotations.length).toBe(5);
  const bubble = page.getByRole('dialog', { name: '批注快捷操作', exact: true });
  await expect(bubble).toBeVisible();
  await bubble.getByRole('button', { name: '改为松绿', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).annotations.find(a => a.style === 'area')?.color).toBe('green');
  await expect(bubble.getByRole('button', { name: '改为松绿', exact: true })).toHaveClass(/is-current/);
  const shot3 = join(reportDir, '03-rich-annotation-styles.png');
  await page.screenshot({ path: shot3 });
  report.screenshots.push(shot3);
  await page.getByRole('button', { name: '文本选择工具', exact: true }).click();
  report.checks.push('area-box-annotation-and-direct-bubble-recolor');

  // 4. Left thumbnails sidebar + right-click context menu on page
  await page.getByRole('button', { name: '页面缩略图', exact: true }).click();
  await expect(page.getByRole('list', { name: '页面缩略图', exact: true })).toBeVisible();
  await expect(page.locator('.reader-thumb-item')).toHaveCount(6);
  await page.mouse.click(vpBox.x + vpBox.width * 0.72, vpBox.y + 320, { button: 'right' });
  const ctx = page.getByRole('menu', { name: '阅读器右键菜单', exact: true });
  await expect(ctx).toBeVisible();
  const shot4 = join(reportDir, '04-context-menu-and-thumbnails.png');
  await page.screenshot({ path: shot4 });
  report.screenshots.push(shot4);
  await page.keyboard.press('Escape');
  await expect(ctx).toHaveCount(0);
  report.checks.push('thumbnails-sidebar-and-right-click-context-menu');

  // 5. Two-page spread + rotation + sepia reading theme + excerpt to note + in-pdf search from selection
  await page.getByRole('button', { name: '关闭文献目录', exact: true }).click();
  await page.getByLabel('阅读模式', { exact: true }).selectOption('two-page');
  await expect(page.locator('.reader-spread .reader-page')).toHaveCount(2);
  await page.getByRole('button', { name: '切换背景：暖纸黄', exact: true }).click();
  await expect(page.locator('.qidu-reader')).toHaveAttribute('data-reader-theme', 'sepia');
  const shot5 = join(reportDir, '05-two-page-sepia-theme.png');
  await page.screenshot({ path: shot5 });
  report.screenshots.push(shot5);
  await page.getByRole('button', { name: '顺时针旋转 90 度', exact: true }).click();
  await expect(page.locator('.reader-footer')).toContainText('90°');
  await page.getByRole('button', { name: '逆时针旋转 90 度', exact: true }).click();
  await page.getByRole('button', { name: '切换背景：清爽白', exact: true }).click();
  await page.getByLabel('阅读模式', { exact: true }).selectOption('continuous');
  await selectLine('Line E:');
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: '摘录到论文笔记', exact: true }).click();
  await expect(page.locator('.reader-notes textarea')).toContainText('Line E:');
  await page.locator('.reader-notes').getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.qidu.snapshot())).notes.length).toBe(1);
  report.checks.push('two-page-spread-rotation-theme-and-note-excerpt');

  // 6. Restart persistence & source immutability
  await stopApp();
  await launch(bootstrap, isolation.dataDir, isolation.chromiumDir);
  const after = await page.evaluate(() => window.qidu.snapshot());
  assert.equal(after.annotations.length, 5);
  assert.deepEqual(after.annotations.map(a => a.style ?? 'highlight').sort(), ['area', 'highlight', 'squiggly', 'strikethrough', 'underline']);
  assert.equal(after.notes.length, 1);
  assert.equal(sha256(await readFile(pdfPath)), pdfHash);
  report.checks.push('restart-persistence-and-source-immutability');

  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  report.passed = true;
} catch (error) {
  report.error = errorInfo(error);
  process.exitCode = 1;
} finally {
  await stopApp();
  if (isolation) await removeIsolation(isolation).catch(() => { });
  if (slot) await slot.release().catch(() => { });
  report.finishedAt = new Date().toISOString();
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, checks: report.checks, screenshots: report.screenshots, error: report.error }, null, 2));
}
