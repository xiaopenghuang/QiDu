import { _electron } from '@playwright/test';
import electronPath from 'electron';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [fileURLToPath(new URL('./electron-main.cjs', import.meta.url))], env, timeout: 30000 });
  const verified = await app.evaluate(async () => await globalThis.metadataCheck);
  assert.equal(verified.error, undefined, verified.error);
  assert.equal(verified.processType, 'browser');
  assert.equal(verified.result.metadata.title, 'Electron Main Metadata Verification');
  assert.equal(verified.result.metadata.authors, 'Alice Smith');
  assert.equal(verified.result.pageCount, 1);
  assert.equal(verified.result.metadata.year, null);
  assert.equal(verified.preserved, true);
  console.log(JSON.stringify({ passed: true, ...verified }));
} finally { await app?.close(); }
