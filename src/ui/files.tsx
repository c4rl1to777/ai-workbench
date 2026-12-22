import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  copyLocalToOPFS,
  getMountState,
  getOpfs,
  mountLocalFolder,
  reauthorizeMount,
  uploadFilesToOPFS,
  type LocalMountState,
} from '../fs/local';
import type { OpfsEntry } from '../workers/opfs';

interface FilesDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function FilesDrawer({ open, onClose }: FilesDrawerProps) {
  const [entries, setEntries] = useState<OpfsEntry[]>([]);
  const [mount, setMount] = useState<LocalMountState>({
    mounted: false,
    authorized: false,
    needsPermission: false,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const opfs = getOpfs();
      const list = await opfs.list('');
      setEntries(list);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const refreshMount = useCallback(async () => {
    try {
      const state = await getMountState();
      setMount(state);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    void refreshMount();
  }, [open, refresh, refreshMount]);

  const handleMount = useCallback(async () => {
    setBusy('mounting');
    setError(null);
    try {
      await mountLocalFolder();
      await refreshMount();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }, [refreshMount]);

  const handleReauthorize = useCallback(async () => {
    setBusy('authorizing');
    setError(null);
    try {
      const ok = await reauthorizeMount();
      if (!ok) setError('Permission denied');
      await refreshMount();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }, [refreshMount]);

  const handleCopyLocal = useCallback(async () => {
    setBusy('copying');
    setError(null);
    setProgress({ done: 0, total: 0 });
    try {
      const res = await copyLocalToOPFS('local', (done, total) => {
        setProgress({ done, total });
      });
      setProgress({ done: res.copied, total: res.total });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const handleFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setBusy('uploading');
      setError(null);
      try {
        await uploadFilesToOPFS(files, 'uploads');
        await refresh();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  const onDrop = useCallback(
    (ev: DragEvent) => {
      ev.preventDefault();
      setDragOver(false);
      const files = ev.dataTransfer?.files;
      if (files && files.length > 0) {
        void handleFiles(Array.from(files));
      }
    },
    [handleFiles],
  );

  const onDragOver = useCallback((ev: DragEvent) => {
    ev.preventDefault();
    setDragOver(true);
  }, []);

  const onDragLeave = useCallback(() => {
    setDragOver(false);
  }, []);

  const onPick = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const onSelect = useCallback(async (entry: OpfsEntry) => {
    setSelected(entry.path);
    setPreview(null);
    if (entry.kind !== 'file') return;
    try {
      const opfs = getOpfs();
      const text = await opfs.readText(entry.path);
      setPreview(text.slice(0, 4096));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const onDownload = useCallback(
    async (entry: OpfsEntry) => {
      if (entry.kind !== 'file') return;
      setBusy('downloading');
      setError(null);
      try {
        const opfs = getOpfs();
        const bytes = await opfs.read(entry.path);
        const blob = new Blob([bytes as unknown as BlobPart]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = entry.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const onDelete = useCallback(
    async (entry: OpfsEntry) => {
      setBusy('deleting');
      setError(null);
      try {
        const opfs = getOpfs();
        await opfs.delete(entry.path, true);
        if (selected === entry.path) {
          setSelected(null);
          setPreview(null);
        }
        await refresh();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [refresh, selected],
  );

  const onInputChange = useCallback(
    (ev: Event) => {
      const input = ev.currentTarget as HTMLInputElement;
      if (input.files && input.files.length > 0) {
        void handleFiles(Array.from(input.files));
        input.value = '';
      }
    },
    [handleFiles],
  );

  if (!open) return null;

  return (
    <aside class="files-drawer" aria-label="File Explorer">
      <header class="files-drawer-header">
        <span>Files</span>
        <button type="button" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>

      <section class="files-mount">
        {!mount.mounted && (
          <button type="button" onClick={handleMount} disabled={busy !== null}>
            Mount local folder
          </button>
        )}
        {mount.mounted && (
          <div class="files-mount-info">
            <span>{mount.name}</span>
            {mount.needsPermission && (
              <button
                type="button"
                onClick={handleReauthorize}
                disabled={busy !== null}
              >
                Re-authorize
              </button>
            )}
            {mount.authorized && (
              <button
                type="button"
                onClick={handleCopyLocal}
                disabled={busy !== null}
              >
                Copy to OPFS
              </button>
            )}
          </div>
        )}
        {progress && (
          <div class="files-progress">
            {progress.done}/{progress.total}
          </div>
        )}
      </section>

      <section
        class={`files-dropzone${dragOver ? ' drag-over' : ''}`}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
      >
        <p>Drop files here to upload to OPFS</p>
        <button type="button" onClick={onPick} disabled={busy !== null}>
          Choose files
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={onInputChange}
        />
      </section>

      {error && <div class="files-error">{error}</div>}

      <ul class="files-list">
        {entries.map((entry) => (
          <li
            key={entry.path}
            class={`files-entry files-${entry.kind}${
              selected === entry.path ? ' selected' : ''
            }`}
            onClick={() => void onSelect(entry)}
          >
            <span class="files-name">{entry.path}</span>
            {entry.kind === 'file' && (
              <span class="files-size">{entry.size} B</span>
            )}
            {entry.kind === 'file' && (
              <button
                type="button"
                class="files-download"
                onClick={(ev) => {
                  ev.stopPropagation();
                  void onDownload(entry);
                }}
                disabled={busy !== null}
                aria-label={`Download ${entry.path}`}
                title="Download"
              >
                ↓
              </button>
            )}
            <button
              type="button"
              class="files-delete"
              onClick={(ev) => {
                ev.stopPropagation();
                void onDelete(entry);
              }}
              disabled={busy !== null}
              aria-label={`Delete ${entry.path}`}
            >
              ×
            </button>
          </li>
        ))}
        {entries.length === 0 && <li class="files-empty">No files</li>}
      </ul>

      {preview !== null && (
        <pre class="files-preview">{preview}</pre>
      )}
    </aside>
  );
}