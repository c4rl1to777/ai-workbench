import { useEffect, useState } from 'preact/hooks';
import { queue } from '../sandbox/queue';
import { getBus } from '../shared/bus';
import type { TaskRecord, TaskStatus } from '../shared/types';

const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'Pending',
  claimed: 'Claimed',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

function formatElapsed(ms: number): string {
  if (ms < 0) ms = 0;
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function elapsedFor(task: TaskRecord, now: number): number {
  const start = task.claimedAt ?? task.createdAt;
  const end =
    task.status === 'done' ||
    task.status === 'failed' ||
    task.status === 'cancelled' ||
    task.status === 'interrupted'
      ? task.updatedAt
      : now;
  return end - start;
}

function progressFor(task: TaskRecord): number {
  if (typeof task.progress === 'number') {
    return Math.max(0, Math.min(100, task.progress));
  }
  switch (task.status) {
    case 'pending':
      return 0;
    case 'claimed':
      return 5;
    case 'running':
      return 50;
    case 'done':
      return 100;
    case 'failed':
    case 'cancelled':
    case 'interrupted':
      return 100;
    default:
      return 0;
  }
}

interface TaskManagerProps {
  onClose?: () => void;
}

export function TaskManager({ onClose }: TaskManagerProps = {}) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [now, setNow] = useState<number>(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const all = await queue.list();
      all.sort((a, b) => b.createdAt - a.createdAt);
      setTasks(all);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refresh();
    const bus = getBus();
    const unsub = bus.subscribe('task:updated', (ev) => {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === ev.task.id);
        if (idx === -1) {
          return [ev.task, ...prev];
        }
        const next = prev.slice();
        next[idx] = ev.task;
        return next;
      });
    });
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const handleCancel = async (id: string) => {
    try {
      await queue.cancel(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRetry = async (id: string) => {
    try {
      await queue.retry(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string) => {
    const shortId = id.slice(0, 8);
    if (!confirm(`Delete task ${shortId}?`)) return;
    try {
      const res = await queue.delete(id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const terminalCount = tasks.filter(
    (t) =>
      t.status === 'done' ||
      t.status === 'failed' ||
      t.status === 'cancelled' ||
      t.status === 'interrupted',
  ).length;

  const handleClear = async () => {
    const n = terminalCount;
    if (n === 0) return;
    if (
      !confirm(
        `Remove ${n} finished task${n === 1 ? '' : 's'}? This cannot be undone.`,
      )
    ) {
      return;
    }
    try {
      await queue.deleteTerminal();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div class="task-manager">
      <div class="task-manager-header">
        <h2>Tasks</h2>
        <div class="task-manager-toolbar">
          <button type="button" onClick={() => void refresh()}>
            Refresh
          </button>
          <details class="task-overflow">
            <summary aria-label="Task actions" title="Task actions">
              ⋯
            </summary>
            <div class="task-overflow-menu">
              <button
                type="button"
                class="btn-clear"
                disabled={terminalCount === 0}
                onClick={() => void handleClear()}
              >
                {terminalCount > 0
                  ? `Clear finished (${terminalCount})`
                  : 'Clear finished'}
              </button>
            </div>
          </details>
          {onClose && (
            <button
              type="button"
              class="task-manager-close"
              onClick={onClose}
              aria-label="Hide tasks"
              title="Hide tasks"
            >
              ×
            </button>
          )}
        </div>
      </div>
      {error && <div class="task-manager-error">Error: {error}</div>}
      {tasks.length === 0 && (
        <div class="task-manager-empty">No tasks yet.</div>
      )}
      <ul class="task-list">
        {tasks.map((task) => {
          const pct = progressFor(task);
          const elapsed = elapsedFor(task, now);
          const canCancel =
            task.status === 'pending' ||
            task.status === 'claimed' ||
            task.status === 'running';
          const canRetry =
            task.status === 'failed' || task.status === 'interrupted';
          const isTerminal =
            task.status === 'done' ||
            task.status === 'failed' ||
            task.status === 'cancelled' ||
            task.status === 'interrupted';
          return (
            <li key={task.id} class="task-row">
              <div class="task-row-top">
                <span class="task-id" title={task.id}>
                  {task.id.slice(0, 8)}
                </span>
                <span class="task-sandbox">{task.sandboxId}</span>
                <span class={`task-status task-status-${task.status}`}>
                  {STATUS_LABELS[task.status]}
                </span>
                <span class="task-elapsed">{formatElapsed(elapsed)}</span>
              </div>
              <div class="task-progress">
                <div
                  class="task-progress-bar"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div class="task-row-actions">
                {canCancel && (
                  <button
                    type="button"
                    class="btn-cancel"
                    onClick={() => void handleCancel(task.id)}
                  >
                    Cancel
                  </button>
                )}
                {canRetry && (
                  <button
                    type="button"
                    class="btn-retry"
                    onClick={() => void handleRetry(task.id)}
                  >
                    Retry
                  </button>
                )}
                {isTerminal && (
                  <button
                    type="button"
                    class="task-delete"
                    title="Delete task"
                    aria-label="Delete task"
                    onClick={() => void handleDelete(task.id)}
                  >
                    ✕
                  </button>
                )}
              </div>
              {task.error && (
                <div class="task-error">{task.error}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}