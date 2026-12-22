import type { BusEvent, BusEventType } from './types';

const CHANNEL_NAME = 'aiwb:bus';

type Handler<T extends BusEventType> = (event: Extract<BusEvent, { type: T }>) => void;

export class Bus {
  private channel: BroadcastChannel;
  private handlers: Map<BusEventType, Set<(event: BusEvent) => void>> = new Map();

  constructor() {
    this.channel = new BroadcastChannel(CHANNEL_NAME);
    this.channel.onmessage = (msg: MessageEvent<BusEvent>) => {
      this.dispatch(msg.data);
    };
  }

  private dispatch(event: BusEvent): void {
    const set = this.handlers.get(event.type);
    if (!set) return;
    for (const handler of set) {
      handler(event);
    }
  }

  publish(event: BusEvent): void {
    this.channel.postMessage(event);
    this.dispatch(event);
  }

  subscribe<T extends BusEventType>(type: T, handler: Handler<T>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    const wrapped = handler as (event: BusEvent) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  close(): void {
    this.channel.close();
    this.handlers.clear();
  }
}

let singleton: Bus | null = null;

export function getBus(): Bus {
  if (!singleton) {
    singleton = new Bus();
  }
  return singleton;
}