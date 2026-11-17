/** Provider markup is data, never executable HTML. */
export function academicText(value: unknown, max = 1000): string {
  if (typeof value !== 'string') return '';
  const decoded = value.replace(/&(#(?:x[0-9a-f]+|[0-9]+)|amp|lt|gt|quot|apos|nbsp);/gi, (_, entity: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    const lower = entity.toLowerCase(); if (named[lower] !== undefined) return named[lower];
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
  });
  return decoded.normalize('NFKC').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi, ' ')
    .replace(/<\/?(?:[\w-]+:)?(?:p|title|sec|br|div|li)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
