import test from 'node:test';
import assert from 'node:assert/strict';
import type { BibliographicMetadata, Paper } from '../src/shared/contracts';
import { resolveMetadataQuery } from '../src/main/metadata/metadata-query-policy';
const paper: Paper = { id:'p1', title:'2020ICML线性注意力机制', authors:'', year:null, venue:'', doi:'', filename:'2020ICML线性注意力机制.pdf', sha256:'a'.repeat(64), tags:[], collectionId:null, starred:false, status:'unread', addedAt:'2026-11-13T00:00:00.000Z', updatedAt:'2026-11-13T00:00:00.000Z', pageCount:10,lastPage:1 };
const metadata: BibliographicMetadata = { title:'Transformers are RNNs: Fast Autoregressive Transformers with Linear Attention', authors:'', year:2020,venue:'',doi:'',titleSource:'pdf' };
test('separate formal title queries never use the personal display name', async () => {
  const fail = async (): Promise<BibliographicMetadata> => { throw new Error('must not extract'); };
  assert.deepEqual(await resolveMetadataQuery({ ...paper, bibliographicTitle: metadata.title, titleSource: 'pdf' }, undefined, fail), { title: metadata.title });
  assert.deepEqual(await resolveMetadataQuery({ ...paper, bibliographicTitle: '', titleSource: 'filename' }, undefined, async () => metadata), { title: metadata.title });
});
test('unknown legacy or filename titles are re-extracted before any title lookup', async()=>{
  for(const titleSource of [undefined,'filename'] as const){ let called=0;
    const q=await resolveMetadataQuery({...paper,titleSource},{title:paper.title,doi:''},async()=>{called++;return metadata;});
    assert.equal(called,1); assert.deepEqual(q,{title:metadata.title});
  }
});
test('failed extraction does not fall back to filename or unconfirmed edited query',async()=>{
  for(const title of [paper.title,'A user draft not yet confirmed']) await assert.rejects(resolveMetadataQuery(paper,{title},async()=>({...metadata,title:''})),/文件名不会用于检索/);
});
test('trusted stored title and explicitly confirmed edited title avoid redundant PDF extraction',async()=>{
  const fail=async():Promise<BibliographicMetadata>=>{throw new Error('must not extract');};
  assert.deepEqual(await resolveMetadataQuery({...paper,titleSource:'pdf'},undefined,fail),{title:paper.title});
  assert.deepEqual(await resolveMetadataQuery(paper,{title:metadata.title,titleConfirmed:true},fail),{title:metadata.title});
  await assert.rejects(resolveMetadataQuery(paper,{title:'',titleConfirmed:true},fail),/正式题名/);
});
test('cosmetic filename edits and explicit manual rejection never bypass local verification',async()=>{
  const empty=async():Promise<BibliographicMetadata>=>({...metadata,title:'',doi:''});
  for(const title of [paper.title+' ',paper.title.toUpperCase(),paper.title+'!']) {
    await assert.rejects(resolveMetadataQuery({...paper,title,titleSource:'manual'},{title,doi:'',titleConfirmed:false},empty),/文件名不会用于检索/);
    await assert.rejects(resolveMetadataQuery({...paper,title,titleSource:'manual'},undefined,empty),/文件名不会用于检索/);
  }
  await assert.rejects(resolveMetadataQuery({...paper,title:metadata.title,titleSource:'manual'},{title:metadata.title,titleConfirmed:false},empty),/文件名不会用于检索/);
  assert.deepEqual(await resolveMetadataQuery({...paper,title:metadata.title,titleSource:'manual'},undefined,empty),{title:metadata.title});
});
test('explicit DOI and PDF DOI take precedence and cleared draft DOI does not resurrect stored DOI',async()=>{
  const fail=async():Promise<BibliographicMetadata>=>{throw new Error('must not extract');};
  assert.deepEqual(await resolveMetadataQuery(paper,{doi:'10.1000/exact'},fail),{doi:'10.1000/exact'});
  assert.deepEqual(await resolveMetadataQuery({...paper,doi:'10.1000/old'},{doi:'',title:paper.title},async()=>({...metadata,doi:'10.1000/pdf'})),{doi:'10.1000/pdf'});
});
