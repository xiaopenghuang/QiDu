import test from 'node:test';
import assert from 'node:assert/strict';
import type { AcademicSearchResult, SavedReference } from '../src/shared/academic-search';
import type { Paper } from '../src/shared/contracts';
import { CitationGraphService } from '../src/main/academic/citation-graph';

function makePaper(partial: Partial<Paper> & { id: string; title: string }): Paper {
  return {
    authors: '',
    year: 2024,
    venue: '',
    doi: '',
    tags: [],
    collectionId: null,
    starred: false,
    status: 'reading',
    filename: `${partial.id}.pdf`,
    sha256: 'a'.repeat(64),
    addedAt: '2026-11-25T00:00:00.000Z',
    updatedAt: '2026-11-25T00:00:00.000Z',
    pageCount: 10,
    lastPage: 1,
    ...partial,
  };
}

test('CitationGraphService resolves seed by DOI, fetches references + citedBy, matches local papers, caches, and saves references', async () => {
  const localSeed = makePaper({
    id: 'paper-seed',
    title: 'Mamba: Linear-Time Sequence Modeling',
    doi: '10.48550/arXiv.2312.00752',
    year: 2024,
  });
  const localRef = makePaper({
    id: 'paper-local-ref',
    title: 'Efficiently Modeling Long Sequences with Structured State Spaces',
    doi: '10.48550/arXiv.2111.00396',
    year: 2022,
  });

  const savedRefs: SavedReference[] = [];
  const urlsCalled: string[] = [];

  const service = new CitationGraphService({
    library: {
      snapshot: () => ({ papers: [localSeed, localRef] }),
      savedReferences: () => savedRefs,
      saveReference: (result: AcademicSearchResult) => {
        const entry: SavedReference = { id: `ref-${savedRefs.length + 1}`, result, savedAt: '2026-11-25T00:00:00.000Z' };
        savedRefs.push(entry);
        return entry;
      },
    },
    fetchImpl: async url => {
      urlsCalled.push(url);
      if (url.includes('/works/https://doi.org/')) {
        return new Response(JSON.stringify({
          id: 'https://openalex.org/W4389222222',
          doi: 'https://doi.org/10.48550/arxiv.2312.00752',
          title: 'Mamba: Linear-Time Sequence Modeling',
          publication_year: 2024,
          cited_by_count: 1420,
          referenced_works: ['https://openalex.org/W3210000001', 'https://openalex.org/W3210000002'],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('filter=openalex%3AW3210000001')) {
        return new Response(JSON.stringify({
          results: [
            {
              id: 'https://openalex.org/W3210000001',
              doi: 'https://doi.org/10.48550/arxiv.2111.00396',
              title: 'Efficiently Modeling Long Sequences with Structured State Spaces',
              publication_year: 2022,
              cited_by_count: 2300,
              type: 'preprint',
              authorships: [{ author: { display_name: 'Albert Gu' } }],
              primary_location: { source: { display_name: 'ICLR' }, pdf_url: 'https://arxiv.org/pdf/2111.00396.pdf' },
              biblio: {},
            },
            {
              id: 'https://openalex.org/W3210000002',
              doi: 'https://doi.org/10.1000/external-ref',
              title: 'FlashAttention: Fast and Memory-Efficient Exact Attention',
              publication_year: 2022,
              cited_by_count: 3500,
              type: 'article',
              authorships: [{ author: { display_name: 'Tri Dao' } }],
              primary_location: { source: { display_name: 'NeurIPS' } },
              biblio: { first_page: '1', last_page: '14' },
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('filter=cites%3AW4389222222')) {
        return new Response(JSON.stringify({
          results: [
            {
              id: 'https://openalex.org/W4399000001',
              doi: 'https://doi.org/10.1000/mamba2',
              title: 'Transformers are SSMs: Structured State Space Duality',
              publication_year: 2024,
              cited_by_count: 410,
              type: 'article',
              authorships: [{ author: { display_name: 'Tri Dao' } }, { author: { display_name: 'Albert Gu' } }],
              primary_location: { source: { display_name: 'ICML' } },
              biblio: {},
            },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not Found', { status: 404 });
    },
  });

  const graph = await service.getCitationGraph('paper-seed');
  assert.equal(graph.cached, false);
  assert.equal(graph.seedOpenAlexId, 'W4389222222');
  assert.equal(graph.seedCitedByCount, 1420);
  assert.equal(graph.seedReferenceCount, 2);
  assert.equal(graph.references.length, 2);
  assert.equal(graph.citedBy.length, 1);

  // First reference matches local library paper by DOI!
  const matchedRef = graph.references.find(r => r.openAlexId === 'W3210000001');
  assert.equal(matchedRef?.localPaperId, 'paper-local-ref');
  assert.equal(matchedRef?.oaPdfUrl, 'https://arxiv.org/pdf/2111.00396.pdf');

  // Second reference is external and can be saved as offline SavedReference
  const extRef = graph.references.find(r => r.openAlexId === 'W3210000002');
  assert.equal(extRef?.localPaperId, null);
  assert.equal(extRef?.savedReferenceId, null);

  const saved = service.saveCitationNode('W3210000002');
  assert.equal(saved.result.metadata.doi, '10.1000/external-ref');
  assert.equal(savedRefs.length, 1);

  // Subsequent call uses cache (no extra fetches) AND refreshes savedReferenceId dynamically!
  const beforeCount = urlsCalled.length;
  const cachedGraph = await service.getCitationGraph('paper-seed');
  assert.equal(cachedGraph.cached, true);
  assert.equal(urlsCalled.length, beforeCount);
  assert.equal(cachedGraph.references.find(r => r.openAlexId === 'W3210000002')?.savedReferenceId, 'ref-1');
});

test('CitationGraphService handles unmatched papers gracefully and rejects unknown node ids on save', async () => {
  const orphan = makePaper({ id: 'paper-orphan', title: 'Internal Lab Report Draft', doi: '' });
  const service = new CitationGraphService({
    library: {
      snapshot: () => ({ papers: [orphan] }),
      savedReferences: () => [],
      saveReference: () => { throw new Error('should not be called'); },
    },
    fetchImpl: async () => new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });

  const graph = await service.getCitationGraph('paper-orphan');
  assert.equal(graph.seedOpenAlexId, null);
  assert.equal(graph.references.length, 0);
  assert.equal(graph.citedBy.length, 0);
  assert.match(graph.message ?? '', /未在 OpenAlex 中匹配到/);

  assert.throws(() => service.saveCitationNode('bad-id'), /标识无效/);
  assert.throws(() => service.saveCitationNode('W9999999'), /已过期/);
});
