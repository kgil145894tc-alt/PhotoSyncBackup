// A transactional IndexedDB boundary for adapter tests. Requests are asynchronous,
// readwrite transactions serialize across connections, and aborts discard writes.
function createIndexedDBFixture() {
  const databases = new Map();
  const control = { failNext: null };
  const clone = (value) => value === undefined ? undefined : structuredClone(value);
  const compare = (a, b) => {
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let index = 0; index < Math.min(a.length, b.length); index++) {
        const order = compare(a[index], b[index]);
        if (order) return order;
      }
      return a.length - b.length;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  };
  const range = (lower, upper, lowerOpen = false, upperOpen = false) => ({
    includes: (key) => (lower === undefined || compare(key, lower) > (lowerOpen ? 0 : -1)) &&
      (upper === undefined || compare(key, upper) < (upperOpen ? 0 : 1)),
  });
  const IDBKeyRange = { only: (key) => range(key, key), bound: range };
  const matches = (filter, key) => !filter || (filter.includes ? filter.includes(key) : compare(filter, key) === 0);
  const keyFor = (row, keyPath) => Array.isArray(keyPath) ? keyPath.map((key) => row[key]) : row[keyPath];
  const copyState = (state) => new Map(Array.from(state, ([name, store]) => [name, {
    keyPath: store.keyPath, indexes: new Map(store.indexes), rows: new Map(Array.from(store.rows, ([key, row]) => [key, clone(row)])),
  }]));

  class Transaction {
    constructor(master) {
      this.master = master;
      this.requests = [];
      this.pending = 0;
      this.finished = false;
      this.active = false;
      this.master.queue.push(this);
      this.master.start();
    }
    start() {
      this.active = true;
      this.state = copyState(this.master.state);
      for (const work of this.requests.splice(0)) setImmediate(work);
      this.maybeComplete();
    }
    maybeComplete() {
      setImmediate(() => {
        if (!this.finished && this.active && this.pending === 0) {
          this.master.state = this.state;
          this.finished = true;
          this.oncomplete?.();
          this.master.queue.shift();
          this.master.start();
        }
      });
    }
    abort() {
      if (this.finished) throw new Error('Transaction inactive');
      this.finished = true;
      setImmediate(() => {
        this.onabort?.();
        const index = this.master.queue.indexOf(this);
        if (index >= 0) this.master.queue.splice(index, 1);
        this.master.start();
      });
    }
    enqueue(work, existing = {}) {
      if (this.finished) throw new Error('Transaction inactive');
      this.pending++;
      const execute = () => {
        if (this.finished) return;
        try { existing.result = work(); existing.onsuccess?.(); }
        catch (error) { existing.error = error; existing.onerror?.(); this.error = error; this.abort(); }
        finally { this.pending--; this.maybeComplete(); }
      };
      if (this.active) setImmediate(execute); else this.requests.push(execute);
      return existing;
    }
    objectStore(name) {
      const tx = this;
      const getStore = () => tx.state.get(name);
      const operate = (operation, work) => tx.enqueue(() => {
        if (control.failNext?.store === name && control.failNext.operation === operation) {
          control.failNext = null;
          throw new Error('QuotaExceededError');
        }
        return work(getStore());
      });
      const store = {
        get: (key) => operate('get', (source) => clone(source.rows.get(JSON.stringify(key)))),
        put: (value) => operate('put', (source) => {
          const row = clone(value);
          const key = keyFor(row, source.keyPath);
          for (const index of source.indexes.values()) {
            if (!index.unique) continue;
            for (const existing of source.rows.values()) {
              if (compare(keyFor(existing, source.keyPath), key) !== 0 && compare(keyFor(existing, index.keyPath), keyFor(row, index.keyPath)) === 0) {
                throw new Error('ConstraintError');
              }
            }
          }
          source.rows.set(JSON.stringify(key), row);
          return clone(key);
        }),
        delete: (key) => operate('delete', (source) => { source.rows.delete(JSON.stringify(key)); }),
        index(indexName) {
          const entries = (filter, direction) => {
            const source = getStore();
            const index = source.indexes.get(indexName);
            const entries = Array.from(source.rows.values()).map((row) => ({ key: keyFor(row, index.keyPath), primaryKey: keyFor(row, source.keyPath), row }));
            entries.sort((a, b) => compare(a.key, b.key) || compare(a.primaryKey, b.primaryKey));
            return (direction === 'prev' ? entries.reverse() : entries).filter((entry) => matches(filter, entry.key));
          };
          return {
            count: (filter) => operate('count', () => entries(filter).length),
            getAll: (filter) => operate('getAll', () => entries(filter).map((entry) => clone(entry.row))),
            getAllKeys: (filter) => operate('getAllKeys', () => entries(filter).map((entry) => clone(entry.primaryKey))),
            openCursor(filter, direction) {
              let rows;
              let position = 0;
              const output = {};
              const advance = () => tx.enqueue(() => {
                rows ??= entries(filter, direction);
                const entry = rows[position++];
                if (!entry) return null;
                return { value: clone(entry.row), primaryKey: clone(entry.primaryKey),
                  continue: advance, delete: () => store.delete(entry.primaryKey) };
              }, output);
              return advance();
            },
          };
        },
      };
      return store;
    }
  }

  const indexedDB = { open(name, version) {
    const output = {};
    setImmediate(() => {
      let master = databases.get(name);
      const upgrade = !master;
      if (!master) {
        master = { state: new Map(), queue: [], version, start() { const next = this.queue[0]; if (next && !next.active && !next.finished) next.start(); } };
        databases.set(name, master);
      }
      if (version < master.version) { output.error = new Error('VersionError'); output.onerror?.(); return; }
      let closed = false;
      output.result = {
        createObjectStore(storeName, options) {
          const store = { keyPath: options.keyPath, rows: new Map(), indexes: new Map() };
          master.state.set(storeName, store);
          return { createIndex(indexName, keyPath, options = {}) { store.indexes.set(indexName, { keyPath, ...options }); } };
        },
        transaction() { if (closed) throw new Error('Database closed'); return new Transaction(master); },
        close() { closed = true; },
      };
      if (upgrade) output.onupgradeneeded?.();
      output.onsuccess?.();
    });
    return output;
  } };
  return { indexedDB, IDBKeyRange, control, databases };
}

module.exports = { createIndexedDBFixture };
