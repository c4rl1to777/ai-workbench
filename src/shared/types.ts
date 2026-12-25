export type SandboxId = string;
export type TaskId = string;
export type ToolCallId = string;

import type { SandboxManifest, Permission } from '../sandbox/manifest';
export type { SandboxManifest, Permission };

import type {
  Service,
  ServiceKind,
  ServiceOwner,
  ServiceStatus,
} from '../services/types';
export type { Service, ServiceKind, ServiceOwner, ServiceStatus };


export type TaskStatus =
  | 'pending'
  | 'claimed'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface TaskRecord {
  id: TaskId;
  sandboxId: SandboxId;
  status: TaskStatus;
  prompt: string;
  params?: Record<string, unknown>;
  progress?: number;
  checkpoint?: unknown;
  createdAt: number;
  updatedAt: number;
  claimedBy?: string;
  claimedAt?: number;
  result?: string;
  error?: string;
}

export interface ToolCall {
  id: ToolCallId;
  taskId: TaskId;
  name: string;
  args: Record<string, unknown>;
  createdAt: number;
}

export interface ChatToolCall {
  name: string;
  args: unknown;
  result: unknown;
  confirmation?: 'pending' | 'installed' | 'rejected';
  installedId?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  toolCalls?: ChatToolCall[];
  toolCallId?: string;
  name?: string;
  ts: number;
}

export interface ChatRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface ToolResult {
  callId: ToolCallId;
  ok: boolean;
  value?: unknown;
  error?: string;
  durationMs: number;
}

export interface FSHandleRef {
  id: string;
  sandboxId: SandboxId;
  path: string;
  kind: 'file' | 'directory';
  createdAt: number;
}

export type BusEvent =
  | { type: 'task:created'; task: TaskRecord }
  | { type: 'task:updated'; task: TaskRecord }
  | { type: 'task:claimed'; taskId: TaskId; by: string }
  | { type: 'sandbox:created'; sandbox: SandboxManifest }
  | { type: 'sandbox:updated'; sandbox: SandboxManifest }
  | { type: 'tool:call'; call: ToolCall }
  | { type: 'tool:result'; result: ToolResult }
  | { type: 'fs:handle'; handle: FSHandleRef }
  | { type: 'sw:ping' }
  | { type: 'sw:pong' };

export type BusEventType = BusEvent['type'];