/**
 * A minimal in-memory IndexedDB for the video stores' tests.
 *
 * jsdom has no IndexedDB, and the repo keeps its dependencies few on purpose,
 * so this covers only what pending-store.ts and deletion-notices.ts call: open
 * (with upgrade), transaction, and get / getAll / put / delete on a keyed
 * object store. Databases and stores are kept by name. Callbacks fire
 * asynchronously, as the real thing does, and a transaction completes once its
 * requests have drained.
 *
 * Not a test file (no `.test.`), so vitest does not run it and the app does
 * not import it.
 */

export interface FakeIndexedDb {
  /** Rows by `database/store`, for assertions. */
  rows: (database: string, store: string) => Map<string, Record<string, unknown>>;
  indexedDB: { open: (name: string, version?: number) => unknown };
  /** Makes every delete on a database fail, as a crash or a refusal would. */
  failDeletes: (database: string, on: boolean) => void;
  /** Makes every write to a database fail. */
  failWrites: (database: string, on: boolean) => void;
}

export function fakeIndexedDb(): FakeIndexedDb {
  const stores = new Map<string, Map<string, Record<string, unknown>>>();
  const keyPaths = new Map<string, string>();
  const created = new Set<string>();
  const deleteFails = new Set<string>();
  const writeFails = new Set<string>();
  const rowsOf = (database: string, store: string) => {
    const key = `${database}/${store}`;
    if (!stores.has(key)) stores.set(key, new Map());
    return stores.get(key)!;
  };

  type Req = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void };
  type Tx = {
    oncomplete?: () => void;
    onerror?: () => void;
    error?: unknown;
    track: () => () => void;
    fail: (error: unknown) => void;
    objectStore: () => unknown;
  };

  const request = (tx: Tx, work: () => unknown, failure?: unknown) => {
    const done = tx.track();
    const req: Req = {};
    setTimeout(() => {
      if (failure) {
        req.error = failure;
        req.onerror?.();
        tx.fail(failure);
        return;
      }
      req.result = work();
      req.onsuccess?.();
      done();
    }, 0);
    return req;
  };

  const open = (database: string) => {
    const req: Req & { onupgradeneeded?: () => void; onblocked?: () => void } = {};
    const db = {
      objectStoreNames: {
        contains: (name: string) => keyPaths.has(`${database}/${name}`),
      },
      createObjectStore: (name: string, options: { keyPath: string }) => {
        keyPaths.set(`${database}/${name}`, options.keyPath);
        return {};
      },
      close: () => {},
      transaction: (storeName: string) => {
        let pending = 0;
        let failed = false;
        const tx: Tx = {
          track: () => {
            pending += 1;
            return () => {
              pending -= 1;
              setTimeout(() => pending === 0 && !failed && tx.oncomplete?.(), 0);
            };
          },
          fail: (error) => {
            failed = true;
            tx.error = error;
            tx.onerror?.();
          },
          objectStore: () => {
            const rows = rowsOf(database, storeName);
            const keyPath = keyPaths.get(`${database}/${storeName}`) ?? "id";
            return {
              put: (value: Record<string, unknown>) =>
                request(
                  tx,
                  () => void rows.set(String(value[keyPath]), { ...value }),
                  writeFails.has(database) ? new Error("write refused") : undefined,
                ),
              get: (key: string) => request(tx, () => rows.get(key)),
              getAll: () => request(tx, () => [...rows.values()]),
              delete: (key: string) =>
                request(
                  tx,
                  () => void rows.delete(key),
                  deleteFails.has(database) || writeFails.has(database) ? new Error("delete refused") : undefined,
                ),
            };
          },
        };
        setTimeout(() => pending === 0 && !failed && tx.oncomplete?.(), 0);
        return tx;
      },
    };
    req.result = db;
    setTimeout(() => {
      if (!created.has(database)) {
        created.add(database);
        req.onupgradeneeded?.();
      }
      req.onsuccess?.();
    }, 0);
    return req;
  };

  return {
    rows: rowsOf,
    indexedDB: { open },
    failDeletes: (database, on) => void (on ? deleteFails.add(database) : deleteFails.delete(database)),
    failWrites: (database, on) => void (on ? writeFails.add(database) : writeFails.delete(database)),
  };
}
