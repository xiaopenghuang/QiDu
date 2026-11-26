import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WatchFolderService } from '../src/main/library/watch-folder';

test('WatchFolderService persists config, validates folders, detects new PDFs, skips non-PDFs, and deduplicates processed files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qidu-watch-test-'));
  const dataDir = join(root, 'data');
  const inboxDir = join(root, 'inbox');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(inboxDir, { recursive: true });

  const importedBatches: Array<{ paths: string[]; collectionId: string | null }> = [];
  const emittedEvents: Array<{ imported: number; folderPath: string }> = [];

  const service = new WatchFolderService(dataDir, {
    stabilityMs: 25,
    pollIntervalMs: 0,
    importFiles: async (paths, collectionId) => {
      importedBatches.push({ paths: [...paths], collectionId });
      return { imported: paths.length, duplicates: 0, errors: [] };
    },
    onImported: event => {
      emittedEvents.push({ imported: event.imported, folderPath: event.folderPath });
    },
  });

  try {
    // Rejects enabling without folderPath and rejects nonexistent folder
    assert.throws(() => service.updateSettings({ enabled: true }), /请先选择/);
    assert.throws(() => service.updateSettings({ folderPath: join(root, 'does-not-exist') }), /必须是存在的普通文件夹/);

    // Configure & enable
    const cfg = service.updateSettings({ folderPath: inboxDir, collectionId: 'col-1', enabled: true });
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.collectionId, 'col-1');

    // Drop a non-PDF and a real PDF-like file
    writeFileSync(join(inboxDir, 'readme.txt'), 'not a pdf', 'utf8');
    const pdfPath = join(inboxDir, 'paper-alpha.pdf');
    writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');

    const ev1 = await service.scanNow();
    assert.ok(ev1);
    assert.equal(ev1?.imported, 1);
    assert.equal(importedBatches.length, 1);
    assert.deepEqual(importedBatches[0].paths, [pdfPath]);
    assert.equal(importedBatches[0].collectionId, 'col-1');
    assert.equal(emittedEvents.length, 1);
    assert.equal(service.settings().autoImportedCount, 1);

    // Second scan skips already-processed unchanged PDF
    const ev2 = await service.scanNow();
    assert.equal(ev2, null);
    assert.equal(importedBatches.length, 1);

    // Reloading a new service instance restores persisted settings from watch-folder.json
    const reloaded = new WatchFolderService(dataDir, {
      stabilityMs: 25,
      pollIntervalMs: 0,
      importFiles: async () => ({ imported: 0, duplicates: 0, errors: [] }),
    });
    assert.equal(reloaded.settings().enabled, true);
    assert.equal(reloaded.settings().folderPath, inboxDir);
    assert.equal(reloaded.settings().collectionId, 'col-1');
    reloaded.stop();
  } finally {
    service.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
