import { useEffect, useState } from 'preact/hooks';
import { FilesDrawer } from '../ui/files';
import { SandboxesPanel } from '../ui/sandboxes';
import { ChatPanel } from '../ui/chat';
import { TaskManager } from '../ui/tasks';

export function App() {
  const [status, setStatus] = useState<string>('ping pending…');
  const [filesOpen, setFilesOpen] = useState<boolean>(false);
  const [sandboxesOpen, setSandboxesOpen] = useState<boolean>(false);

  useEffect(() => {
    const onPing = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pongAt: number }>).detail;
      if (detail && typeof detail.pongAt === 'number') {
        setStatus(`ping ok @ ${detail.pongAt}`);
      }
    };
    window.addEventListener('hauki:ping', onPing);
    return () => window.removeEventListener('hauki:ping', onPing);
  }, []);

  return (
    <div class="app-shell">
      <header class="app-header">
        <span>hauki</span>
        <button type="button" onClick={() => setFilesOpen((v) => !v)}>
          Files
        </button>
        <button type="button" onClick={() => setSandboxesOpen((v) => !v)}>
          Sandboxes
        </button>
      </header>
      <main class="app-panes">
        <section class="pane pane-left">
          <ChatPanel />
        </section>
        <section class="pane pane-center">
          <TaskManager />
        </section>
        <section class="pane pane-right" />
      </main>
      {sandboxesOpen && (
        <div class="sandboxes-drawer">
          <SandboxesPanel onClose={() => setSandboxesOpen(false)} />
        </div>
      )}
      <FilesDrawer open={filesOpen} onClose={() => setFilesOpen(false)} />
      <footer class="app-status">status: {status}</footer>
    </div>
  );
}