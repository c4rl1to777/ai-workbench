import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { FilesDrawer } from '../ui/files';
import { SandboxesPanel } from '../ui/sandboxes';
import { ChatPanel } from '../ui/chat';
import { TaskManager } from '../ui/tasks';
import { SettingsDialog } from '../ui/settings-dialog';
import { MiniBrowser } from '../ui/mini-browser';
import { queue } from '../sandbox/queue';
import { getBus } from '../shared/bus';

const LS_KEY = 'hauki:layout:v1';

interface LayoutState {
  sidebarOpen: boolean;
  sidebarWidth: number;
  tasksOpen: boolean;
  tasksWidth: number;
}

const DEFAULT_LAYOUT: LayoutState = {
  sidebarOpen: true,
  sidebarWidth: 240,
  tasksOpen: true,
  tasksWidth: 340,
};

const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;
const TASKS_MIN = 260;
const TASKS_MAX = 560;

function loadLayout(): LayoutState {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { ...DEFAULT_LAYOUT };
    const parsed = JSON.parse(raw) as Partial<LayoutState>;
    return {
      sidebarOpen:
        typeof parsed.sidebarOpen === 'boolean'
          ? parsed.sidebarOpen
          : DEFAULT_LAYOUT.sidebarOpen,
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, parsed.sidebarWidth))
          : DEFAULT_LAYOUT.sidebarWidth,
      tasksOpen:
        typeof parsed.tasksOpen === 'boolean'
          ? parsed.tasksOpen
          : DEFAULT_LAYOUT.tasksOpen,
      tasksWidth:
        typeof parsed.tasksWidth === 'number'
          ? Math.min(TASKS_MAX, Math.max(TASKS_MIN, parsed.tasksWidth))
          : DEFAULT_LAYOUT.tasksWidth,
    };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

function saveLayout(state: LayoutState): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota / privacy errors */
  }
}

export function App() {
  const [status, setStatus] = useState<string>('ping pending…');
  const [filesOpen, setFilesOpen] = useState<boolean>(false);
  const [sandboxesOpen, setSandboxesOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [browserOpen, setBrowserOpen] = useState<boolean>(false);
  const [layout, setLayout] = useState<LayoutState>(() => loadLayout());
  const [taskCount, setTaskCount] = useState<number>(0);
  const [activeTasks, setActiveTasks] = useState<number>(0);
  const dragRef = useRef<{
    kind: 'sidebar' | 'tasks';
    startX: number;
    startWidth: number;
  } | null>(null);

  useEffect(() => {
    saveLayout(layout);
  }, [layout]);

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

  // Track task counts for the Tasks badge.
  useEffect(() => {
    let cancelled = false;
    const recount = async () => {
      try {
        const all = await queue.list();
        if (cancelled) return;
        setTaskCount(all.length);
        setActiveTasks(
          all.filter(
            (t) =>
              t.status === 'pending' ||
              t.status === 'claimed' ||
              t.status === 'running',
          ).length,
        );
      } catch {
        /* ignore */
      }
    };
    void recount();
    const bus = getBus();
    const unsub = bus.subscribe('task:updated', () => {
      void recount();
    });
    const timer = setInterval(() => void recount(), 5000);
    return () => {
      cancelled = true;
      unsub();
      clearInterval(timer);
    };
  }, []);

  const startDrag = useCallback(
    (kind: 'sidebar' | 'tasks', ev: MouseEvent) => {
      ev.preventDefault();
      const startWidth =
        kind === 'sidebar' ? layout.sidebarWidth : layout.tasksWidth;
      dragRef.current = { kind, startX: ev.clientX, startWidth };
      document.body.classList.add('resizing');
      const onMove = (e: MouseEvent) => {
        const d = dragRef.current;
        if (!d) return;
        const delta = e.clientX - d.startX;
        if (d.kind === 'sidebar') {
          const next = Math.min(
            SIDEBAR_MAX,
            Math.max(SIDEBAR_MIN, d.startWidth + delta),
          );
          setLayout((l) => ({ ...l, sidebarWidth: next }));
        } else {
          const next = Math.min(
            TASKS_MAX,
            Math.max(TASKS_MIN, d.startWidth - delta),
          );
          setLayout((l) => ({ ...l, tasksWidth: next }));
        }
      };
      const onUp = () => {
        dragRef.current = null;
        document.body.classList.remove('resizing');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [layout.sidebarWidth, layout.tasksWidth],
  );

  const toggleSidebar = useCallback(() => {
    setLayout((l) => ({ ...l, sidebarOpen: !l.sidebarOpen }));
  }, []);

  const toggleTasks = useCallback(() => {
    setLayout((l) => ({ ...l, tasksOpen: !l.tasksOpen }));
  }, []);

  const shellStyle = {
    '--sidebar-width': `${layout.sidebarWidth}px`,
    '--tasks-width': `${layout.tasksWidth}px`,
  } as Record<string, string>;

  return (
    <div class="app-shell">
      <header class="app-header">
        <button
          type="button"
          class="app-header-icon"
          title={layout.sidebarOpen ? 'Hide chats' : 'Show chats'}
          aria-label={layout.sidebarOpen ? 'Hide chats' : 'Show chats'}
          aria-pressed={layout.sidebarOpen}
          onClick={toggleSidebar}
        >
          ☰
        </button>
        <span class="app-header-title">hauki</span>
        <div class="app-header-nav">
          <button type="button" onClick={() => setFilesOpen((v) => !v)}>
            Files
          </button>
          <button type="button" onClick={() => setSandboxesOpen((v) => !v)}>
            Sandboxes
          </button>
          <button type="button" onClick={() => setBrowserOpen((v) => !v)}>
            Browser
          </button>
          <button type="button" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
          <button
            type="button"
            class="app-header-tasks"
            title={layout.tasksOpen ? 'Hide tasks' : 'Show tasks'}
            aria-pressed={layout.tasksOpen}
            onClick={toggleTasks}
          >
            Tasks
            {taskCount > 0 && (
              <span
                class={
                  activeTasks > 0
                    ? 'app-badge app-badge-active'
                    : 'app-badge'
                }
              >
                {taskCount}
              </span>
            )}
          </button>
        </div>
      </header>
      <main
        class={`app-workspace${
          layout.sidebarOpen ? '' : ' sidebar-collapsed'
        }${layout.tasksOpen ? '' : ' tasks-collapsed'}`}
        style={shellStyle}
      >
        <section class="pane pane-chat">
          <ChatPanel sidebarOpen={layout.sidebarOpen} />
        </section>
        {layout.sidebarOpen && (
          <div
            class="pane-resizer pane-resizer-sidebar"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize chats sidebar"
            onMouseDown={(ev) => startDrag('sidebar', ev)}
          />
        )}
        {layout.tasksOpen && (
          <>
            <div
              class="pane-resizer pane-resizer-tasks"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize tasks pane"
              onMouseDown={(ev) => startDrag('tasks', ev)}
            />
            <section class="pane pane-tasks">
              <TaskManager onClose={toggleTasks} />
            </section>
          </>
        )}
      </main>
      {sandboxesOpen && (
        <div class="sandboxes-drawer">
          <SandboxesPanel onClose={() => setSandboxesOpen(false)} />
        </div>
      )}
      <FilesDrawer open={filesOpen} onClose={() => setFilesOpen(false)} />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
      {browserOpen && (
        <MiniBrowser onClose={() => setBrowserOpen(false)} />
      )}
      <footer class="app-status">status: {status}</footer>
    </div>
  );
}