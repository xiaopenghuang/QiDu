import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const query = '压裂砂堵风险预警';
const output = resolve('reports', 'keyword-search-' + Date.now() + '.json');
await mkdir(resolve('reports'), { recursive: true });
const report = { query, segments: [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(query)].map(item => ({ text: item.segment, word: item.isWordLike })), observations: [] };
for (const field of ['query', 'query.bibliographic', 'query.title']) {
  const url = new URL('https://api.crossref.org/works');
  url.searchParams.set(field, query); url.searchParams.set('rows', '100');
  url.searchParams.set('select', 'DOI,title,abstract,container-title,score');
  const observation = { field, url: url.href }; report.observations.push(observation);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
    observation.status = response.status;
    const body = await response.json(); observation.total = body.message?.['total-results']; observation.items = body.message?.items;
    console.log(JSON.stringify({ field, total: observation.total, top: observation.items?.slice(0, 8).map(item => item.title) }));
  } catch (error) { observation.error = String(error); console.log(field + ': ' + observation.error); }
  await writeFile(output, JSON.stringify(report, null, 2));
}
console.log(output);
