import { Fragment, useMemo, type ReactNode } from 'react';
import type { AgentCitation, AgentScope, Paper } from '../../../shared/contracts';
import { parseScholarlyMarkdown, type MarkdownInline } from './agent-markdown-parser';

export interface AgentMarkdownProps {
  content: string;
  citations?: readonly AgentCitation[];
  papers?: readonly Paper[];
  scope?: AgentScope;
  streaming?: boolean;
  onOpenCitation?(citation: AgentCitation): void;
}

function resolveCitationTarget(
  paperId: string | undefined,
  page: number,
  citations: readonly AgentCitation[] | undefined,
  papers: readonly Paper[] | undefined,
  scope: AgentScope | undefined,
): AgentCitation | null {
  const findTitle = (id: string): string => {
    const fromCite = citations?.find(c => c.paperId === id)?.paperTitle;
    if (fromCite) return fromCite;
    const fromPaper = papers?.find(p => p.id === id);
    if (fromPaper) return fromPaper.bibliographicTitle || fromPaper.title;
    return '对应论文';
  };

  if (paperId) {
    return { paperId, paperTitle: findTitle(paperId), page };
  }

  if (scope?.kind === 'paper') {
    return { paperId: scope.paperId, paperTitle: findTitle(scope.paperId), page };
  }

  if (citations && citations.length > 0) {
    const exactPageMatches = citations.filter(c => c.page === page);
    const uniqueExactPapers = new Set(exactPageMatches.map(c => c.paperId));
    if (uniqueExactPapers.size === 1) {
      const match = exactPageMatches[0];
      return { paperId: match.paperId, paperTitle: match.paperTitle, page };
    }
    const uniqueAllPapers = new Set(citations.map(c => c.paperId));
    if (uniqueAllPapers.size === 1) {
      const only = citations[0];
      return { paperId: only.paperId, paperTitle: only.paperTitle, page };
    }
    if (exactPageMatches.length > 0) {
      const first = exactPageMatches[0];
      return { paperId: first.paperId, paperTitle: first.paperTitle, page };
    }
  }

  return null;
}

export function AgentMarkdown({
  content,
  citations,
  papers,
  scope,
  streaming = false,
  onOpenCitation,
}: AgentMarkdownProps) {
  const blocks = useMemo(() => parseScholarlyMarkdown(content), [content]);

  const renderInlines = (tokens: readonly MarkdownInline[], keyPrefix: string): ReactNode[] => {
    return tokens.map((token, idx) => {
      const key = `${keyPrefix}-${idx}`;
      switch (token.type) {
        case 'text':
          return <Fragment key={key}>{token.text}</Fragment>;
        case 'strong':
          return <strong key={key}>{renderInlines(token.children, key)}</strong>;
        case 'em':
          return <em key={key}>{renderInlines(token.children, key)}</em>;
        case 'strike':
          return <del key={key}>{renderInlines(token.children, key)}</del>;
        case 'code':
          return <code key={key} className="agent-md-inline-code">{token.code}</code>;
        case 'link':
          return (
            <a
              key={key}
              className="agent-md-link"
              href={token.href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {token.label}
            </a>
          );
        case 'citation': {
          const resolved = resolveCitationTarget(token.paperId, token.page, citations, papers, scope);
          if (resolved && onOpenCitation) {
            return (
              <button
                key={key}
                type="button"
                className="agent-inline-cite"
                title={`跳转到《${resolved.paperTitle}》第 ${resolved.page} 页`}
                onClick={() => onOpenCitation(resolved)}
              >
                {token.label}
              </button>
            );
          }
          return (
            <span key={key} className="agent-inline-cite is-static">
              {token.label}
            </span>
          );
        }
      }
    });
  };

  if (blocks.length === 0) {
    return streaming ? (
      <div className="agent-md">
        <span className="agent-streaming-cursor" aria-hidden="true" />
      </div>
    ) : null;
  }

  return (
    <div className="agent-md">
      {blocks.map((block, bIdx) => {
        const key = `b-${bIdx}`;
        const isLast = bIdx === blocks.length - 1;
        switch (block.type) {
          case 'heading': {
            const cls = `agent-md-heading is-h${block.level}`;
            return (
              <div key={key} role="heading" aria-level={Math.min(6, block.level + 2)} className={cls}>
                {renderInlines(block.inlines, key)}
              </div>
            );
          }
          case 'hr':
            return <hr key={key} className="agent-md-hr" />;
          case 'code':
            return (
              <div key={key} className="agent-md-code-block">
                {block.language && <span className="agent-md-code-lang">{block.language}</span>}
                <pre><code>{block.code}</code></pre>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote key={key} className="agent-md-quote">
                {block.lines.map((lineTokens, lIdx) => (
                  <p key={`${key}-q-${lIdx}`}>
                    {lineTokens.length > 0 ? renderInlines(lineTokens, `${key}-q-${lIdx}`) : '\u00A0'}
                  </p>
                ))}
              </blockquote>
            );
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag key={key} className="agent-md-list" start={block.ordered ? block.start : undefined}>
                {block.items.map((itemTokens, iIdx) => (
                  <li key={`${key}-li-${iIdx}`}>
                    {renderInlines(itemTokens, `${key}-li-${iIdx}`)}
                  </li>
                ))}
              </Tag>
            );
          }
          case 'table':
            return (
              <div key={key} className="agent-md-table-wrap">
                <table className="agent-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((cell, cIdx) => (
                        <th key={`${key}-th-${cIdx}`} style={{ textAlign: block.alignments[cIdx] ?? 'left' }}>
                          {renderInlines(cell, `${key}-th-${cIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cell, cIdx) => (
                          <td key={`${key}-td-${rIdx}-${cIdx}`} style={{ textAlign: block.alignments[cIdx] ?? 'left' }}>
                            {renderInlines(cell, `${key}-td-${rIdx}-${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'paragraph':
            return (
              <p key={key} className="agent-md-p">
                {block.lines.map((lineTokens, lIdx) => (
                  <Fragment key={`${key}-ln-${lIdx}`}>
                    {lIdx > 0 && <br />}
                    {renderInlines(lineTokens, `${key}-ln-${lIdx}`)}
                  </Fragment>
                ))}
                {streaming && isLast && <span className="agent-streaming-cursor" aria-hidden="true" />}
              </p>
            );
        }
      })}
      {streaming && blocks[blocks.length - 1]?.type !== 'paragraph' && (
        <span className="agent-streaming-cursor" aria-hidden="true" />
      )}
    </div>
  );
}
