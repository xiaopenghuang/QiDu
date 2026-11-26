import type { AgentToolArtifact } from '../../../../shared/contracts';

function formatArtifactSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function AgentArtifactShelf({
  artifacts,
  onOpenArtifact,
  onPreviewImage,
}: {
  artifacts: readonly AgentToolArtifact[] | undefined;
  onOpenArtifact(relPath: string, mode: 'open' | 'reveal'): void;
  onPreviewImage(artifact: AgentToolArtifact): void;
}) {
  if (!artifacts || artifacts.length === 0) return null;
  const images = artifacts.filter(a => a.kind === 'image' && a.previewDataUrl);
  const others = artifacts.filter(a => !(a.kind === 'image' && a.previewDataUrl));
  return (
    <div className="agent-artifact-shelf" aria-label="生成产物预览">
      {images.length > 0 && (
        <div className="agent-artifact-images">
          {images.map(art => (
            <figure key={art.relPath} className="agent-artifact-img-card">
              <button
                type="button"
                className="agent-artifact-img-trigger"
                title={`放大查看 ${art.relPath}`}
                onClick={() => onPreviewImage(art)}
              >
                <img src={art.previewDataUrl} alt={art.name} />
              </button>
              <figcaption className="agent-artifact-img-foot">
                <span className="agent-artifact-name" title={art.relPath}>{art.name}</span>
                <div className="agent-artifact-mini-btns">
                  <button type="button" onClick={() => onOpenArtifact(art.relPath, 'open')}>打开</button>
                  <button type="button" onClick={() => onOpenArtifact(art.relPath, 'reveal')}>目录</button>
                </div>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="agent-artifact-files">
          {others.map(art => (
            <div key={art.relPath} className={'agent-artifact-file-chip is-' + art.kind}>
              <span className="agent-artifact-file-badge">{art.kind === 'pdf' ? 'PDF' : 'FILE'}</span>
              <span className="agent-artifact-file-name" title={art.relPath}>
                {art.name} <small>({formatArtifactSize(art.sizeBytes)})</small>
              </span>
              <button type="button" className="agent-artifact-open-btn" onClick={() => onOpenArtifact(art.relPath, 'open')}>
                {art.kind === 'pdf' ? '打开 PDF' : '打开'}
              </button>
              <button type="button" onClick={() => onOpenArtifact(art.relPath, 'reveal')}>目录</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AgentArtifactLightbox({
  artifact,
  onOpenArtifact,
  onClose,
}: {
  artifact: AgentToolArtifact | null;
  onOpenArtifact(relPath: string, mode: 'open' | 'reveal'): void;
  onClose(): void;
}) {
  if (!artifact || !artifact.previewDataUrl) return null;
  return (
    <div
      className="agent-artifact-lightbox"
      role="dialog"
      aria-label={`预览图片 ${artifact.name}`}
      onClick={onClose}
    >
      <div className="agent-artifact-lightbox-inner" onClick={e => e.stopPropagation()}>
        <div className="agent-artifact-lightbox-head">
          <strong>{artifact.relPath}</strong>
          <div className="agent-artifact-mini-btns">
            <button type="button" onClick={() => onOpenArtifact(artifact.relPath, 'open')}>用系统查看</button>
            <button type="button" onClick={() => onOpenArtifact(artifact.relPath, 'reveal')}>打开所在目录</button>
            <button type="button" className="primary" onClick={onClose}>关闭</button>
          </div>
        </div>
        <img src={artifact.previewDataUrl} alt={artifact.name} />
      </div>
    </div>
  );
}
