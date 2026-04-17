import { YDocBinding } from './yjs-binding';

const DB_NAME = 'tmdocs-collab';
const STORE_NAME = 'rooms';
const SAVE_DELAY_MS = 120;

type RoomRecord = {
  roomId: string;
  update: ArrayBuffer;
  updatedAt: number;
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

const openDatabase = (): Promise<IDBDatabase | null> => {
  if (dbPromise) {
    return dbPromise;
  }

  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, 1);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'roomId' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });

  return dbPromise;
};

const cloneUpdateBuffer = (update: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(update.byteLength);
  copy.set(update);
  return copy.buffer;
};
const readRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const waitForTransaction = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });

export const loadRoomUpdate = async (roomId: string): Promise<Uint8Array | null> => {
  const database = await openDatabase();
  if (!database) {
    return null;
  }

  try {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const record = await readRequest(store.get(roomId) as IDBRequest<RoomRecord | undefined>);
    await waitForTransaction(transaction);
    return record?.update ? new Uint8Array(record.update) : null;
  } catch {
    return null;
  }
};

export const saveRoomUpdate = async (roomId: string, update: Uint8Array): Promise<void> => {
  const database = await openDatabase();
  if (!database) {
    return;
  }

  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const record: RoomRecord = {
      roomId,
      update: cloneUpdateBuffer(update),
      updatedAt: Date.now(),
    };
    store.put(record);
    await waitForTransaction(transaction);
  } catch {
    // ignore persistence failures so editing keeps working
  }
};

export const observeRoomPersistence = (roomId: string, binding: YDocBinding): (() => void) => {
  let timer: number | null = null;
  let destroyed = false;

  const persist = (): void => {
    if (destroyed) {
      return;
    }

    void saveRoomUpdate(roomId, binding.encodeStateAsUpdate());
  };

  const schedulePersist = (): void => {
    if (destroyed) {
      return;
    }

    if (timer !== null) {
      window.clearTimeout(timer);
    }

    timer = window.setTimeout(() => {
      timer = null;
      persist();
    }, SAVE_DELAY_MS);
  };

  binding.ydoc.on('update', schedulePersist);
  persist();

  return () => {
    if (destroyed) {
      return;
    }

    destroyed = true;
    binding.ydoc.off('update', schedulePersist);
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    void saveRoomUpdate(roomId, binding.encodeStateAsUpdate());
  };
};
