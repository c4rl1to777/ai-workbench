import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  ChatRecord,
  FSHandleRef,
  SandboxId,
  SandboxManifest,
  TaskId,
  TaskRecord,
} from './types';
import type { Service } from '../services/types';

export interface HaukiDB extends DBSchema {
  tasks: {
    key: TaskId;
    value: TaskRecord;
    indexes: {
      'by-status': string;
      'by-sandbox': SandboxId;
      'by-created': number;
      'by-updated': number;
    };
  };
  sandboxes: {
    key: SandboxId;
    value: SandboxManifest;
  };
  fsHandles: {
    key: string;
    value: FSHandleRef;
    indexes: {
      'by-sandbox': SandboxId;
    };
  };
  kv: {
    key: string;
    value: unknown;
  };
  chats: {
    key: string;
    value: ChatRecord;
    indexes: {
      'by-updated': number;
    };
  };
  services: {
    key: string;
    value: Service;
  };
}

const DB_NAME = 'hauki';
const DB_VERSION = 5;

let dbPromise: Promise<IDBPDatabase<HaukiDB>> | null = null;

export function getDb(): Promise<IDBPDatabase<HaukiDB>> {
  if (!dbPromise) {
    dbPromise = openDB<HaukiDB>(DB_NAME, DB_VERSION, {
	upgrade(db, oldVersion, _newVersion, transaction) {
	    if (!db.objectStoreNames.contains('tasks')) {
		const tasks = db.createObjectStore('tasks', { keyPath: 'id' });
		tasks.createIndex('by-status', 'status');
		tasks.createIndex('by-sandbox', 'sandboxId');
		tasks.createIndex('by-created', 'createdAt');
		tasks.createIndex('by-updated', 'updatedAt');       // ← new installs get it here
	    } else if (oldVersion < 2) {
		const tasks = transaction.objectStore('tasks');
		if (!tasks.indexNames.contains('by-updated')) {
		    tasks.createIndex('by-updated', 'updatedAt');
		}
	    }

        if (!db.objectStoreNames.contains('sandboxes')) {
          db.createObjectStore('sandboxes', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('fsHandles')) {
          const handles = db.createObjectStore('fsHandles', { keyPath: 'id' });
          handles.createIndex('by-sandbox', 'sandboxId');
        }
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
        if (!db.objectStoreNames.contains('chats')) {
          const chats = db.createObjectStore('chats', { keyPath: 'id' });
          chats.createIndex('by-updated', 'updatedAt');
        }
        if (oldVersion < 4 && !db.objectStoreNames.contains('services')) {
          db.createObjectStore('services', { keyPath: 'id' });
        }
        // v5: no schema change — bump only to force a clean upgrade path for
        // installs that were created at v4 before the services store existed.
        if (oldVersion < 5 && !db.objectStoreNames.contains('services')) {
          db.createObjectStore('services', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

