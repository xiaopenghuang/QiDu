import { useEffect, useMemo, useState } from 'react';
import type { CitationGraphNode, CitationGraphResult, Paper, QiduAPI } from '../../../shared/contracts';
import './citation-graph.css';

interface CitationGraphPanelProps {
  paper: Paper;
  api: QiduAPI;
  disabled?: boolean;
  onOpenLocalPaper(paperId: string): void;
  onSavedReference?(): void;
}

function cleanError(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? '');
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

export function CitationGraphPanel({
  paper,
  api,
  disabled,
  onOpenLocalPaper,
  onSavedReference,
}: CitationGraphPanelProps) {
  const [graph, setGraph] = useState<CitationGraphResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [direction, setDirection] = useState<'references' | 'citedBy'>('references');
  const [sortBy, setSortBy] = useState<'citations' | 'year'>('citations');
  const [localOnly, setLocalOnly] = useState(false);
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setGraph(null);
    setError('');
    setNotice('');
    setLocalOnly(false);
    setSavedIds(new Set());
  }, [paper.id]);

  const loadGraph = async (refresh = false) => {
    if (loading || disabled) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const result = await api.citationGraph(paper.id, refresh);
      setGraph(result);
      if (result.references.length === 0 && result.citedBy.length > 0) {
        setDirection('citedBy');
      } else {
        setDirection('references');
      }
    } catch (cause) {
      setError(cleanError(cause, '加载 OpenAlex 引文脉络失败'));
    } finally {
      setLoading(false);
    }
  };

  const handleSaveNode = async (node: CitationGraphNode) => {
    if (savingIds.has(node.openAlexId) || savedIds.has(node.openAlexId) || node.savedReferenceId) return;
    setSavingIds(prev => new Set(prev).add(node.openAlexId));
    setError('');
    try {
      await api.saveCitationNode(node.openAlexId);
      setSavedIds(prev => new Set(prev).add(node.openAlexId));
      setNotice(`已存为离线书目：《${node.title.slice(0, 32)}${node.title.length > 32 ? '…' : ''}》`);
      onSavedReference?.();
    } catch (cause) {
      setError(cleanError(cause, '保存书目失败'));
    } finally {
      setSavingIds(prev => {
        const next = new Set(prev);
        next.delete(node.openAlexId);
        return next;
      });
    }
  };

  const handleOpenExternal = async (url: string) => {
    try {
      await api.openExternalUrl(url);
    } catch (cause) {
      setError(cleanError(cause, '无法打开外部链接'));
    }
  };

  const activeList = useMemo(() => {
    if (!graph) return [];
    const base = direction === 'references' ? graph.references : graph.citedBy;
    const filtered = localOnly ? base.filter(item => Boolean(item.localPaperId)) : base;
    return [...filtered].sort((a, b) => {
      if (sortBy === 'year') {
        return (b.year ?? 0) - (a.year ?? 0) || b.citedByCount - a.citedByCount;
      }
      return b.citedByCount - a.citedByCount || (b.year ?? 0) - (a.year ?? 0);
    });
  }, [direction, graph, localOnly, sortBy]);

  const localMatchTotal = useMemo(() => {
    if (!graph) return 0;
    const matched = new Set<string>();
    for (const item of [...graph.references, ...graph.citedBy]) {
      if (item.localPaperId) matched.add(item.localPaperId);
    }
    return matched.size;
  }, [graph]);

  return (
    <div className="cg-panel" aria-label="双向引文脉络">
      {!graph ? (
        <div className="cg-empty-launch">
          <div className="cg-launch-title">OpenAlex 双向引文脉络</div>
          <p className="cg-launch-desc">
            联网追溯本文的<strong>参考文献（向后溯源）</strong>与<strong>施引文献（向前追踪）</strong>，自动标出你本地库中已有的论文，未入库文献可一键存为书目或直达原文网页。
          </p>
          {error && <p className="cg-error" role="alert">{error}</p>}
          <button
            type="button"
            className="primary cg-launch-btn"
            disabled={loading || disabled}
            onClick={() => void loadGraph(false)}
          >
            {loading ? '正在查询 OpenAlex…' : '✦ 加载引文脉络'}
          </button>
        </div>
      ) : (
        <>
          <div className="cg-summary-bar">
            <div className="cg-summary-metrics">
              <span title="OpenAlex 总被引次数">总被引 <strong>{graph.seedCitedByCount}</strong></span>
              <span className="cg-dot">·</span>
              <span title="参考文献总数">参考 <strong>{graph.seedReferenceCount}</strong></span>
              {localMatchTotal > 0 && (
                <>
                  <span className="cg-dot">·</span>
                  <span className="cg-local-count">本地已有 <strong>{localMatchTotal}</strong> 篇</span>
                </>
              )}
            </div>
            <button
              type="button"
              className="cg-refresh-btn"
              disabled={loading || disabled}
              title="重新从 OpenAlex 拉取最新引文数据"
              onClick={() => void loadGraph(true)}
            >
              {loading ? '刷新中…' : '刷新'}
            </button>
          </div>

          {graph.message && <p className="cg-notice-muted">{graph.message}</p>}
          {notice && <p className="cg-notice-ok" role="status">{notice}</p>}
          {error && <p className="cg-error" role="alert">{error}</p>}

          {graph.seedOpenAlexId && (
            <>
              <div className="cg-controls">
                <div className="cg-dir-tabs" role="tablist" aria-label="引文方向">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={direction === 'references'}
                    className={'cg-dir-tab' + (direction === 'references' ? ' is-active' : '')}
                    onClick={() => setDirection('references')}
                  >
                    参考文献 ({graph.references.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={direction === 'citedBy'}
                    className={'cg-dir-tab' + (direction === 'citedBy' ? ' is-active' : '')}
                    onClick={() => setDirection('citedBy')}
                  >
                    施引文献 ({graph.citedBy.length})
                  </button>
                </div>
                <div className="cg-filter-row">
                  <select
                    aria-label="引文排序"
                    value={sortBy}
                    onChange={event => setSortBy(event.target.value === 'year' ? 'year' : 'citations')}
                  >
                    <option value="citations">按被引排序</option>
                    <option value="year">按年份最新</option>
                  </select>
                  <label className="cg-local-toggle">
                    <input
                      type="checkbox"
                      checked={localOnly}
                      onChange={event => setLocalOnly(event.target.checked)}
                    />
                    <span>仅看本地已有</span>
                  </label>
                </div>
              </div>

              <div className="cg-list" role="list">
                {activeList.length === 0 ? (
                  <p className="cg-empty-list">
                    {localOnly
                      ? '当前方向下暂无与本地库匹配的文献。'
                      : direction === 'references'
                        ? 'OpenAlex 未提供本文的参考文献明细。'
                        : '暂未检索到施引文献记录。'}
                  </p>
                ) : activeList.map(node => {
                  const isSaved = Boolean(node.savedReferenceId || savedIds.has(node.openAlexId));
                  const isSaving = savingIds.has(node.openAlexId);
                  const firstAuthor = node.authors.split(/[;；]/)[0]?.trim() || '';
                  return (
                    <article key={node.openAlexId} className={'cg-card' + (node.localPaperId ? ' is-local' : '')} role="listitem">
                      <div className="cg-card-head">
                        <h4 className="cg-card-title" title={node.title}>{node.title}</h4>
                        {node.localPaperId && <span className="cg-local-badge">本地已有</span>}
                      </div>
                      <div className="cg-card-meta">
                        {[
                          node.year ? String(node.year) : '',
                          firstAuthor,
                          node.venue,
                        ].filter(Boolean).join(' · ') || 'OpenAlex 记录'}
                        <span className="cg-cite-badge">被引 {node.citedByCount}</span>
                      </div>
                      <div className="cg-card-actions">
                        {node.localPaperId ? (
                          <button
                            type="button"
                            className="cg-btn-local"
                            disabled={disabled}
                            onClick={() => onOpenLocalPaper(node.localPaperId!)}
                          >
                            打开阅读 ↗
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={disabled || isSaving || isSaved || !node.doi}
                              title={!node.doi ? '该条目无 DOI，请直接打开网页查看' : isSaved ? '已存入离线书目库' : '存为离线书目'}
                              onClick={() => void handleSaveNode(node)}
                            >
                              {isSaved ? '已存书目 ✓' : isSaving ? '保存中…' : '+ 存为书目'}
                            </button>
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => void handleOpenExternal(node.oaPdfUrl || node.url)}
                            >
                              {node.oaPdfUrl ? '开放 PDF ↗' : '打开网页 ↗'}
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
