(function (root) {
  "use strict";

  const DB_NAME = "ak-wingo-agent-ledger";
  const DB_VERSION = 1;
  const STORE = "predictions";
  const MAX_WORKERS = 2;
  const MAX_QUEUE = 24;
  let dbPromise = null;
  let workers = [];
  let queue = [];
  let paused = true;
  let requestId = 0;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error("IndexedDB unavailable"));
      const request = root.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: "id" });
          store.createIndex("scope", ["timeframe", "market"], { unique: false });
          store.createIndex("agentId", "agentId", { unique: false });
          store.createIndex("period", "period", { unique: false });
          store.createIndex("status", "status", { unique: false });
        }
      };
      request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
      request.onerror = () => reject(request.error || new Error("Agent ledger open failed"));
      request.onblocked = () => reject(new Error("Agent ledger upgrade blocked"));
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  function persist(row) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(row);
      tx.oncomplete = () => resolve(row);
      tx.onerror = () => reject(tx.error || new Error("Agent ledger write failed"));
      tx.onabort = () => reject(tx.error || new Error("Agent ledger write aborted"));
    }));
  }

  function canonicalPeriod(value) {
    const s = String(value == null ? "" : value).trim();
    if (!/^\\d+$/.test(s)) return "";
    try { return BigInt(s).toString(); } catch (_) { return ""; }
  }

  function stopWorkers() {
    workers.forEach(slot => { try { slot.worker.terminate(); } catch (_) {} });
    workers = [];
  }

  function pump() {
    if (paused || root.document && root.document.hidden) return;
    for (const slot of workers) {
      if (slot.busy || !queue.length) continue;
      const job = queue.shift();
      slot.busy = true;
      slot.worker.postMessage(job);
    }
  }

  function create(workerUrl, count = MAX_WORKERS) {
    stopWorkers();
    if (!root.Worker || !workerUrl) return { ok:false, reason:"WEB_WORKERS_UNAVAILABLE" };
    const size = Math.max(1, Math.min(MAX_WORKERS, Math.floor(count) || 1));
    try {
      workers = Array.from({ length:size }, () => {
        const worker = new root.Worker(workerUrl);
        const slot = { worker, busy:false };
        worker.onmessage = event => {
          slot.busy = false;
          const data = event.data || {};
          if (typeof root.dispatchEvent === "function" && typeof root.CustomEvent === "function")
            root.dispatchEvent(new root.CustomEvent("wingo-agent-result", { detail:data }));
          pump();
        };
        worker.onerror = () => { slot.busy = false; pump(); };
        return slot;
      });
      paused = Boolean(root.document && root.document.hidden);
      pump();
      return { ok:true, workers:workers.length };
    } catch (error) {
      stopWorkers();
      return { ok:false, reason:String(error && error.message || error) };
    }
  }

  async function enqueue({ timeframe, market, period, history, trustedAdvance }) {
    const registry = root.WingoAgentRegistry;
    const target = canonicalPeriod(period);
    if (!registry || !registry.validScope(market, timeframe) || !target || trustedAdvance !== true)
      return { queued:0, skipped:true, reason:"UNVERIFIED_SCOPE_OR_PERIOD" };
    if (root.document && root.document.hidden) return { queued:0, skipped:true, reason:"TAB_HIDDEN" };
    const safeHistory = Array.isArray(history) ? history.slice(0, 5000) : [];
    const jobs = registry.AGENTS.filter(agent => agent.id !== "master").map(agent => ({
      id:++requestId, type:"PREDICT", agentId:agent.id, timeframe, market,
      period:target, history:safeHistory
    }));
    if (queue.length + jobs.length > MAX_QUEUE) return { queued:0, skipped:true, reason:"QUEUE_LIMIT" };
    queue.push(...jobs);
    pump();
    return { queued:jobs.length, skipped:false };
  }

  async function settle({ timeframe, market, period, actualNumber, verified }) {
    if (verified !== true || !["30s","1m"].includes(timeframe) ||
        !["BIG_SMALL","NUMBER","COLOUR"].includes(market) ||
        !Number.isInteger(actualNumber) || actualNumber < 0 || actualNumber > 9) {
      return { settled:0, skipped:true, reason:"UNVERIFIED_RESULT" };
    }
    const target = canonicalPeriod(period);
    if (!target) return { settled:0, skipped:true, reason:"INVALID_PERIOD" };
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const request = store.getAll();
      let settled = 0;
      request.onsuccess = () => (request.result || []).forEach(row => {
        if (row.timeframe !== timeframe || row.market !== market || row.period !== target || row.status !== "PENDING") return;
        const expected = market === "NUMBER" ? String(actualNumber) :
          market === "BIG_SMALL" ? (actualNumber >= 5 ? "BIG" : "SMALL") :
          (actualNumber === 0 ? "RED/VIOLET" : actualNumber === 5 ? "GREEN/VIOLET" : actualNumber % 2 === 0 ? "RED" : "GREEN");
        const hit = market === "COLOUR" && row.predicted === "VIOLET"
          ? actualNumber === 0 || actualNumber === 5 : row.predicted === expected;
        store.put({ ...row, actualNumber, actual:expected, status:hit ? "HIT" : "MISS", settledAt:new Date().toISOString() });
        settled++;
      });
      tx.oncomplete = () => resolve({ settled, skipped:false });
      tx.onerror = () => reject(tx.error || new Error("Agent settlement failed"));
      tx.onabort = () => reject(tx.error || new Error("Agent settlement aborted"));
    });
  }

  function setPaused(value) { paused = Boolean(value); if (!paused) pump(); }
  if (root.document) {
    root.document.addEventListener("visibilitychange", () => setPaused(root.document.hidden));
    root.addEventListener("pagehide", stopWorkers);
  }
  root.WingoAgentOrchestrator = Object.freeze({ create, enqueue, settle, persist, setPaused, stop:stopWorkers, maxWorkers:MAX_WORKERS });
})(typeof window !== "undefined" ? window : globalThis);
