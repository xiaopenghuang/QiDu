import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertSafePublicHttpUrl,
  downloadOpenAccessPdfBytes,
  fetchWebpageContent,
  htmlToCleanText,
  parseArxivAtomXml,
  parseBingRssItems,
  parseDuckDuckGoHtmlItems,
  safePublicFetch,
  searchArxivPapers,
  searchWebPages,
} from '../src/main/agent/web';
import { ResearchAgentService } from '../src/main/agent/harness';
import type { AgentLibraryPort } from '../src/main/agent/tools';
import type { AgentStreamEvent, LibrarySnapshot, Paper } from '../src/shared/contracts';

test('assertSafePublicHttpUrl blocks SSRF local/private targets and non-http protocols', () => {
  assert.equal(assertSafePublicHttpUrl('https://arxiv.org/abs/2401.12345').hostname, 'arxiv.org');
  assert.equal(assertSafePublicHttpUrl('http://example.com/docs').hostname, 'example.com');

  const blocked = [
    'http://localhost:8080/admin',
    'http://127.0.0.1/secret',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/internal',
    'http://192.168.1.1/router',
    'http://172.16.0.1/corp',
    'http://[::1]:3000/',
    'http://[::ffff:127.0.0.1]/',
    'file:///C:/Windows/win.ini',
    'ftp://example.com/file.pdf',
    'https://user:pass@example.com/',
  ];
  for (const url of blocked) {
    assert.throws(() => assertSafePublicHttpUrl(url), /拒绝|禁止|无效|仅允许/);
  }
});

test('safePublicFetch rejects open redirects pointing to localhost', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9999/secret' } });

  await assert.rejects(
    () => safePublicFetch('https://example.com/jump', { fetchImpl }),
    /禁止联网工具访问内网或本机地址/,
  );
});

test('parseBingRssItems and parseDuckDuckGoHtmlItems extract clean search hits', () => {
  const bingXml = `<?xml version="1.0" encoding="utf-8"?>
    <rss><channel>
      <item>
        <title><![CDATA[ECformer Official PyTorch Repo &amp; Benchmarks]]></title>
        <link>https://github.com/researcher/ecformer</link>
        <description>Official implementation of Enhanced Cross-Dimensional Transformer.</description>
      </item>
      <item>
        <title>Blocked Local Item</title>
        <link>http://127.0.0.1/bad</link>
        <description>Should be skipped</description>
      </item>
    </channel></rss>`;
  const bingHits = parseBingRssItems(bingXml, 5);
  assert.equal(bingHits.length, 1);
  assert.equal(bingHits[0].title, 'ECformer Official PyTorch Repo & Benchmarks');
  assert.equal(bingHits[0].url, 'https://github.com/researcher/ecformer');

  const ddgHtml = `
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fpytorch.org%2Fdocs%2Fstable%2Fnn.html">PyTorch torch.nn Docs</a>
      <a class="result__snippet">Neural network building blocks in PyTorch.</a>
    </div>`;
  const ddgHits = parseDuckDuckGoHtmlItems(ddgHtml, 5);
  assert.equal(ddgHits.length, 1);
  assert.equal(ddgHits[0].url, 'https://pytorch.org/docs/stable/nn.html');
  assert.match(ddgHits[0].snippet, /Neural network/);
});

test('searchWebPages automatically falls back from Bing RSS to DuckDuckGo HTML', async () => {
  const seenUrls: string[] = [];
  const fetchImpl: typeof fetch = async input => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seenUrls.push(url);
    if (url.includes('bing.com')) {
      return new Response('<rss><channel></channel></rss>', { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    return new Response(
      `<div class="result"><a class="result__a" href="https://arxiv.org/abs/2501.00001">Mamba Time Series</a><div class="result__snippet">Linear-time sequence modeling.</div></div>`,
      { status: 200, headers: { 'content-type': 'text/html' } },
    );
  };

  const res = await searchWebPages('mamba time series', { fetchImpl, limit: 3 });
  assert.equal(res.engine, 'duckduckgo');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].url, 'https://arxiv.org/abs/2501.00001');
  assert.equal(seenUrls.length, 2);
});

test('fetchWebpageContent rewrites GitHub repo URLs to raw README and strips HTML noise', async () => {
  const seenUrls: string[] = [];
  const fetchImpl: typeof fetch = async input => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seenUrls.push(url);
    if (url === 'https://raw.githubusercontent.com/qidu-lab/ecformer/HEAD/README.md') {
      return new Response('# ECformer\n\nRun `python train.py --wells 5` to reproduce Table 2.', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    return new Response(
      `<!doctype html><html><head><title>Fracturing Guide</title><style>.x{color:red}</style></head>
       <body><nav>Menu</nav><main><h1>Overview</h1><p>Sandout pressure rises rapidly &amp; requires early warning.</p></main>
       <script>alert(1)</script><footer>Copyright</footer></body></html>`,
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    );
  };

  const gh = await fetchWebpageContent('https://github.com/qidu-lab/ecformer', { fetchImpl });
  assert.equal(gh.title, 'qidu-lab/ecformer README.md');
  assert.match(gh.content, /python train\.py --wells 5/);

  const page = await fetchWebpageContent('https://example.org/guide', { fetchImpl });
  assert.equal(page.title, 'Fracturing Guide');
  assert.match(page.content, /# Overview/);
  assert.match(page.content, /Sandout pressure rises rapidly & requires early warning/);
  assert.doesNotMatch(page.content, /alert\(1\)|Menu|Copyright/);

  const plain = htmlToCleanText('<article><h2>Step 1</h2><li>Install PyTorch</li></article>');
  assert.match(plain.text, /## Step 1/);
  assert.match(plain.text, /- Install PyTorch/);
});

test('searchArxivPapers parses Atom XML feed with pdfUrl, authors, category, and DOI', async () => {
  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <opensearch:totalResults>42</opensearch:totalResults>
    <entry>
      <id>http://arxiv.org/abs/2503.12345v2</id>
      <published>2025-03-18T10:00:00Z</published>
      <title>Physics-Guided
        Mamba for Hydraulic Fracturing</title>
      <summary>We propose a physics-guided state space model for real-time pressure forecasting.</summary>
      <author><name>Wei Zhang</name></author>
      <author><name>Ming Li</name></author>
      <arxiv:primary_category term="cs.LG" />
      <arxiv:doi>10.48550/arXiv.2503.12345</arxiv:doi>
    </entry>
  </feed>`;

  const parsed = parseArxivAtomXml(atomXml, 5);
  assert.equal(parsed.total, 42);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].arxivId, '2503.12345v2');
  assert.equal(parsed.items[0].title, 'Physics-Guided Mamba for Hydraulic Fracturing');
  assert.equal(parsed.items[0].authors, 'Wei Zhang; Ming Li');
  assert.equal(parsed.items[0].year, 2025);
  assert.equal(parsed.items[0].category, 'cs.LG');
  assert.equal(parsed.items[0].pdfUrl, 'https://arxiv.org/pdf/2503.12345v2.pdf');

  const live = await searchArxivPapers('hydraulic fracturing mamba', {
    fetchImpl: async () => new Response(atomXml, { status: 200, headers: { 'content-type': 'application/atom+xml' } }),
  });
  assert.equal(live.items[0].doi, '10.48550/arXiv.2503.12345');
});

test('downloadOpenAccessPdfBytes auto-converts arxiv abs URLs and validates %PDF- header', async () => {
  const requested: string[] = [];
  const pdfBytes = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
  const ok = await downloadOpenAccessPdfBytes('https://arxiv.org/abs/2503.12345', {
    titleHint: 'Physics Guided Mamba',
    fetchImpl: async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requested.push(url);
      return new Response(pdfBytes, { status: 200, headers: { 'content-type': 'application/pdf' } });
    },
  });
  assert.equal(requested[0], 'https://arxiv.org/pdf/2503.12345.pdf');
  assert.equal(ok.suggestedFilename, 'Physics Guided Mamba.pdf');
  assert.equal(ok.bytes.byteLength, pdfBytes.byteLength);

  await assert.rejects(
    () => downloadOpenAccessPdfBytes('https://example.org/paywall.pdf', {
      fetchImpl: async () => new Response('<html>Sign in to institutional access</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    }),
    /不是有效的 PDF 文件/,
  );
});

test('ResearchAgentService runs arXiv search, web_search, fetch_webpage, and approved download_open_access_pdf end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qidu-agent-web-e2e-'));
  const importedPapers: Paper[] = [];
  const importedFiles: Array<{ filename: string; size: number }> = [];

  const library: AgentLibraryPort = {
    snapshot(): LibrarySnapshot {
      return {
        papers: importedPapers,
        collections: [{ id: 'col-1', name: '压裂预测' }],
        notes: [],
        annotations: [],
        topicNotes: [],
        trash: [],
        textIndexes: [],
      };
    },
    searchFullText: () => [],
    getIndexedPages: () => [],
    readPdf: () => new Uint8Array(),
    saveNote: (paperId) => ({ id: 'n-1', paperId }),
    saveTopicNote: (collectionId) => ({ id: 't-1', collectionId }),
    updatePaper: () => undefined,
    async importPdfFile(filePath, collectionId) {
      const bytes = readFileSync(filePath);
      importedFiles.push({ filename: filePath, size: bytes.byteLength });
      const paper: Paper = {
        id: 'paper-oa-1',
        title: 'Physics-Guided Mamba',
        bibliographicTitle: 'Physics-Guided Mamba',
        authors: 'Wei Zhang',
        year: 2025,
        venue: 'arXiv',
        doi: '',
        tags: [],
        collectionId: collectionId ?? null,
        starred: false,
        status: 'unread',
        filename: 'Physics-Guided Mamba.pdf',
        sha256: 'b'.repeat(64),
        addedAt: '2026-11-26T00:00:00.000Z',
        updatedAt: '2026-11-26T00:00:00.000Z',
        pageCount: 10,
        lastPage: 1,
      };
      importedPapers.push(paper);
      return { imported: 1, duplicates: 0, paperIds: [paper.id], errors: [] };
    },
  };

  let llmRound = 0;
  let approvalRequested = false;
  let onDone: ((event: Extract<AgentStreamEvent, { type: 'run_finished' }>) => void) | null = null;
  const service = new ResearchAgentService(dir, {
    library,
    getAiCredentials: async () => ({ baseUrl: 'https://relay.example.com/v1', model: 'gpt-5', apiKey: 'sk-web' }),
    vault: {
      available: async () => true,
      encrypt: async v => Buffer.from('enc:' + v, 'utf8'),
      decrypt: async b => Buffer.from(b).toString('utf8').replace(/^enc:/, ''),
    },
    emit: event => {
      if (event.type === 'tool_approval_required') {
        approvalRequested = true;
        service.resolveApproval({ runId: event.runId, approvalId: event.approval.approvalId, approved: true });
      }
      if (event.type === 'run_finished') onDone?.(event);
    },
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('export.arxiv.org')) {
        return new Response(
          `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2503.12345</id><published>2025-03-18</published><title>Physics-Guided Mamba</title><summary>Abstract text.</summary><author><name>Wei Zhang</name></author></entry></feed>`,
          { status: 200, headers: { 'content-type': 'application/atom+xml' } },
        );
      }
      if (url === 'https://arxiv.org/pdf/2503.12345.pdf') {
        return new Response(new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      // LLM endpoint
      llmRound++;
      if (llmRound === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-arxiv',
                type: 'function',
                function: {
                  name: 'search_online_literature',
                  arguments: JSON.stringify({ query: 'Physics-Guided Mamba', source: 'arxiv', limit: 3 }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (llmRound === 2) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'tc-dl',
                type: 'function',
                function: {
                  name: 'download_open_access_pdf',
                  arguments: JSON.stringify({
                    pdfUrl: 'https://arxiv.org/pdf/2503.12345.pdf',
                    title: 'Physics-Guided Mamba',
                    collectionId: 'col-1',
                  }),
                },
              }],
            },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '已从 arXiv 检索并下载导入《Physics-Guided Mamba》。' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  try {
    // Even in workspace_auto, downloading external binary PDF asks user approval explicitly
    await service.updateSettings({ writePolicy: 'workspace_auto', allowOnlineSearch: true });
    const doneP = new Promise<Extract<AgentStreamEvent, { type: 'run_finished' }>>(resolve => { onDone = resolve; });
    await service.startRun({ scope: { kind: 'library' }, message: '去 arXiv 搜一下 Physics-Guided Mamba 并下载入库' });
    const finished = await doneP;

    assert.equal(approvalRequested, true);
    assert.equal(finished.mutatedLibrary, true);
    assert.equal(importedFiles.length, 1);
    assert.equal(importedPapers.length, 1);
    assert.equal(importedPapers[0].collectionId, 'col-1');
    assert.equal(finished.message.toolCalls?.length, 2);
    assert.equal(finished.message.toolCalls?.[0].status, 'done');
    assert.equal(finished.message.toolCalls?.[1].status, 'done');
  } finally {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
