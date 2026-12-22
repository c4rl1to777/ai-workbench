import { useEffect } from 'preact/hooks';
import type { SandboxManifest } from '../sandbox/manifest';

export interface SandboxPreviewProps {
  manifest: SandboxManifest;
  script: string;
  byteSize: number;
  scriptLineCount: number;
  onInstall: () => void;
  onReject: () => void;
}

export function SandboxPreview({
  manifest,
  script,
  byteSize,
  scriptLineCount,
  onInstall,
  onReject,
}: SandboxPreviewProps) {
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onReject();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onReject]);

  const onBackdropClick = (ev: MouseEvent) => {
    if (ev.target === ev.currentTarget) {
      onReject();
    }
  };

  return (
    <div
      class="sandbox-preview-backdrop"
      style={{
        position: 'fixed',
        inset: '0',
        background: 'rgba(0, 0, 0, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onClick={onBackdropClick}
    >
      <div
        class="sandbox-preview-modal"
        style={{
          background: '#1e1e1e',
          color: '#e0e0e0',
          borderRadius: '8px',
          padding: '20px',
          maxWidth: '720px',
          width: '90%',
          maxHeight: '85vh',
          overflowY: 'auto',
          boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
        }}
      >
        <h2 style={{ marginTop: 0 }}>
          Install new sandbox: {manifest.id} v{manifest.version}
        </h2>

        <div class="sandbox-preview-manifest">
          <p>
            <strong>Name:</strong> {manifest.name}
          </p>
          <p>
            <strong>Description:</strong> {manifest.description}
          </p>
          <p>
            <strong>Entry:</strong> <code>{manifest.entry}</code>
          </p>
          <div>
            <strong>Permissions:</strong>{' '}
            {manifest.permissions.map((perm) => {
              const isNet = perm.startsWith('net:');
              const isScoped = perm.split(':').length > 2;
              return (
                <span
                  key={perm}
                  class="permission-badge"
                  style={{
                    display: 'inline-block',
                    padding: '2px 8px',
                    margin: '2px 4px 2px 0',
                    borderRadius: '4px',
                    fontSize: '12px',
                    background: isNet ? '#8a5a00' : '#2d4a2d',
                    color: isNet ? '#ffd27f' : '#a8e6a8',
                    border: isNet
                      ? '1px solid #ffb84d'
                      : '1px solid #4a8a4a',
                    fontStyle: isScoped ? 'italic' : 'normal',
                  }}
                  title={isScoped ? 'path-scoped permission' : undefined}
                >
                  {perm}
                </span>
              );
            })}
          </div>
        </div>

        <div class="sandbox-preview-script" style={{ marginTop: '16px' }}>
          <div style={{ marginBottom: '4px', fontSize: '12px', color: '#aaa' }}>
            {scriptLineCount} lines / {byteSize} bytes
          </div>
          <pre
            style={{
              fontFamily: 'monospace',
              fontSize: '12px',
              background: '#111',
              padding: '12px',
              borderRadius: '4px',
              maxHeight: '40vh',
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {script}
          </pre>
        </div>

        <div
          class="sandbox-preview-actions"
          style={{
            marginTop: '20px',
            display: 'flex',
            gap: '12px',
            justifyContent: 'flex-end',
          }}
        >
          <button
            type="button"
            onClick={onReject}
            style={{
              padding: '8px 16px',
              background: '#8a2d2d',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
          >
            Reject
          </button>
          <button
            type="button"
            onClick={onInstall}
            style={{
              padding: '8px 16px',
              background: '#2d7a2d',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              cursor: 'pointer',
            }}
          >
            Install
          </button>
        </div>
      </div>
    </div>
  );
}