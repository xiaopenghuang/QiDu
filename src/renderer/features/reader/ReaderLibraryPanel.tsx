import { useEffect, useMemo, useRef, useState } from 'react';
import type { Collection, Paper } from '../../../shared/contracts';

interface Props {
  open: boolean; papers: Paper[]; collections: Collection[]; currentId: string | null;
  openIds: string[]; busy: boolean; message: string;
  onOpen(paperId: string): void; onClose(): void;
}
const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase();

export default function ReaderLibraryPanel({ open, papers, collections, currentId, openIds, busy, message, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) search.current?.focus(); }, [open]);
  useEffect(() => {
    if (collectionId && collectionId !== 'unfiled' && !collections.some(collection => collection.id === collectionId)) setCollectionId('');
  }, [collections, collectionId]);
  const matches = useMemo(() => {
    const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
    return papers.filter(paper => {
      if (collectionId === 'unfiled' ? paper.collectionId !== null : collectionId && paper.collectionId !== collectionId) return false;
      const text = normalize([paper.title, paper.bibliographicTitle, paper.authors, paper.venue, paper.filename, ...paper.tags].filter(Boolean).join(' '));
      return terms.every(term => text.includes(term));
    });
  }, [papers, query, collectionId]);
  const opened = new Set(openIds);
  return <aside id="reader-library-panel" className="reader-library-panel" data-reader-library aria-label="阅读文献列表" hidden={!open}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); search.current?.focus(); }
    }}>
    <header><div><h2>打开文献</h2><p>在此选择，保留当前阅读和草稿</p></div><button type="button" onClick={onClose} aria-label="收起文献列表" title="收起文献列表">×</button></header>
    <div className="reader-library-filters">
      <label htmlFor="reader-library-search">搜索文献</label>
      <input ref={search} id="reader-library-search" type="search" aria-label="搜索阅读文献" placeholder="题名、作者或标签" value={query} onChange={event => setQuery(event.target.value)} />
      <label className="reader-library-topic">研究专题<select aria-label="按专题筛选阅读文献" value={collectionId} onChange={event => setCollectionId(event.target.value)}>
        <option value="">全部文献</option><option value="unfiled">未归入专题</option>
        {collections.map(collection => <option key={collection.id} value={collection.id}>{collection.name}</option>)}
      </select></label>
      <p className="reader-library-count">{matches.length} 篇{matches.length > 100 ? ' · 显示前 100 篇，请搜索缩小范围' : ''}</p>
    </div>
    {message && <p className="reader-library-message">{message}</p>}
    <ul className="reader-library-papers">{matches.slice(0, 100).map(paper => <li key={paper.id}>
      <button type="button" data-reader-library-paper data-paper-id={paper.id} data-current={currentId === paper.id ? 'true' : undefined}
        aria-current={currentId === paper.id ? 'true' : undefined} disabled={busy} onClick={() => onOpen(paper.id)} title={paper.title}
        aria-label={(opened.has(paper.id) ? '切换到：' : '打开：') + paper.title}>
        <span className="reader-library-paper-title">{paper.title}</span>
        <span className="reader-library-paper-meta">{paper.authors || paper.filename}{paper.year ? ' · ' + paper.year : ''}</span>
        {opened.has(paper.id) && <span className="reader-library-opened">{currentId === paper.id ? '正在阅读' : '已打开'}</span>}
      </button>
    </li>)}</ul>
    {!matches.length && <p className="reader-library-empty">{papers.length ? '没有匹配的文献，试试其他检索词或专题。' : '文献库中还没有 PDF。'}</p>}
  </aside>;
}
