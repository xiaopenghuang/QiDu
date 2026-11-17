import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AcademicDiscoveryService } from '../src/main/academic-discovery';
import { keywordEvidence } from '../src/shared/search-keywords';
import type { AcademicSearchPage } from '../src/shared/academic-search';

const query = '压裂砂堵风险预警';
const out = resolve('reports', 'discovery-live-' + Date.now() + '.json');
await mkdir(resolve('reports'), { recursive: true });
const service = new AcademicDiscoveryService();
const results: { source: string; page?: AcademicSearchPage; error?: string }[] = [];
try {
  for (const source of ['crossref', 'openalex'] as const) {
    try {
      const page = await service.search({ query, source, mode: 'keyword' });
      if (!page.items.every(item => keywordEvidence(item.metadata.title, item.abstract, page.keywords ?? []).matches)) throw new Error('Unexpected unmatched result');
      results.push({ source, page });
      console.log(JSON.stringify({ source, matched: page.total, checked: page.checkedCandidates, sourceTotal: page.sourceTotal, keywords: page.keywords, titles: page.items.map(item => item.metadata.title) }));
    } catch (cause) { results.push({ source, error: String(cause) }); console.log(source + ': ' + String(cause)); }
    await writeFile(out, JSON.stringify({ query, observedAt: new Date().toISOString(), results }, null, 2));
  }
} finally { service.close(); console.log(out); }
