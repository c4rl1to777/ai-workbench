import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { h } from 'preact';
import htm from 'htm';
import { getOpfs } from '../fs/local';
import type { OpfsEntry } from '../workers/opfs';

const html = htm.bind(h);

interface MiniBrowserProps {
  onClose: () => void;
}

interface Geometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

const INITIAL_W = 520;
const INITIAL_H = 420;
const MIN_W = 320;
const MIN_H = 220;

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'];
const TEXT_EXT = ['.txt', '.md', '.json', '.css', '.js', '.ts'];

function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

function normalizePath(p: string): string {
  let s = (p || '').trim();
  if (s === '' || s === '/') return '';
  if (s.startsWith('/')) s = s.slice(1);
  if (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

function baseName(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function MiniBrowser({ onClose }: MiniBrowserProps) {
  const [geom, setGeom] = useState<Geometry>(() => ({
    x: Math.max(0, Math.round((window.innerWidth - INITIAL_W) / 2)),
    y: Math.max(0, Math.round((window.innerHeight - INITIAL_H) / 2)),
    w: INITIAL_W,
    h: INITIAL_H,
  }));

  const [pathInput, setPathInput] = useState<string>('');
  const [currentPath, setCurrentPath] = useState<string>('');
  const [history, setHistory] = useState<string[]>([]);

  const [entries, setEntries] = useState<OpfsEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [htmlUrl, setHtmlUrl] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [downloadInfo, setDownloadInfo] = useState<{
    name: string;
    url: string;
  } | null>(null);

  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const resizeRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  const revokeAll = useCallback(() => {
    setHtmlUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return null;
    });
    setImageUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return null;
    });
    setDownloadInfo((d) => {
      if (d) URL.revokeObjectURL(d.url);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      revokeAll();
    };
  }, [revokeAll]);

  const navigate = useCallback(
    async (rawPath: string, pushHistory: boolean) => {
      const target = normalizePath(rawPath);
      if (pushHistory) {
        setHistory((h) => [...h, currentPath]);
      }
      setCurrentPath(target);
      setPathInput(target);
      setError(null);
      setEntries([]);
      setTextContent(null);
      revokeAll();
      setLoading(true);

      try {
        const opfs = getOpfs();
        const ext = extOf(target);

        if (target === '' || ext === '') {
          const list = await opfs.list(target);
          setEntries(list);
          setLoading(false);
          return;
        }

        if (ext === '.html' || ext === '.htm') {
          const bytes = await opfs.read(target);
          const blob = new Blob([bytes as unknown as BlobPart], {
            type: 'text/html',
          });
          const url = URL.createObjectURL(blob);
          setHtmlUrl(url);
          setLoading(false);
          return;
        }

        if (IMAGE_EXT.includes(ext)) {
          const bytes = await opfs.read(target);
          const mime =
            ext === '.svg'
              ? 'image/svg+xml'
              : ext === '.png'
                ? 'image/png'
                : ext === '.gif'
                  ? 'image/gif'
                  : ext === '.webp'
                    ? 'image/webp'
                    : 'image/jpeg';
          const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
          const url = URL.createObjectURL(blob);
          setImageUrl(url);
          setLoading(false);
          return;
        }

        if (TEXT_EXT.includes(ext)) {
          const text = await opfs.readText(target);
          setTextContent(text);
          setLoading(false);
          return;
        }

        const bytes = await opfs.read(target);
        const blob = new Blob([bytes as unknown as BlobPart]);
        const url = URL.createObjectURL(blob);
        setDownloadInfo({ name: baseName(target), url });
        setLoading(false);
      } catch (e) {
        setError((e as Error).message);
        setLoading(false);
      }
    },
    [currentPath, revokeAll],
  );

  useEffect(() => {
    void navigate('', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onGo = useCallback(() => {
    void navigate(pathInput, true);
  }, [navigate, pathInput]);

  const onBack = useCallback(() => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    void navigate(prev, false);
  }, [history, navigate]);

  const onEntryClick = useCallback(
    (entry: OpfsEntry) => {
      if (entry.kind === 'directory') {
        void navigate(entry.path, true);
      } else {
        void navigate(entry.path, true);
      }
    },
    [navigate],
  );

  const onTitleMouseDown = useCallback(
    (ev: MouseEvent) => {
      if ((ev.target as HTMLElement).closest('.mini-browser-close')) return;
      ev.preventDefault();
      dragRef.current = { dx: ev.clientX - geom.x, dy: ev.clientY - geom.y };
      const onMove = (e: MouseEvent) => {
        const d = dragRef.current;
        if (!d) return;
        setGeom((g) => ({
          ...g,
          x: e.clientX - d.dx,
          y: e.clientY - d.dy,
        }));
      };
      const onUp = () => {
        dragRef.current = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [geom.x, geom.y],
  );

  const onResizeMouseDown = useCallback(
    (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      resizeRef.current = { x: ev.clientX, y: ev.clientY, w: geom.w, h: geom.h };
      const onMove = (e: MouseEvent) => {
        const r = resizeRef.current;
        if (!r) return;
        const nw = Math.max(MIN_W, r.w + (e.clientX - r.x));
        const nh = Math.max(MIN_H, r.h + (e.clientY - r.y));
        setGeom((g) => ({ ...g, w: nw, h: nh }));
      };
      const onUp = () => {
        resizeRef.current = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [geom.w, geom.h],
  );

  const onDownloadClick = useCallback(() => {
    if (!downloadInfo) return;
    const a = document.createElement('a');
    a.href = downloadInfo.url;
    a.download = downloadInfo.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [downloadInfo]);

  const displayPath = currentPath === '' ? '/' : `/${currentPath}`;

  return html`
    <div
      class="mini-browser"
      style=${{
        left: `${geom.x}px`,
        top: `${geom.y}px`,
        width: `${geom.w}px`,
        height: `${geom.h}px`,
      }}
    >
      <div class="mini-browser-title" onMouseDown=${onTitleMouseDown}>
        <span class="mini-browser-label">Browser</span>
        <span class="mini-browser-path">${displayPath}</span>
        <button
          type="button"
          class="mini-browser-close"
          onClick=${onClose}
          aria-label="Close"
        >
          ×
        </button>
      </div>

      <div class="mini-browser-toolbar">
        <button type="button" onClick=${onBack} disabled=${history.length === 0}>
          Back
        </button>
        <input
          type="text"
          class="mini-browser-input"
          value=${pathInput}
          onInput=${(ev: Event) =>
            setPathInput((ev.currentTarget as HTMLInputElement).value)}
          onKeyDown=${(ev: KeyboardEvent) => {
            if (ev.key === 'Enter') onGo();
          }}
          placeholder="/"
        />
        <button type="button" onClick=${onGo}>
          Go
        </button>
        <select class="mini-browser-source" disabled>
          <option>Source: OPFS</option>
        </select>
      </div>

      <div class="mini-browser-content">
        ${loading && html`<div class="mini-browser-loading">Loading…</div>`}
        ${error && html`<div class="mini-browser-error">${error}</div>`}
        ${!loading &&
        !error &&
        htmlUrl &&
        html`<iframe class="mini-browser-frame" src=${htmlUrl}></iframe>`}
        ${!loading &&
        !error &&
        imageUrl &&
        html`<img class="mini-browser-image" src=${imageUrl} alt=${baseName(currentPath)} />`}
        ${!loading &&
        !error &&
        textContent !== null &&
        html`<pre class="mini-browser-text">${textContent}</pre>`}
        ${!loading &&
        !error &&
        downloadInfo &&
        html`<div class="mini-browser-download">
          <button type="button" onClick=${onDownloadClick}>Download</button>
        </div>`}
        ${!loading &&
        !error &&
        !htmlUrl &&
        !imageUrl &&
        textContent === null &&
        !downloadInfo &&
        html`<table class="mini-browser-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Size</th>
              <th>Kind</th>
            </tr>
          </thead>
          <tbody>
            ${entries.map(
              (entry) => html`
                <tr key=${entry.path} onClick=${() => onEntryClick(entry)}>
                  <td class="mini-browser-name">${entry.name}</td>
                  <td>${entry.kind === 'file' ? `${entry.size} B` : ''}</td>
                  <td>${entry.kind}</td>
                </tr>
              `,
            )}
            ${entries.length === 0 &&
            html`<tr>
              <td colspan="3" class="mini-browser-empty">Empty directory</td>
            </tr>`}
          </tbody>
        </table>`}
      </div>

      <div class="mini-browser-resize" onMouseDown=${onResizeMouseDown}></div>
    </div>
  `;
}