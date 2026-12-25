import { useEffect, useState } from 'preact/hooks';
import { registry } from '../sandbox/registry';
import type { SandboxManifest } from '../sandbox/manifest';
import {
  fileIndexerManifest,
  fileIndexerScript,
} from '../sandbox/seeds/file-indexer';
import {
  textSummarizerManifest,
  textSummarizerScript,
} from '../sandbox/seeds/text-summarizer';
import { transcriberManifest, transcriberScript } from '../sandbox/seeds/transcriber';

const SEEDS: Array<{ manifest: SandboxManifest; script: string }> = [
  { manifest: fileIndexerManifest, script: fileIndexerScript },
  { manifest: textSummarizerManifest, script: textSummarizerScript },
  { manifest: transcriberManifest, script: transcriberScript },
];

interface SandboxesPanelProps {
  onClose?: () => void;
}

export function SandboxesPanel({ onClose }: SandboxesPanelProps = {}) {
  const [items, setItems] = useState<SandboxManifest[]>([]);
  const [selected, setSelected] = useState<SandboxManifest | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      setItems(await registry.list());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function seed() {
    try {
      for (const s of SEEDS) {
        await registry.register(s);
      }
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }

  async function onDelete(id: string) {
    try {
      await registry.unregister(id);
      if (selected?.id === id) setSelected(null);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }

  async function onDuplicate(id: string) {
    try {
      const newId = `${id}-copy-${Date.now().toString(36)}`;
      const copy = await registry.duplicate(id, newId);
      await refresh();
      setSelected(copy);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div class="sandboxes-panel">
      <header class="sandboxes-panel-header">
        <span>Sandboxes</span>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close">
            ×
          </button>
        )}
      </header>
      <div class="sandboxes-toolbar">
        <button type="button" onClick={() => void refresh()}>
          Refresh
        </button>
        <button type="button" onClick={() => void seed()}>
          Install seeds
        </button>
      </div>
      {error && <div class="sandboxes-error">{error}</div>}
      <ul class="sandboxes-list">
        {items.map((m) => (
          <li key={m.id} class="sandboxes-item">
            <button type="button" onClick={() => setSelected(m)}>
              {m.name} <span class="sandboxes-version">v{m.version}</span>
            </button>
            <button type="button" onClick={() => void onDuplicate(m.id)}>
              Duplicate
            </button>
            <button type="button" onClick={() => void onDelete(m.id)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
      {selected && (
        <pre class="sandboxes-manifest">
          {JSON.stringify(selected, null, 2)}
        </pre>
      )}
    </div>
  );
}