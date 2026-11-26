import type { AcademicEngine } from '../../shared/contracts';
import type { EmbeddedBrowserBounds } from '../../shared/embedded-browser';

// Search-source labels only. Browsing is not limited to these hosts: papers,
// DOI redirects, publisher pages and institutional sign-in live on other sites.
const HOSTS: Readonly<Record<string, AcademicEngine>> = {
  'scholar.google.com': 'google-scholar', 'scholar.google.com.hk': 'google-scholar',
  'www.semanticscholar.org': 'semantic-scholar', 'semanticscholar.org': 'semantic-scholar',
  'pubmed.ncbi.nlm.nih.gov': 'pubmed', 'pmc.ncbi.nlm.nih.gov': 'pubmed',
  'arxiv.org': 'arxiv', 'www.arxiv.org': 'arxiv', 'export.arxiv.org': 'arxiv',
  'kns.cnki.net': 'cnki', 'kns.cnki.net.cn': 'cnki', 'www.cnki.net': 'cnki',
  'cnki.net': 'cnki', 'download.cnki.net': 'cnki', 'pdf.cnki.net': 'cnki',
};
export function academicBrowserUrl(value: unknown): { url: string; engine: AcademicEngine | null } {
  if (typeof value !== 'string' || !value || value.length > 8192 || value !== value.trim() || /[\u0000-\u0020\u007f\\]/.test(value)) throw new Error('学术网页地址无效');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('学术网页地址无效'); }
  const verification = url.hostname === 'www.google.com' && ['/sorry/', '/sorry/index'].includes(url.pathname);
  const engine = verification ? 'google-scholar' : Object.prototype.hasOwnProperty.call(HOSTS, url.hostname) ? HOSTS[url.hostname] : null;
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('请输入不含用户名和密码的 HTTP 或 HTTPS 网页地址');
  return { url: url.href, engine };
}
export function allowedAcademicBrowserUrl(value: string): boolean {
  try { academicBrowserUrl(value); return true; } catch { return false; }
}
/** CNKI can emit legacy HTTP links; upgrade the exact site without sending plaintext requests. */
export function upgradeCnkiBrowserUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.hostname !== 'kns.cnki.net' || url.port || url.username || url.password) return null;
    // Validate the original spelling through the same strict URL parser after changing only the scheme.
    return academicBrowserUrl(value.replace(/^http:/i, 'https:')).url;
  } catch { return null; }
}
/** Normal web frames keep Chromium's origin isolation and sandbox protections. */
export function allowedAcademicBrowserFrameUrl(value: string): boolean {
  if (allowedAcademicBrowserUrl(value)) return true;
  if (value === 'about:blank' || value === 'about:srcdoc') return true;
  if (value.length > 8192 || value !== value.trim() || /[\u0000-\u0020\u007f\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'blob:' && allowedAcademicBrowserUrl(value.slice(5));
  } catch { return false; }
}
export function browserBounds(value: unknown): EmbeddedBrowserBounds | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('网页区域无效');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 4 || Object.keys(row).some(key => !['x', 'y', 'width', 'height'].includes(key))) throw new Error('网页区域无效');
  const { x, y, width, height } = row;
  for (const n of [x, y, width, height]) if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > 32768) throw new Error('网页区域无效');
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}
