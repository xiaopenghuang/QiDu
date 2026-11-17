import { closeSync, constants, existsSync, lstatSync, openSync, readSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
export const MAX_BROWSER_PDF_BYTES = 200 * 1024 * 1024;
export function browserPdfFilename(value: string): string {
  let stem = value.replace(/[\/\\<>:"|?*\u0000-\u001f\u007f]/g, '_').trim().replace(/[. ]+$/g, '').replace(/\.pdf$/i, '');
  stem = stem.slice(0, 150).replace(/[. ]+$/g, '') || 'paper';
  // Windows reserves device names even when followed by an extension.
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i.test(stem)) stem = '_' + stem;
  return stem + '.pdf';
}
export function validateBrowserPdf(path: string): void {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 5 || stat.size > MAX_BROWSER_PDF_BYTES) throw new Error('下载文件不是有效的 PDF，或超过 200 MB');
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(5);
    if (readSync(fd, header, 0, 5, 0) !== 5 || header.toString('ascii') !== '%PDF-') throw new Error('下载内容不是 PDF 原文');
  } finally { closeSync(fd); }
}
/** Publish only a new file: never overwrite an original PDF or library data. */
export function saveBrowserPdf(source: string, target: string, managedRoot: string): void {
  validateBrowserPdf(source);
  if (!isAbsolute(target)) throw new Error('请选择绝对文件路径');
  if (/[\u0000-\u001f]/.test(target) || /:/.test(target.replace(/^[A-Za-z]:/, '')) || /^\\\\[?.]\\/.test(target)) throw new Error('保存路径包含不允许的字符');
  const destination = resolve(target), root = resolve(managedRoot), inside = relative(root, destination);
  if (inside === '' || (!inside.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && inside !== '..' && !isAbsolute(inside))) throw new Error('不能保存到受管理的文献库目录');
  if (extname(destination).toLowerCase() !== '.pdf') throw new Error('下载文件必须使用 .pdf 扩展名');
  let parent = dirname(destination);
  while (true) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('保存路径不能经过符号链接');
    const next = dirname(parent); if (next === parent) break; parent = next;
  }
  const fd = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeFileSync(fd, readFileSync(source)); } finally { closeSync(fd); }
}
