import { constants, closeSync, existsSync, lstatSync, openSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
export function writeExportFile(target: string, content: string, format: 'bibtex' | 'ris' | 'markdown' | 'text', managedRoot: string): void {
  const destination = resolve(target); const root = resolve(managedRoot); const pathInRoot = relative(root, destination);
  if (pathInRoot === '' || (!pathInRoot.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && pathInRoot !== '..' && !isAbsolute(pathInRoot))) throw new Error('不能导出到受管理的文献库目录，请选择其他位置。');
  const extension = { bibtex: '.bib', ris: '.ris', markdown: '.md', text: '.txt' }[format];
  if (extname(destination).toLowerCase() !== extension) throw new Error('导出文件必须使用 ' + extension + ' 扩展名。');
  let parent = dirname(destination);
  while (true) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('导出路径不能经过符号链接。');
    const next = dirname(parent); if (next === parent) break; parent = next;
  }
  // Exclusive create: never follows a destination symlink or truncates an existing PDF/database/export.
  let descriptor: number;
  try { descriptor = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL); }
  catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') throw new Error('目标文件已存在，请使用新的导出文件名。'); throw error; }
  try { writeFileSync(descriptor, content, 'utf8'); } finally { closeSync(descriptor); }
}
