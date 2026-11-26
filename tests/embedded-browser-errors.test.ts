import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { browserLoadError, blockedBrowserNavigation } from '../src/main/browser/embedded-browser-errors';
import { browserNavigationAddress } from '../src/renderer/features/library/browser-input-state';
test('DNS and proxy failures remain actionable while superseded navigations are silent', () => {
  assert.match(browserLoadError(-105)!, /DNS.*-105/);
  assert.match(browserLoadError(-130)!, /代理/);
  assert.equal(browserLoadError(-3), null);
  assert.match(browserLoadError(-202)!, /证书/);
});
test('blocked navigation reports destination origin without credentials or query', () => {
  const message = blockedBrowserNavigation('https://example.org/login?token=PRIVATE', true);
  assert.ok(message.includes('内嵌页面') && message.includes('https://example.org'));
  assert.ok(!message.includes('PRIVATE'));
  assert.ok(!blockedBrowserNavigation('https://user:password@example.org/').includes('password'));
});
test('address entry defaults to HTTPS, supports ordinary HTTP and rejects local execution and plain text', () => {
  assert.equal(browserNavigationAddress(' arxiv.org/search/?query=attention '), 'https://arxiv.org/search/?query=attention');
  assert.equal(browserNavigationAddress('http://journal.example.edu:8080/paper'), 'http://journal.example.edu:8080/paper');
  for (const value of ['two words', 'javascript:alert(1)', 'file:///C:/a.pdf', 'https://user:secret@arxiv.org/']) assert.throws(() => browserNavigationAddress(value));
});
