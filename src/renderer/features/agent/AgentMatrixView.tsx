import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentMatrixCell,
  AgentMatrixColumn,
  AgentMatrixData,
  Collection,
  Paper,
  QiduAPI,
} from '../../../shared/contracts';
import { DEFAULT_AGENT_MATRIX_COLUMNS } from '../../../shared/agent';
import { exportMatrixToLatex } from '../../../shared/manuscript-export';

export interface AgentMatrixViewProps {
  api: QiduAPI;
  scopeKey: string;
  papers: readonly Paper[];
  collections: readonly Collection[];
  configured: boolean;
  onChangeScopeKey(next: string): void;
  onOpenPaperPage(paperId: string, page: number): void;
  onOpenSettings(): void;
}

function cleanError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  return cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || fallback;
}

function csvEscape(raw: string): string {
  const safe = raw.replace(/\r?\n/g, ' ');
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function mdCellEscape(raw: string): string {
  return raw.replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|').trim();
}

export function AgentMatrixView({
  api,
  scopeKey,
  papers,
  collections,
  configured,
  onChangeScopeKey,
  onOpenPaperPage,
  onOpenSettings,
}: AgentMatrixViewProps) {
  const [matrix, setMatrix] = useState<AgentMatrixData>({
    scopeKey,
    columns: DEFAULT_AGENT_MATRIX_COLUMNS.map(c => ({ ...c })),
    cells: [],
  });
  const [filterText, setFilterText] = useState('');
  const [extractingPaperIds, setExtractingPaperIds] = useState<Set<string>>(() => new Set());
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);
  const batchAbortRef = useRef(false);

  const [editingCell, setEditingCell] = useState<{ paperId: string; columnId: string } | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editPagesText, setEditPagesText] = useState('');

  const [showColumnEditor, setShowColumnEditor] = useState(false);
  const [draftColumns, setDraftColumns] = useState<AgentMatrixColumn[]>([]);
  const [newColLabel, setNewColLabel] = useState('');
  const [newColHint, setNewColHint] = useState('');

  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadMatrix = useCallback(async () => {
    try {
      const data = await api.agentGetMatrix(scopeKey);
      setMatrix(data);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '读取对比矩阵失败'));
    }
  }, [api, scopeKey]);

  useEffect(() => {
    setErrorMsg('');
    setStatusMsg('');
    setEditingCell(null);
    void loadMatrix();
  }, [loadMatrix]);

  const scopedPapers = useMemo(() => {
    if (scopeKey.startsWith('collection:')) {
      const colId = scopeKey.slice('collection:'.length);
      return papers.filter(p => p.collectionId === colId);
    }
    return [...papers];
  }, [papers, scopeKey]);

  const cellMap = useMemo(() => {
    const map = new Map<string, AgentMatrixCell>();
    for (const cell of matrix.cells) {
      map.set(`${cell.paperId}::${cell.columnId}`, cell);
    }
    return map;
  }, [matrix.cells]);

  const visiblePapers = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return scopedPapers;
    return scopedPapers.filter(paper => {
      const title = (paper.bibliographicTitle || paper.title).toLowerCase();
      if (title.includes(q) || (paper.authors || '').toLowerCase().includes(q) || String(paper.year ?? '').includes(q)) {
        return true;
      }
      return matrix.columns.some(col => {
        const cell = cellMap.get(`${paper.id}::${col.id}`);
        return Boolean(cell && cell.value.toLowerCase().includes(q));
      });
    });
  }, [cellMap, filterText, matrix.columns, scopedPapers]);

  const unfilledPapers = useMemo(() => {
    return scopedPapers.filter(paper =>
      matrix.columns.every(col => !(cellMap.get(`${paper.id}::${col.id}`)?.value.trim())),
    );
  }, [cellMap, matrix.columns, scopedPapers]);

  const extractSinglePaper = async (paperId: string) => {
    if (!configured) {
      onOpenSettings();
      return;
    }
    setErrorMsg('');
    setExtractingPaperIds(prev => new Set(prev).add(paperId));
    try {
      const extracted = await api.agentExtractMatrixRow(scopeKey, paperId);
      setMatrix(current => {
        const nextCells = current.cells.filter(
          c => !(c.paperId === paperId && extracted.some(e => e.columnId === c.columnId)),
        );
        return { ...current, cells: [...nextCells, ...extracted] };
      });
      setStatusMsg(`已完成 1 篇论文的结构化提炼（共写入 ${extracted.length} 列）`);
    } catch (cause) {
      setErrorMsg(cleanError(cause, 'AI 提炼该论文失败'));
    } finally {
      setExtractingPaperIds(prev => {
        const next = new Set(prev);
        next.delete(paperId);
        return next;
      });
    }
  };

  const extractAllUnfilled = async () => {
    if (!configured) {
      onOpenSettings();
      return;
    }
    if (batchProgress || unfilledPapers.length === 0) return;
    batchAbortRef.current = false;
    setErrorMsg('');
    setStatusMsg('');
    const targets = [...unfilledPapers];
    setBatchProgress({ current: 0, total: targets.length });
    let doneCount = 0;
    let failCount = 0;
    for (let i = 0; i < targets.length; i++) {
      if (batchAbortRef.current) break;
      const paper = targets[i];
      setBatchProgress({ current: i + 1, total: targets.length });
      setExtractingPaperIds(prev => new Set(prev).add(paper.id));
      try {
        const extracted = await api.agentExtractMatrixRow(scopeKey, paper.id);
        setMatrix(current => {
          const nextCells = current.cells.filter(
            c => !(c.paperId === paper.id && extracted.some(e => e.columnId === c.columnId)),
          );
          return { ...current, cells: [...nextCells, ...extracted] };
        });
        doneCount++;
      } catch {
        failCount++;
      } finally {
        setExtractingPaperIds(prev => {
          const next = new Set(prev);
          next.delete(paper.id);
          return next;
        });
      }
    }
    setBatchProgress(null);
    setStatusMsg(
      batchAbortRef.current
        ? `已停止批量提炼：成功 ${doneCount} 篇${failCount > 0 ? `，失败 ${failCount} 篇` : ''}`
        : `批量提炼完成：成功 ${doneCount} 篇${failCount > 0 ? `，失败 ${failCount} 篇` : ''}`,
    );
  };

  const startEditCell = (paperId: string, columnId: string) => {
    const existing = cellMap.get(`${paperId}::${columnId}`);
    setEditingCell({ paperId, columnId });
    setEditValue(existing?.value ?? '');
    setEditPagesText(existing?.pages.length ? existing.pages.join(', ') : '');
  };

  const commitEditCell = async () => {
    if (!editingCell) return;
    const { paperId, columnId } = editingCell;
    const pages = editPagesText
      .split(/[,，\s]+/)
      .map(s => Number(s.replace(/^p\.?/i, '').trim()))
      .filter(n => Number.isInteger(n) && n >= 1 && n <= 9999);
    try {
      const saved = await api.agentSaveMatrixCell({
        scopeKey,
        paperId,
        columnId,
        value: editValue,
        pages,
      });
      setMatrix(current => {
        const filtered = current.cells.filter(c => !(c.paperId === paperId && c.columnId === columnId));
        return { ...current, cells: saved.value || saved.pages.length ? [...filtered, saved] : filtered };
      });
      setEditingCell(null);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '保存单元格失败'));
    }
  };

  const openColumnManager = () => {
    setDraftColumns(matrix.columns.map(c => ({ ...c })));
    setNewColLabel('');
    setNewColHint('');
    setShowColumnEditor(true);
  };

  const saveColumns = async () => {
    const nextCols = [...draftColumns];
    if (newColLabel.trim()) {
      nextCols.push({
        id: 'col_' + Date.now().toString(36),
        label: newColLabel.trim().slice(0, 40),
        promptHint: newColHint.trim().slice(0, 200),
      });
    }
    if (nextCols.length === 0) return;
    try {
      const updated = await api.agentSaveMatrixColumns(scopeKey, nextCols);
      setMatrix(updated);
      setShowColumnEditor(false);
      setStatusMsg(`已更新矩阵列结构（共 ${updated.columns.length} 列）`);
    } catch (cause) {
      setErrorMsg(cleanError(cause, '保存矩阵列失败'));
    }
  };

  const exportMarkdown = async () => {
    const header = ['论文', '年份', ...matrix.columns.map(c => c.label)];
    const sep = header.map(() => '---');
    const rows = visiblePapers.map(paper => {
      const title = mdCellEscape(paper.bibliographicTitle || paper.title);
      const cols = matrix.columns.map(col => {
        const cell = cellMap.get(`${paper.id}::${col.id}`);
        if (!cell?.value) return '—';
        const pTag = cell.pages.length ? ` (${cell.pages.map(p => `p.${p}`).join(', ')})` : '';
        return mdCellEscape(cell.value + pTag);
      });
      return [title, String(paper.year ?? ''), ...cols];
    });
    const md = [
      `| ${header.join(' | ')} |`,
      `| ${sep.join(' | ')} |`,
      ...rows.map(r => `| ${r.join(' | ')} |`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(md);
      setStatusMsg(`已复制 Markdown 对比矩阵（${visiblePapers.length} 篇 × ${matrix.columns.length} 列）`);
    } catch {
      setErrorMsg('复制到剪贴板失败');
    }
  };

  const exportLatex = async () => {
    const scopeName = scopeKey === 'library'
      ? 'Literature Comparison Matrix'
      : collections.find(c => `collection:${c.id}` === scopeKey)?.name || 'Literature Comparison Matrix';
    const result = exportMatrixToLatex(matrix.columns, visiblePapers, matrix.cells, scopeName);
    try {
      await navigator.clipboard.writeText(result.combined);
      setStatusMsg(`已复制 LaTeX 对比表 + ${result.citedPaperIds.length} 条 .bib（含 \\cite{}）`);
    } catch {
      setErrorMsg('复制到剪贴板失败');
    }
  };

  const downloadCsv = () => {
    const header = ['论文题名', '作者', '年份', '来源', ...matrix.columns.map(c => c.label)];
    const lines = [header.map(csvEscape).join(',')];
    for (const paper of visiblePapers) {
      const row = [
        paper.bibliographicTitle || paper.title,
        paper.authors || '',
        paper.year ? String(paper.year) : '',
        paper.venue || '',
        ...matrix.columns.map(col => {
          const cell = cellMap.get(`${paper.id}::${col.id}`);
          if (!cell?.value) return '';
          const pTag = cell.pages.length ? ` [${cell.pages.map(p => `p.${p}`).join(', ')}]` : '';
          return cell.value + pTag;
        }),
      ];
      lines.push(row.map(csvEscape).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qidu-matrix-${scopeKey.replace(':', '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg(`已导出 Excel 兼容 CSV（${visiblePapers.length} 篇）`);
  };

  const filledPaperCount = scopedPapers.length - unfilledPapers.length;

  return (
    <div className="agent-matrix-view" aria-label="文献对比矩阵">
      <div className="agent-matrix-toolbar">
        <div className="agent-matrix-toolbar-left">
          <select
            className="agent-matrix-scope-select"
            aria-label="选择对比矩阵专题范围"
            value={scopeKey}
            disabled={batchProgress !== null}
            onChange={event => onChangeScopeKey(event.target.value)}
          >
            <option value="library">全部本地文献（{papers.length} 篇）</option>
            {collections.map(col => (
              <option key={col.id} value={`collection:${col.id}`}>
                专题：{col.name}（{papers.filter(p => p.collectionId === col.id).length} 篇）
              </option>
            ))}
          </select>
          <input
            type="search"
            className="agent-matrix-search"
            value={filterText}
            placeholder="筛选题名、作者或矩阵内容…"
            aria-label="筛选对比矩阵"
            onChange={event => setFilterText(event.target.value)}
          />
          <span className="agent-matrix-stat">
            已提炼 {filledPaperCount} / {scopedPapers.length} 篇
          </span>
        </div>

        <div className="agent-matrix-toolbar-right">
          {batchProgress ? (
            <button
              type="button"
              className="danger"
              onClick={() => { batchAbortRef.current = true; }}
            >
              停止批量 ({batchProgress.current}/{batchProgress.total})
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={unfilledPapers.length === 0 || extractingPaperIds.size > 0}
              title={unfilledPapers.length > 0 ? '逐篇阅读原文并自动填充所有未提炼文献' : '当前范围内文献均已提炼'}
              onClick={() => void extractAllUnfilled()}
            >
              ✦ AI 填充未填 ({unfilledPapers.length})
            </button>
          )}
          <button type="button" onClick={openColumnManager}>管理列 ({matrix.columns.length})</button>
          <button type="button" disabled={visiblePapers.length === 0} onClick={() => void exportMarkdown()}>复制 MD</button>
          <button
            type="button"
            disabled={visiblePapers.length === 0}
            title="复制 booktabs LaTeX 对比表格及完整 .bib 参考文献块"
            onClick={() => void exportLatex()}
          >
            复制 LaTeX
          </button>
          <button type="button" disabled={visiblePapers.length === 0} onClick={downloadCsv}>导出 CSV</button>
        </div>
      </div>

      {showColumnEditor && (
        <div className="agent-matrix-col-editor" role="region" aria-label="自定义对比矩阵列">
          <div className="agent-matrix-col-editor-head">
            <strong>自定义对比维度列（修改后 AI 提炼将按新列规范执行）</strong>
            <button type="button" onClick={() => setShowColumnEditor(false)}>收起</button>
          </div>
          <div className="agent-matrix-col-list">
            {draftColumns.map((col, idx) => (
              <div key={col.id} className="agent-matrix-col-row">
                <input
                  type="text"
                  value={col.label}
                  maxLength={40}
                  aria-label={`列名 ${idx + 1}`}
                  placeholder="列名（如：核心方法）"
                  onChange={event => setDraftColumns(prev => prev.map((c, i) => (i === idx ? { ...c, label: event.target.value } : c)))}
                />
                <input
                  type="text"
                  value={col.promptHint}
                  maxLength={200}
                  aria-label={`提炼提示 ${idx + 1}`}
                  placeholder="AI 提炼指引（如：提取主要数据集、样本量与验证切分）"
                  onChange={event => setDraftColumns(prev => prev.map((c, i) => (i === idx ? { ...c, promptHint: event.target.value } : c)))}
                />
                {draftColumns.length > 1 && (
                  <button
                    type="button"
                    className="is-danger"
                    aria-label={`删除列 ${col.label}`}
                    onClick={() => setDraftColumns(prev => prev.filter((_, i) => i !== idx))}
                  >
                    删除
                  </button>
                )}
              </div>
            ))}
            <div className="agent-matrix-col-row is-new">
              <input
                type="text"
                value={newColLabel}
                maxLength={40}
                placeholder="+ 新列名（如：开源代码 / 算力消耗）"
                onChange={event => setNewColLabel(event.target.value)}
              />
              <input
                type="text"
                value={newColHint}
                maxLength={200}
                placeholder="给 AI 的提炼说明（可选）"
                onChange={event => setNewColHint(event.target.value)}
              />
              <button
                type="button"
                disabled={!newColLabel.trim() || draftColumns.length >= 12}
                onClick={() => {
                  setDraftColumns(prev => [...prev, {
                    id: 'col_' + Date.now().toString(36),
                    label: newColLabel.trim().slice(0, 40),
                    promptHint: newColHint.trim().slice(0, 200),
                  }]);
                  setNewColLabel('');
                  setNewColHint('');
                }}
              >
                + 添加
              </button>
            </div>
          </div>
          <div className="agent-matrix-col-footer">
            <button
              type="button"
              onClick={() => setDraftColumns(DEFAULT_AGENT_MATRIX_COLUMNS.map(c => ({ ...c })))}
            >
              恢复默认 5 列
            </button>
            <button type="button" className="primary" onClick={() => void saveColumns()}>
              保存列配置
            </button>
          </div>
        </div>
      )}

      {(statusMsg || errorMsg) && (
        <div className="agent-matrix-notices">
          {statusMsg && <span className="agent-matrix-status" role="status">✦ {statusMsg}</span>}
          {errorMsg && <span className="agent-matrix-error" role="alert">{errorMsg}</span>}
        </div>
      )}

      <div className="agent-matrix-table-wrap">
        {visiblePapers.length === 0 ? (
          <div className="agent-matrix-empty">
            <p>{scopedPapers.length === 0 ? '当前范围内暂无本地 PDF 文献，请先导入或切换专题。' : '没有符合筛选条件的文献。'}</p>
          </div>
        ) : (
          <table className="agent-matrix-table">
            <thead>
              <tr>
                <th className="is-paper-col">论文与操作</th>
                {matrix.columns.map(col => (
                  <th key={col.id} title={col.promptHint || col.label}>
                    <span>{col.label}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visiblePapers.map(paper => {
                const title = paper.bibliographicTitle || paper.title;
                const rowBusy = extractingPaperIds.has(paper.id);
                return (
                  <tr key={paper.id} className={rowBusy ? 'is-extracting' : ''}>
                    <td className="is-paper-col">
                      <div className="agent-matrix-paper-cell">
                        <button
                          type="button"
                          className="agent-matrix-paper-title"
                          title={`打开《${title}》`}
                          onClick={() => onOpenPaperPage(paper.id, Math.max(1, paper.lastPage || 1))}
                        >
                          {title}
                        </button>
                        <div className="agent-matrix-paper-meta">
                          <span>{[paper.year, paper.venue || paper.authors?.split(/[,;，；]/)[0]].filter(Boolean).join(' · ') || '本地 PDF'}</span>
                          <button
                            type="button"
                            className="agent-matrix-row-run"
                            disabled={rowBusy || batchProgress !== null}
                            onClick={() => void extractSinglePaper(paper.id)}
                          >
                            {rowBusy ? '提炼中…' : '✦ AI 提炼'}
                          </button>
                        </div>
                      </div>
                    </td>
                    {matrix.columns.map(col => {
                      const cell = cellMap.get(`${paper.id}::${col.id}`);
                      const isEditing = editingCell?.paperId === paper.id && editingCell?.columnId === col.id;
                      return (
                        <td key={col.id} className="agent-matrix-data-cell">
                          {isEditing ? (
                            <div className="agent-matrix-cell-editor">
                              <textarea
                                rows={3}
                                autoFocus
                                value={editValue}
                                aria-label={`编辑 ${col.label}`}
                                onChange={event => setEditValue(event.target.value)}
                                onKeyDown={event => {
                                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                                    event.preventDefault();
                                    void commitEditCell();
                                  } else if (event.key === 'Escape') {
                                    setEditingCell(null);
                                  }
                                }}
                              />
                              <div className="agent-matrix-cell-editor-bar">
                                <input
                                  type="text"
                                  value={editPagesText}
                                  placeholder="页码如 3, 7"
                                  aria-label="引用页码"
                                  onChange={event => setEditPagesText(event.target.value)}
                                />
                                <button type="button" onClick={() => setEditingCell(null)}>取消</button>
                                <button type="button" className="primary" onClick={() => void commitEditCell()}>保存</button>
                              </div>
                            </div>
                          ) : (
                            <div
                              className={'agent-matrix-cell-display' + (!cell?.value ? ' is-empty' : '')}
                              role="button"
                              tabIndex={0}
                              title="点击编辑该单元格内容"
                              onClick={() => startEditCell(paper.id, col.id)}
                              onKeyDown={event => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  startEditCell(paper.id, col.id);
                                }
                              }}
                            >
                              <div className="agent-matrix-cell-text">
                                {cell?.value || '点击手动填写，或点左侧 AI 提炼'}
                              </div>
                              {cell && cell.pages.length > 0 && (
                                <div
                                  className="agent-matrix-cell-pages"
                                  onClick={event => event.stopPropagation()}
                                >
                                  {cell.pages.map(pNum => (
                                    <button
                                      key={pNum}
                                      type="button"
                                      className="agent-inline-cite"
                                      title={`跳转到《${title}》第 ${pNum} 页`}
                                      onClick={() => onOpenPaperPage(paper.id, pNum)}
                                    >
                                      p.{pNum}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
