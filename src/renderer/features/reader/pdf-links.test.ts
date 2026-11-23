import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPageLinks, hitTestPageLink, parseSafeExternalUrl, resolvePdfDestination, type PdfDestinationDocument, type PdfViewportLike } from './pdf-links';

const standardViewport: PdfViewportLike = {
  width: 600,
  height: 800,
  convertToViewportPoint(x: number, y: number) {
    // Standard PDF bottom-left origin -> viewport top-left origin.
    return [x, 800 - y];
  },
};

test('parseSafeExternalUrl allows http, https, mailto and rejects dangerous schemes', () => {
  assert.equal(parseSafeExternalUrl('https://doi.org/10.1016/j.ress.2025.111309'), 'https://doi.org/10.1016/j.ress.2025.111309');
  assert.equal(parseSafeExternalUrl('http://example.com/paper'), 'http://example.com/paper');
  assert.equal(parseSafeExternalUrl('mailto:minchao@swpu.edu.cn'), 'mailto:minchao@swpu.edu.cn');
  assert.equal(parseSafeExternalUrl('javascript:alert(1)'), null);
  assert.equal(parseSafeExternalUrl('file:///C:/Windows/System32'), null);
  assert.equal(parseSafeExternalUrl('data:text/html,<h1>x</h1>'), null);
  assert.equal(parseSafeExternalUrl('   '), null);
});

test('extractPageLinks parses internal destinations, quadPoints, named actions and external URLs', () => {
  const links = extractPageLinks([
    { subtype: 'Text', rect: [10, 10, 30, 30] },
    { id: 'cite-1', subtype: 'Link', rect: [120, 600, 180, 616], dest: 'bib1' },
    {
      id: 'wrapped-link',
      subtype: 'Link',
      rect: [0, 0, 10, 10],
      quadPoints: [60, 500, 300, 500, 60, 516, 300, 516, 60, 480, 180, 480, 60, 496, 180, 496],
      url: 'https://doi.org/10.1016/j.ress.2025.111309',
    },
    { id: 'unsafe-link', subtype: 'Link', rect: [10, 10, 80, 30], url: 'javascript:evil()' },
    { id: 'next-act', subtype: 'Link', rect: [500, 40, 560, 60], action: 'NextPage' },
  ], standardViewport);

  assert.equal(links.length, 3);
  assert.equal(links[0].id, 'cite-1');
  assert.equal(links[0].kind, 'internal');
  assert.equal(links[0].dest, 'bib1');
  assert.equal(links[0].rects.length, 1);
  assert.ok(Math.abs(links[0].rects[0].x - 0.2) < 1e-6);
  assert.ok(Math.abs(links[0].rects[0].y - (800 - 616) / 800) < 1e-6);

  assert.equal(links[1].id, 'wrapped-link');
  assert.equal(links[1].kind, 'external');
  assert.equal(links[1].rects.length, 2);

  assert.equal(links[2].id, 'next-act');
  assert.equal(links[2].kind, 'action');
  assert.equal(links[2].action, 'NextPage');
});

test('hitTestPageLink matches pointer inside link rect and ignores misses', () => {
  const links = extractPageLinks([
    { id: 'bib-8', subtype: 'Link', rect: [300, 400, 330, 420], dest: 'bib8' },
  ], standardViewport);
  const stageRect = { left: 100, top: 50, width: 600, height: 800 };
  // PDF rect x=300..330 -> clientX=400..430; y=400..420 -> viewport y=380..400 -> clientY=430..450
  const hit = hitTestPageLink(links, 415, 440, stageRect);
  assert.equal(hit?.id, 'bib-8');
  assert.equal(hitTestPageLink(links, 200, 200, stageRect), null);
});

test('resolvePdfDestination resolves named XYZ destinations to exact vertical scroll progress', async () => {
  const fakePdf: PdfDestinationDocument = {
    numPages: 11,
    async getDestination(name: string) {
      if (name === 'bib25') return [{ num: 25, gen: 0 }, { name: 'XYZ' }, 56, 240, null];
      if (name === 'sec2') return [{ num: 12, gen: 0 }, { name: 'FitH' }, 720];
      if (name === 'top') return [{ num: 1, gen: 0 }, { name: 'Fit' }];
      return null;
    },
    async getPageIndex(ref: { num: number; gen: number }) {
      if (ref.num === 25) return 9; // page 10
      if (ref.num === 12) return 1; // page 2
      return 0;
    },
    async getPage() {
      return {
        getViewport() {
          return {
            width: 595,
            height: 800,
            convertToViewportPoint(x: number, y: number) {
              return [x, 800 - y];
            },
          };
        },
      };
    },
  };

  const bib25 = await resolvePdfDestination(fakePdf, 'bib25');
  assert.ok(bib25);
  assert.equal(bib25.page, 10);
  // PDF y=240 on height 800 => viewport y=560 => targetY=0.70, progress=0.62
  assert.ok(Math.abs((bib25.targetY ?? 0) - 0.7) < 1e-6);
  assert.ok(Math.abs(bib25.progress - 0.62) < 1e-6);

  const sec2 = await resolvePdfDestination(fakePdf, 'sec2');
  assert.ok(sec2);
  assert.equal(sec2.page, 2);
  // PDF y=720 => viewport y=80 => targetY=0.10, progress=0.02
  assert.ok(Math.abs((sec2.targetY ?? 0) - 0.1) < 1e-6);
  assert.ok(Math.abs(sec2.progress - 0.02) < 1e-6);

  const top = await resolvePdfDestination(fakePdf, 'top');
  assert.ok(top);
  assert.equal(top.page, 1);
  assert.equal(top.targetY, undefined);
  assert.equal(top.progress, 0);

  assert.equal(await resolvePdfDestination(fakePdf, 'missing'), null);
});
