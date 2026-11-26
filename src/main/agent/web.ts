/**
 * Safe public web search, webpage reader, arXiv search, and open-access PDF downloader
 * for Qidu's Research Agent ("栖研").
 *
 * Security invariants:
 * - Only http/https public URLs are allowed (SSRF guard blocks localhost, loopback,
 *   link-local, cloud metadata 169.254.169.254, and private IPv4/IPv6 ranges).
 * - Every redirect hop is manually re-validated before following (max 4 hops).
 * - Response bodies are strictly byte-bounded and abortable via AbortSignal + timeout.
 */

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Qidu/0.1 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 18_000;
const PDF_DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_WEB_BYTES = 1_500_000;
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const MAX_REDIRECTS = 4;

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  engine: 'bing' | 'duckduckgo';
  query: string;
  items: WebSearchResultItem[];
}

export interface FetchedWebpageResult {
  url: string;
  finalUrl: string;
  title: string;
  contentType: string;
  totalChars: number;
  startOffset: number;
  truncated: boolean;
  content: string;
}

export interface ArxivPaperItem {
  arxivId: string;
  title: string;
  authors: string;
  year: number | null;
  published: string;
  category: string;
  doi: string;
  absUrl: string;
  pdfUrl: string;
  abstract: string;
}

export interface ArxivSearchResponse {
  query: string;
  total: number;
  items: ArxivPaperItem[];
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(p => Number(p));
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.lan')
  ) {
    return true;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return isPrivateOrReservedIpv4(host);
  }
  // Numeric integer / hex / octal IPv4 encodings (e.g. 2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), IPv4-mapped (::ffff:7f00:1 etc.)
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (/^(?:fc|fd)[0-9a-f]{0,2}:/i.test(host)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
    if (host.startsWith('::ffff:')) return true;
  }
  return false;
}

/** Validates that rawUrl is a safe public http/https URL (rejects local/private SSRF targets). */
export function assertSafePublicHttpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('URL 格式不合法或包含非法控制字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`无效的网址：${trimmed.slice(0, 120)}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`仅允许访问 http/https 公网链接，已拒绝协议：${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('拒绝携带认证信息的 URL');
  }
  if (isPrivateOrReservedHost(parsed.hostname)) {
    throw new Error(`出于安全防护，禁止联网工具访问内网或本机地址：${parsed.hostname}`);
  }
  return parsed;
}

async function readBoundedBytes(response: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`响应体积超过上限（${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB）`);
  }
  if (!response.body) {
    const arr = new Uint8Array(await response.arrayBuffer());
    if (arr.byteLength > maxBytes) {
      throw new Error(`响应体积超过上限（${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB）`);
    }
    return arr;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new Error(`响应体积超过上限（${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB）`);
      }
      chunks.push(part.value);
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export interface SafeFetchOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  maxRedirects?: number;
}

export async function safePublicFetch(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<{ finalUrl: string; status: number; contentType: string; bytes: Uint8Array }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_WEB_BYTES;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(opts.signal?.reason ?? new Error('请求已取消'));
  if (opts.signal) {
    if (opts.signal.aborted) onParentAbort();
    else opts.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error(`网络请求超时（${Math.round(timeoutMs / 1000)}s）`)), timeoutMs);

  let currentUrl = assertSafePublicHttpUrl(rawUrl).href;
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      let response: Response;
      try {
        response = await fetchFn(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          signal: controller.signal,
          headers: {
            'User-Agent': USER_AGENT,
            'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
            ...(opts.headers ?? {}),
          },
        });
      } catch (err) {
        if (controller.signal.aborted) {
          throw controller.signal.reason instanceof Error ? controller.signal.reason : new Error('网络请求已中断');
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`无法连接目标网址：${msg}`);
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        void response.body?.cancel().catch(() => undefined);
        if (!location) throw new Error(`HTTP ${response.status} 重定向缺少目标地址`);
        if (hop === maxRedirects) throw new Error(`重定向次数过多（超过 ${maxRedirects} 次）`);
        const resolved = new URL(location, currentUrl).href;
        currentUrl = assertSafePublicHttpUrl(resolved).href;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error(`目标网页返回 HTTP ${response.status}`);
      }

      const bytes = await readBoundedBytes(response, maxBytes, controller.signal);
      return {
        finalUrl: currentUrl,
        status: response.status,
        contentType: (response.headers.get('content-type') ?? '').trim(),
        bytes,
      };
    }
    throw new Error('请求未能完成');
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onParentAbort);
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d{1,7});/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function stripTags(html: string): string {
  const unwrapped = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeHtmlEntities(unwrapped.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseBingRssItems(xml: string, limit: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const seenUrls = new Set<string>();
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1] ?? '';
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const linkMatch = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const descMatch = /<description>([\s\S]*?)<\/description>/i.exec(block);
    const title = titleMatch ? stripTags(titleMatch[1]) : '';
    const rawUrl = linkMatch ? decodeHtmlEntities(linkMatch[1]).trim() : '';
    const snippet = descMatch ? stripTags(descMatch[1]) : '';
    if (!title || !rawUrl) continue;
    try {
      const safe = assertSafePublicHttpUrl(rawUrl).href;
      if (seenUrls.has(safe)) continue;
      seenUrls.add(safe);
      items.push({ title: title.slice(0, 220), url: safe, snippet: snippet.slice(0, 420) });
      if (items.length >= limit) break;
    } catch {
      continue;
    }
  }
  return items;
}

function decodeDuckDuckGoTargetUrl(rawHref: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded) return null;
  try {
    const full = decoded.startsWith('//') ? `https:${decoded}` : decoded.startsWith('/') ? `https://duckduckgo.com${decoded}` : decoded;
    const u = new URL(full);
    const uddg = u.searchParams.get('uddg');
    const target = uddg ? decodeURIComponent(uddg) : full;
    return assertSafePublicHttpUrl(target).href;
  } catch {
    return null;
  }
}

export function parseDuckDuckGoHtmlItems(html: string, limit: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const seenUrls = new Set<string>();
  // Split around result blocks or scan result__a anchors with nearby result__snippet
  const linkRe = /<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null) {
    const href = match[1] ?? '';
    const title = stripTags(match[2] ?? '');
    const safeUrl = decodeDuckDuckGoTargetUrl(href);
    if (!title || !safeUrl || seenUrls.has(safeUrl)) continue;
    const tail = html.slice(match.index, match.index + 2400);
    const snippetMatch = /<(?:a|div|span)\b[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(tail);
    const snippet = snippetMatch ? stripTags(snippetMatch[1] ?? '') : '';
    seenUrls.add(safeUrl);
    items.push({ title: title.slice(0, 220), url: safeUrl, snippet: snippet.slice(0, 420) });
    if (items.length >= limit) break;
  }
  return items;
}

export async function searchWebPages(
  query: string,
  opts: {
    limit?: number;
    engine?: 'auto' | 'bing' | 'duckduckgo';
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<WebSearchResponse> {
  const cleanQuery = query.trim();
  if (!cleanQuery) throw new Error('请提供网页搜索关键词');
  const limit = Math.max(1, Math.min(10, opts.limit ?? 6));
  const engine = opts.engine ?? 'auto';
  const order: Array<'bing' | 'duckduckgo'> =
    engine === 'duckduckgo' ? ['duckduckgo']
      : engine === 'bing' ? ['bing']
        : ['bing', 'duckduckgo'];

  const errors: string[] = [];
  for (const provider of order) {
    try {
      if (provider === 'bing') {
        const url = `https://www.bing.com/search?format=rss&count=${Math.min(15, limit + 4)}&q=${encodeURIComponent(cleanQuery)}`;
        const res = await safePublicFetch(url, {
          fetchImpl: opts.fetchImpl,
          signal: opts.signal,
          headers: { Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5' },
        });
        const xml = new TextDecoder('utf-8').decode(res.bytes);
        const items = parseBingRssItems(xml, limit);
        if (items.length > 0 || order.length === 1) {
          return { engine: 'bing', query: cleanQuery, items };
        }
        errors.push('Bing RSS 未返回结果');
      } else {
        const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}`;
        const res = await safePublicFetch(url, {
          fetchImpl: opts.fetchImpl,
          signal: opts.signal,
          headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
        });
        const html = new TextDecoder('utf-8').decode(res.bytes);
        const items = parseDuckDuckGoHtmlItems(html, limit);
        if (items.length > 0 || order.length === 1) {
          return { engine: 'duckduckgo', query: cleanQuery, items };
        }
        errors.push('DuckDuckGo 未返回结果');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${provider}: ${msg}`);
    }
  }
  throw new Error(`联网网页搜索暂不可用（${errors.join('；')}）`);
}

export function htmlToCleanText(html: string): { title: string; text: string } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';

  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const mainMatch = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(body);
  if (mainMatch && mainMatch[2].replace(/<[^>]+>/g, '').trim().length >= 160) {
    body = mainMatch[2];
  } else {
    const bodyTag = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(body);
    if (bodyTag) body = bodyTag[1];
  }

  const formatted = body
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    .replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => `\n\`\`\`\n${decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''))}\n\`\`\`\n`)
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|tr|blockquote|table|ul|ol|dl|dd|dt)>/gi, '\n')
    .replace(/<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '');

  const cleaned = decodeHtmlEntities(formatted)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { title: title.slice(0, 220), text: cleaned };
}

function resolveGithubShortcutUrl(parsed: URL): { rawUrl: string; label: string } | null {
  if (parsed.hostname.toLowerCase() !== 'github.com') return null;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length === 2) {
    const [owner, repo] = parts;
    return {
      rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`,
      label: `${owner}/${repo} README.md`,
    };
  }
  if (parts.length >= 5 && parts[2] === 'blob') {
    const [owner, repo, , ref, ...rest] = parts;
    return {
      rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest.join('/')}`,
      label: `${owner}/${repo}/${rest.join('/')}`,
    };
  }
  return null;
}

export async function fetchWebpageContent(
  rawUrl: string,
  opts: {
    maxChars?: number;
    startOffset?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<FetchedWebpageResult> {
  const parsed = assertSafePublicHttpUrl(rawUrl);
  const maxChars = Math.max(500, Math.min(24_000, opts.maxChars ?? 12_000));
  const startOffset = Math.max(0, opts.startOffset ?? 0);

  // Smart GitHub shortcut: fetch raw README.md or raw file directly when available
  const gh = resolveGithubShortcutUrl(parsed);
  if (gh) {
    try {
      const rawRes = await safePublicFetch(gh.rawUrl, {
        fetchImpl: opts.fetchImpl,
        signal: opts.signal,
        headers: { Accept: 'text/plain, text/markdown, */*;q=0.5' },
      });
      const text = new TextDecoder('utf-8').decode(rawRes.bytes).trim();
      if (text.length > 0) {
        const sliced = text.slice(startOffset, startOffset + maxChars);
        return {
          url: parsed.href,
          finalUrl: rawRes.finalUrl,
          title: gh.label,
          contentType: 'text/markdown',
          totalChars: text.length,
          startOffset,
          truncated: startOffset + maxChars < text.length,
          content: sliced,
        };
      }
    } catch {
      // Fall back to regular HTML page fetch if README.md doesn't exist or differs in case
    }
  }

  const res = await safePublicFetch(parsed.href, {
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    headers: { Accept: 'text/html,application/xhtml+xml,text/markdown,text/plain,application/json;q=0.9,*/*;q=0.5' },
  });
  const ct = res.contentType.toLowerCase();
  if (ct.includes('application/pdf')) {
    throw new Error('该链接直接指向 PDF 文件；若需阅读与入库，请改用 download_open_access_pdf 工具。');
  }
  if (ct.startsWith('image/') || ct.startsWith('audio/') || ct.startsWith('video/') || ct.includes('octet-stream')) {
    throw new Error(`不支持直接读取二进制内容类型：${res.contentType || 'binary'}`);
  }

  const rawText = new TextDecoder('utf-8').decode(res.bytes);
  let title = '';
  let cleanText = '';
  if (ct.includes('html') || ct.includes('xhtml') || /^\s*<(?:!doctype|html)\b/i.test(rawText.slice(0, 200))) {
    const extracted = htmlToCleanText(rawText);
    title = extracted.title;
    cleanText = extracted.text;
  } else {
    cleanText = rawText.trim();
  }

  const sliced = cleanText.slice(startOffset, startOffset + maxChars);
  return {
    url: parsed.href,
    finalUrl: res.finalUrl,
    title: title || parsed.hostname,
    contentType: res.contentType || 'text/plain',
    totalChars: cleanText.length,
    startOffset,
    truncated: startOffset + maxChars < cleanText.length,
    content: sliced,
  };
}

export function parseArxivAtomXml(xml: string, limit: number): ArxivSearchResponse {
  const totalMatch = /<opensearch:totalResults[^>]*>(\d+)<\/opensearch:totalResults>/i.exec(xml);
  const total = totalMatch ? Number.parseInt(totalMatch[1], 10) : 0;
  const items: ArxivPaperItem[] = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1] ?? '';
    const idRaw = /<id>([\s\S]*?)<\/id>/i.exec(block)?.[1]?.trim() ?? '';
    const idMatch = /arxiv\.org\/abs\/([^\s?#]+)/i.exec(idRaw);
    const arxivId = idMatch ? idMatch[1] : idRaw;
    const title = stripTags(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '');
    const abstract = stripTags(/<summary>([\s\S]*?)<\/summary>/i.exec(block)?.[1] ?? '');
    const published = (/<published>([\s\S]*?)<\/published>/i.exec(block)?.[1] ?? '').trim();
    const yearMatch = /^(\d{4})/.exec(published);
    const year = yearMatch ? Number.parseInt(yearMatch[1], 10) : null;
    const category = /<arxiv:primary_category\b[^>]*term="([^"]+)"/i.exec(block)?.[1]?.trim() ?? '';
    const doi = stripTags(/<arxiv:doi\b[^>]*>([\s\S]*?)<\/arxiv:doi>/i.exec(block)?.[1] ?? '');

    const authorNames: string[] = [];
    const authorRe = /<author\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
    let aMatch: RegExpExecArray | null;
    while ((aMatch = authorRe.exec(block)) !== null) {
      const name = stripTags(aMatch[1] ?? '');
      if (name) authorNames.push(name);
      if (authorNames.length >= 20) break;
    }

    if (!arxivId || !title) continue;
    const absUrl = `https://arxiv.org/abs/${arxivId}`;
    const pdfUrl = `https://arxiv.org/pdf/${arxivId}.pdf`;
    items.push({
      arxivId,
      title: title.slice(0, 320),
      authors: authorNames.join('; ').slice(0, 600),
      year,
      published: published.slice(0, 10),
      category,
      doi,
      absUrl,
      pdfUrl,
      abstract: abstract.slice(0, 700),
    });
    if (items.length >= limit) break;
  }
  return { query: '', total: total || items.length, items };
}

export async function searchArxivPapers(
  query: string,
  opts: {
    limit?: number;
    sortBy?: 'relevance' | 'submittedDate' | 'lastUpdatedDate';
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<ArxivSearchResponse> {
  const cleanQuery = query.trim();
  if (!cleanQuery) throw new Error('请提供 arXiv 检索关键词');
  const limit = Math.max(1, Math.min(10, opts.limit ?? 6));
  const sortBy = opts.sortBy ?? 'relevance';
  // If user didn't pass explicit arXiv field prefix (ti:/au:/cat:/all:), wrap as all:
  const hasPrefix = /\b(?:all|ti|au|abs|co|jr|cat|rn|id):/i.test(cleanQuery);
  const searchQuery = hasPrefix ? cleanQuery : `all:${cleanQuery}`;
  const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(searchQuery)}&start=0&max_results=${limit}&sortBy=${encodeURIComponent(sortBy)}&sortOrder=descending`;
  const res = await safePublicFetch(url, {
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    headers: { Accept: 'application/atom+xml, application/xml, text/xml;q=0.9' },
  });
  const xml = new TextDecoder('utf-8').decode(res.bytes);
  const parsed = parseArxivAtomXml(xml, limit);
  return { ...parsed, query: cleanQuery };
}

function sanitizePdfFilename(rawName: string): string {
  const cleaned = rawName
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);
  const base = cleaned || 'downloaded-paper';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

export async function downloadOpenAccessPdfBytes(
  rawUrl: string,
  opts: {
    titleHint?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<{ bytes: Uint8Array; finalUrl: string; suggestedFilename: string }> {
  let target = assertSafePublicHttpUrl(rawUrl);
  // Convenience: auto-convert https://arxiv.org/abs/<id> to https://arxiv.org/pdf/<id>.pdf
  const arxivAbsMatch = /^https?:\/\/arxiv\.org\/abs\/([^\s?#]+)$/i.exec(target.href);
  if (arxivAbsMatch) {
    target = assertSafePublicHttpUrl(`https://arxiv.org/pdf/${arxivAbsMatch[1].replace(/\.pdf$/i, '')}.pdf`);
  }

  const res = await safePublicFetch(target.href, {
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    timeoutMs: PDF_DOWNLOAD_TIMEOUT_MS,
    maxBytes: MAX_PDF_BYTES,
    headers: { Accept: 'application/pdf, application/octet-stream;q=0.8, */*;q=0.5' },
  });

  // Verify %PDF- magic header within the first 1024 bytes (per PDF spec)
  const head = new TextDecoder('latin1').decode(res.bytes.subarray(0, Math.min(1024, res.bytes.byteLength)));
  if (!head.includes('%PDF-')) {
    throw new Error('下载内容不是有效的 PDF 文件（该链接可能需要机构登录权限或为 HTML 跳转页）');
  }

  const urlSlug = new URL(res.finalUrl).pathname.split('/').filter(Boolean).pop() ?? 'paper';
  const suggestedFilename = sanitizePdfFilename(opts.titleHint?.trim() || decodeURIComponent(urlSlug));
  return {
    bytes: res.bytes,
    finalUrl: res.finalUrl,
    suggestedFilename,
  };
}
