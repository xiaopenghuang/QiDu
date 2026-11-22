export type CitationStyleId = 'apa' | 'ieee' | 'gb-t-7714-2015-numeric';
export type CitationLocale = 'en-US' | 'zh-CN';
export interface CitationExportOptions { style: CitationStyleId; locale?: CitationLocale }
export interface CitationExportResult { text: string; entryIds: string[][]; warnings: string[] }
export const CITATION_STYLES: readonly { id: CitationStyleId; label: string; defaultLocale: CitationLocale; citationFormat: 'author-date' | 'numeric' }[] = [
  { id: 'apa', label: 'APA 第 7 版', defaultLocale: 'en-US', citationFormat: 'author-date' },
  { id: 'ieee', label: 'IEEE', defaultLocale: 'en-US', citationFormat: 'numeric' },
  { id: 'gb-t-7714-2015-numeric', label: 'GB/T 7714—2015（顺序编码制）', defaultLocale: 'zh-CN', citationFormat: 'numeric' },
];
