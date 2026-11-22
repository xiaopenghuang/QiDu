import type { BibliographicMetadata, MetadataLookup, PaperPatch } from '../../../shared/contracts';
import { bibliographyTypeNames, bibliographyVersionNames, metadataDifferences, metadataSourceNames } from './metadata-editor';
import './metadata-candidates.css';
export function MetadataCandidates({ result, current, disabled, onSelect, onClose }: { result: MetadataLookup; current: PaperPatch; disabled: boolean; onSelect(metadata: BibliographicMetadata): void; onClose(): void }) {
  return <section className="metadata-candidates" aria-label="书目信息候选">
    <div className="candidate-heading"><strong>{metadataSourceNames[result.source]}{result.source === 'pdf' ? '结果' : '查询结果'}</strong><button type="button" aria-label="关闭书目候选" disabled={disabled} onClick={onClose}>×</button></div>
    {result.warnings?.map((warning, index) => <p className="metadata-notice" role="alert" key={index}>{warning}</p>)}
    {result.notices?.map((notice, index) => <p className="metadata-notice" role="status" key={'notice-' + index}>{notice}</p>)}
    {!result.candidates.length && <p role="status">{result.source === 'pdf' ? '未识别出可靠书目信息，可手动填写题名或 DOI。' : '未确认本文，可修改 DOI 或题名后重试。'}</p>}
    {result.candidates.map((metadata, index) => {
      const differences = metadataDifferences(current, metadata, result.source);
      const details = metadata.bibliography;
      const removedDoi = differences.find(item => item.field === 'doi' && item.before && !item.after);
      return <article key={index} aria-label={'书目候选 ' + (index + 1)}>
        <strong>{metadata.title || 'PDF 部分书目信息'}</strong><p>{metadata.authors}</p>
        <p>{[metadata.venue, metadata.year, metadata.doi].filter(Boolean).join(' · ')}</p>
        {details && <p>{[bibliographyTypeNames[details.type], bibliographyVersionNames[details.version], details.source ? metadataSourceNames[details.source] : ''].filter(Boolean).join(' · ')}</p>}
        {removedDoi && <p className="metadata-notice">此版本没有 DOI，采用后将清除当前 DOI：{removedDoi.before}。不会沿用预印本标识。</p>}
        {differences.length ? <dl className="metadata-differences" aria-label="当前与候选差异">{differences.map(item => <div key={item.field}>
          <dt>{item.label}</dt><dd><span className="difference-label">当前</span><span>{item.before || '未填写'}</span></dd>
          <dd><span className="difference-label">采用后</span><span>{item.after || '清空（该版本未提供）'}</span></dd>
        </div>)}</dl> : <p>与当前书目信息一致。</p>}
        <button type="button" disabled={disabled} onClick={() => onSelect(metadata)}>采用此信息</button>
      </article>;
    })}
    {!!result.candidates.length && <p>采用仅修改草稿，保存信息后生效。</p>}
  </section>;
}
