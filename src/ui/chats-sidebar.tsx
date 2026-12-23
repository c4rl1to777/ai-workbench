import { useState } from 'preact/hooks';
import type { ChatRecord } from '../shared/types';

interface ChatsSidebarProps {
  chats: ChatRecord[];
  currentId: string | null;
  busy: boolean;
  onSwitch: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
}

function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(ts).toLocaleDateString();
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}

export function ChatsSidebar(props: ChatsSidebarProps) {
  const { chats, currentId, busy, onSwitch, onNew, onDelete, onRename } = props;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');

  const startRename = (chat: ChatRecord) => {
    setEditingId(chat.id);
    setEditValue(chat.title);
  };

  const commitRename = (id: string) => {
    const trimmed = editValue.trim();
    if (trimmed) onRename(id, trimmed);
    setEditingId(null);
    setEditValue('');
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditValue('');
  };

  return (
    <aside class="chats-sidebar">
      <button
        type="button"
        class="chats-sidebar-new"
        onClick={onNew}
        disabled={busy}
      >
        + New chat
      </button>
      <ul class="chats-sidebar-list">
        {chats.map((chat) => {
          const isActive = chat.id === currentId;
          const isEditing = editingId === chat.id;
          return (
            <li
              key={chat.id}
              class={
                isActive
                  ? 'chats-sidebar-item active'
                  : 'chats-sidebar-item'
              }
            >
              {isEditing ? (
                <input
                  class="chats-sidebar-rename"
                  value={editValue}
                  autoFocus
                  onInput={(e) =>
                    setEditValue((e.target as HTMLInputElement).value)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitRename(chat.id);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelRename();
                    }
                  }}
                  onBlur={() => commitRename(chat.id)}
                />
              ) : (
                <button
                  type="button"
                  class="chats-sidebar-item-main"
                  onClick={() => {
                    if (!busy) onSwitch(chat.id);
                  }}
                  disabled={busy}
                >
                  <span class="chats-sidebar-title">
                    {truncate(chat.title || 'New chat', 30)}
                  </span>
                  <span class="chats-sidebar-time">
                    {relativeTime(chat.updatedAt)}
                  </span>
                </button>
              )}
              {!isEditing && (
                <span class="chats-sidebar-actions">
                  <button
                    type="button"
                    class="chats-sidebar-icon"
                    title="Rename"
                    onClick={(e) => {
                      e.stopPropagation();
                      startRename(chat);
                    }}
                    disabled={busy}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    class="chats-sidebar-icon chats-sidebar-delete"
                    title="Delete"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(`Delete "${chat.title}"?`)) {
                        onDelete(chat.id);
                      }
                    }}
                    disabled={busy}
                  >
                    ✕
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}