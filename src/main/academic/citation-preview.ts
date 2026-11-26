import type { CitationExportResult } from '../../shared/citation-styles';

/** An export must match exactly the bibliography and warnings the user previewed. */
export function assertCitationPreviewCurrent(value: unknown, current: CitationExportResult): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请先预览引用，再导出');
  const expected = value as Record<string, unknown>;
  if (Object.keys(expected).length !== 3 || Object.keys(expected).some(key => !['text', 'entryIds', 'warnings'].includes(key)) ||
      typeof expected.text !== 'string' || expected.text.length > 10000000 || !Array.isArray(expected.entryIds) || expected.entryIds.length > 1000 ||
      !expected.entryIds.every(row => Array.isArray(row) && row.length > 0 && row.length <= 1000 && row.every(id => typeof id === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(id))) ||
      !Array.isArray(expected.warnings) || expected.warnings.length > 10000 || !expected.warnings.every(warning => typeof warning === 'string' && warning.length <= 10000)) throw new Error('引用预览内容无效，请重新预览');
  if (expected.text !== current.text || JSON.stringify(expected.entryIds) !== JSON.stringify(current.entryIds) || JSON.stringify(expected.warnings) !== JSON.stringify(current.warnings)) throw new Error('书目信息或引用预览已变化，请重新预览后导出');
}
