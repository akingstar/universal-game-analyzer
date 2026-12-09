(function (root) {
  "use strict";

  const DB_NAME = "ak-wingo-strategy-history";
  const DB_VERSION = 1;
  const STORE = "predictions";
  const MAX_SETTLED_PER_TIMEFRAME = 5000;
  let dbPromise = null;
  let refreshQueued = Promise.resolve();
  const lastSettledPeriod = new Map();
  const lastRecordedSignature = new Map();

  function canonicalPeriod(value) {
    const text = String(value == null ? "" : value).trim();
    if (!/^\d+$/.test(text)) return "";
    try { return BigInt(text).toString(); } catch (_) { return ""; }
  }

  function normalizeMarket(label) {
    const text = String(label || "").toUpperCase();
    if (text.indexOf("NUMBER") >= 0) return "NUMBER";
    if (text.indexOf("COLOUR") >= 0 || text.indexOf("COLOR") >= 0) return "COLOUR";
    if (text.indexOf("BIG") >= 0 || text.indexOf("SMALL") >= 0 || text.indexOf("B/S") >= 0) return "BIG_SMALL";
    return "";
  }

  function normalizeSignal(market, value) {
    const signal = String(value == null ? "" : value).trim().toUpperCase();
    if (market === "NUMBER") return /^[0-9]$/.test(signal) ? signal : "";
    if (market === "BIG_SMALL") return /^(BIG|SMALL)$/.test(signal) ? signal : "";
    if (market === "COLOUR") return /^(RED|GREEN|VIOLET|RED\/VIOLET|GREEN\/VIOLET)$/.test(signal) ? signal : "";
    return "";
  }

  function outcomeFor(market, signal, number) {
    if (!Number.isInteger(number) || number < 0 || number > 9) return false;
    if (market === "NUMBER") return Number(signal) === number;
    if (market === "BIG_SMALL") return signal === (number >= 5 ? "BIG" : "SMALL");
    if (market === "COLOUR") {
      if (signal === "VIOLET") return number === 0 || number === 5;
      if (signal === "RED") return number % 2 === 0;
      if (signal === "GREEN") return number % 2 === 1;
      if (signal === "RED/VIOLET") return number === 0;
      if (signal === "GREEN/VIOLET") return number === 5;
    }
    return false;
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[ch]);
  }

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!root.indexedDB) {
        reject(new Error("IndexedDB is not available in this browser"));
        return;
      }
      const request = root.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: "id" });
          store.createIndex("timeframe", "timeframe", { unique: false });
          store.createIndex("strategyId", "strategyId", { unique: false });
          store.createIndex("status", "status", { unique: false });
          store.createIndex("period", "period", { unique: false });
          store.createIndex("createdAt", "createdAt", { unique: false });
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => database.close();
        resolve(database);
      };
      request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
      request.onblocked = () => reject(new Error("IndexedDB upgrade is blocked by another tab"));
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  function readAll() {
    return openDb().then(database => new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, "readonly");
      const request = transaction.objectStore(STORE).getAll();
      request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () => reject(request.error || new Error("Could not read prediction history"));
      transaction.onabort = () => reject(transaction.error || new Error("History read aborted"));
    }));
  }

  async function record(timeframe, targetPeriod, cards) {
    if (!["30s", "1m"].includes(timeframe)) return { saved: 0, skipped: true };
    const period = canonicalPeriod(targetPeriod);
    if (!period) return { saved: 0, skipped: true };
    const candidateById = new Map();
    const conflicts = new Set();
    (Array.isArray(cards) ? cards : []).forEach(card => {
      if (!card || card.hasModelPick !== true || card.estimateOnly === true) return;
      const market = normalizeMarket(card.label);
      const predicted = normalizeSignal(market, card.next);
      if (!market || !predicted) return;
      const strategyName = String(card.name || "Unnamed strategy").trim().slice(0, 120);
      const suppliedId = String(card.strategyId || card.id || "").trim();
      const strategyId = suppliedId || (market + "|" + strategyName.toLowerCase());
      const id = timeframe + "|" + period + "|" + encodeURIComponent(strategyId);
      const sampleSize = card.tested === null || card.tested === undefined || card.tested === "" ? NaN : Number(card.tested);
      const hitRate = card.rate === null || card.rate === undefined || card.rate === "" ? NaN : Number(card.rate);
      const candidate = {
        id, timeframe, period, market, strategyId, strategyName,
        predicted, actual: null, actualNumber: null, status: "PENDING",
        confidence: Number.isFinite(hitRate) ? hitRate : null,
        confidenceType: "historical-hit-rate-not-probability",
        sampleSize: Number.isFinite(sampleSize) ? Math.max(0, Math.floor(sampleSize)) : 0,
        historicalWins: Math.max(0, Math.floor(Number(card.wins) || 0)),
        historicalLosses: Math.max(0, Math.floor(Number(card.losses) || 0)),
        createdAt: new Date().toISOString(),
        sourceType: "VERIFIED_LIVE_NEXT_PERIOD",
        schemaVersion: 1
      };
      const previous = candidateById.get(id);
      if (previous && previous.predicted !== predicted) conflicts.add(id);
      else if (!previous) candidateById.set(id, candidate);
    });
    conflicts.forEach(id => candidateById.delete(id));
    const candidates = [...candidateById.values()];
    if (!candidates.length) return { saved: 0, skipped: false };

    const database = await openDb();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      let saved = 0;
      candidates.forEach(candidate => {
        const getRequest = store.get(candidate.id);
        getRequest.onsuccess = () => {
          const existing = getRequest.result;
          if (existing) {
            if (existing.predicted !== candidate.predicted) {
              console.warn("Conflicting strategy prediction preserved:", candidate.id);
            }
            return;
          }
          const addRequest = store.add(candidate);
          addRequest.onsuccess = () => { saved++; };
        };
      });
      transaction.oncomplete = () => resolve({ saved, skipped: false });
      transaction.onerror = () => reject(transaction.error || new Error("Could not save strategy predictions"));
      transaction.onabort = () => reject(transaction.error || new Error("Strategy prediction save aborted"));
    });
  }

  async function settle(timeframe, liveRecords) {
    if (!["30s", "1m"].includes(timeframe)) return { settled: 0 };
    const actualByPeriod = new Map();
    const conflicts = new Set();
    (Array.isArray(liveRecords) ? liveRecords : []).forEach(row => {
      const period = canonicalPeriod(row && (row.period ?? row.issueNumber ?? row.issue));
      const raw = row && row.number;
      const number = typeof raw === "string" && /^[0-9]$/.test(raw) ? Number(raw) : raw;
      if (!period || !Number.isInteger(number) || number < 0 || number > 9) return;
      if (actualByPeriod.has(period) && actualByPeriod.get(period).number !== number) {
        actualByPeriod.delete(period);
        conflicts.add(period);
        return;
      }
      if (!conflicts.has(period)) actualByPeriod.set(period, { number, sourcePeriod: String(row.period ?? row.issueNumber ?? row.issue) });
    });
    if (!actualByPeriod.size) return { settled: 0 };

    const database = await openDb();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const request = store.getAll();
      let settled = 0;
      request.onsuccess = () => {
        (request.result || []).forEach(item => {
          if (!item || item.timeframe !== timeframe || item.status !== "PENDING") return;
          const actual = actualByPeriod.get(canonicalPeriod(item.period));
          if (!actual) return;
          const hit = outcomeFor(item.market, item.predicted, actual.number);
          item.actual = item.market === "NUMBER" ? String(actual.number) :
            item.market === "BIG_SMALL" ? (actual.number >= 5 ? "BIG" : "SMALL") :
            (actual.number === 0 ? "RED/VIOLET" : actual.number === 5 ? "GREEN/VIOLET" : actual.number % 2 === 0 ? "RED" : "GREEN");
          item.actualNumber = actual.number;
          item.status = hit ? "HIT" : "MISS";
          item.settledAt = new Date().toISOString();
          item.settlementSource = "VERIFIED_LIVE_RESULT";
          item.sourcePeriod = actual.sourcePeriod;
          store.put(item);
          settled++;
        });
      };
      transaction.oncomplete = () => resolve({ settled });
      transaction.onerror = () => reject(transaction.error || new Error("Could not settle strategy predictions"));
      transaction.onabort = () => reject(transaction.error || new Error("Strategy settlement aborted"));
    });
  }

  async function trim() {
    const rows = await readAll();
    const remove = [];
    ["30s", "1m"].forEach(timeframe => {
      const resolved = rows.filter(row => row && row.timeframe === timeframe &&
        (row.status === "HIT" || row.status === "MISS"))
        .sort((a, b) => {
          const at = Date.parse(a.settledAt || a.createdAt || "");
          const bt = Date.parse(b.settledAt || b.createdAt || "");
          if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at - bt;
          return comparePeriod(a, b);
        });
      resolved.slice(0, Math.max(0, resolved.length - MAX_SETTLED_PER_TIMEFRAME)).forEach(row => remove.push(row.id));
    });
    if (!remove.length) return 0;
    const database = await openDb();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      remove.forEach(id => store.delete(id));
      transaction.oncomplete = () => resolve(remove.length);
      transaction.onerror = () => reject(transaction.error || new Error("Could not trim old resolved history"));
      transaction.onabort = () => reject(transaction.error || new Error("History trim aborted"));
    });
  }

  function comparePeriod(a, b) {
    try {
      const x = BigInt(a.period), y = BigInt(b.period);
      return x < y ? -1 : x > y ? 1 : 0;
    } catch (_) {
      return String(a.period).localeCompare(String(b.period));
    }
  }

  function buildScoreboard(rows) {
    const groups = new Map();
    (Array.isArray(rows) ? rows : []).forEach(row => {
      const key = [row.timeframe, row.strategyId].join("|");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    });
    return [...groups.values()].map(items => {
      const ordered = items.slice().sort(comparePeriod);
      const settled = ordered.filter(row => row.status === "HIT" || row.status === "MISS");
      const hits = settled.filter(row => row.status === "HIT").length;
      const misses = settled.length - hits;
      const tailRate = count => {
        const sample = settled.slice(-count);
        return { rate: sample.length ? sample.filter(row => row.status === "HIT").length / sample.length * 100 : null, tested: sample.length };
      };
      let streak = 0;
      if (settled.length) {
        const status = settled[settled.length - 1].status;
        for (let i = settled.length - 1; i >= 0 && settled[i].status === status; i--) streak++;
        if (status === "MISS") streak = -streak;
      }
      const last = ordered[ordered.length - 1];
      return {
        timeframe: last.timeframe, market: last.market, strategyId: last.strategyId,
        strategyName: last.strategyName, total: settled.length, hits, misses,
        hitRate: settled.length ? hits / settled.length * 100 : null,
        pending: items.filter(row => row.status === "PENDING").length,
        streak, last20: tailRate(20), last50: tailRate(50), last100: tailRate(100)
      };
    }).sort((a, b) => (b.total - a.total) || a.strategyName.localeCompare(b.strategyName));
  }

  function csv(rows) {
    const columns = ["timeframe", "period", "market", "strategyName", "predicted", "actual", "actualNumber", "status", "confidence", "confidenceType", "sampleSize", "createdAt", "settledAt"];
    const quote = value => '"' + String(value == null ? "" : value).replace(/"/g, '""') + '"';
    return [columns.join(","), ...(rows || []).map(row => columns.map(key => quote(row[key])).join(","))].join("\r\n");
  }

  function getFilters() {
    const value = id => {
      const element = root.document && root.document.getElementById(id);
      return element ? String(element.value || "") : "";
    };
    return {
      timeframe: value("strategyHistoryFilterTimeframe"),
      strategy: value("strategyHistoryFilterStrategy"),
      status: value("strategyHistoryFilterStatus"),
      from: value("strategyHistoryFilterFrom"),
      to: value("strategyHistoryFilterTo")
    };
  }

  function filterRows(rows, filters) {
    return rows.filter(row => {
      if (filters.timeframe && row.timeframe !== filters.timeframe) return false;
      if (filters.strategy && row.strategyId !== filters.strategy) return false;
      if (filters.status && row.status !== filters.status) return false;
      const date = String(row.createdAt || "").slice(0, 10);
      if (filters.from && date < filters.from) return false;
      if (filters.to && date > filters.to) return false;
      return true;
    }).sort((a, b) => {
      const at = Date.parse(a.createdAt || "");
      const bt = Date.parse(b.createdAt || "");
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at;
      if (Number.isFinite(at) !== Number.isFinite(bt)) return Number.isFinite(bt) ? 1 : -1;
      return comparePeriod(b, a);
    });
  }

  function rateText(value, tested) {
    return value == null ? "—" : value.toFixed(1) + "% (" + tested + ")";
  }

  function render(rows) {
    if (!root.document) return;
    const scoreboardHost = root.document.getElementById("strategyPredictionScoreboard");
    const rowsHost = root.document.getElementById("strategyPredictionRows");
    const statusHost = root.document.getElementById("strategyPredictionStatus");
    if (!scoreboardHost || !rowsHost) return;
    const filters = getFilters();
    const strategies = [...new Map(rows.map(row => [row.strategyId, row.strategyName])).entries()]
      .sort((a, b) => a[1].localeCompare(b[1]));
    const strategySelect = root.document.getElementById("strategyHistoryFilterStrategy");
    if (strategySelect) {
      const selected = strategySelect.value;
      strategySelect.innerHTML = '<option value="">All strategies</option>' +
        strategies.map(([id, name]) => '<option value="' + escapeHtml(id) + '">' + escapeHtml(name) + '</option>').join("");
      strategySelect.value = strategies.some(([id]) => id === selected) ? selected : "";
    }
    const visible = filterRows(rows, getFilters());
    const scoreboard = buildScoreboard(visible);
    scoreboardHost.innerHTML = scoreboard.length ? '<div class="overflow-x-auto"><table class="w-full min-w-[760px] text-left text-[10px]"><thead class="text-slate-400"><tr><th class="p-2">Strategy</th><th class="p-2">Market</th><th class="p-2">W/L</th><th class="p-2">Hit rate</th><th class="p-2">Streak</th><th class="p-2">Last 20</th><th class="p-2">Last 50</th><th class="p-2">Last 100</th></tr></thead><tbody>' +
      scoreboard.map(item => '<tr class="border-t border-slate-800"><td class="p-2 text-slate-200">' + escapeHtml(item.strategyName) + '<span class="block text-[9px] text-slate-500">' + escapeHtml(item.timeframe.toUpperCase()) + '</span></td><td class="p-2">' + escapeHtml(item.market) + '</td><td class="p-2"><span class="text-emerald-300">' + item.hits + '</span>/<span class="text-rose-300">' + item.misses + '</span></td><td class="p-2 text-cyan-300">' + rateText(item.hitRate, item.total) + '</td><td class="p-2">' + (item.streak > 0 ? '<span class="text-emerald-300">+' + item.streak + ' HIT</span>' : item.streak < 0 ? '<span class="text-rose-300">' + item.streak + ' MISS</span>' : '—') + '</td><td class="p-2">' + rateText(item.last20.rate, item.last20.tested) + '</td><td class="p-2">' + rateText(item.last50.rate, item.last50.tested) + '</td><td class="p-2">' + rateText(item.last100.rate, item.last100.tested) + '</td></tr>').join("") +
      '</tbody></table></div>' : '<p class="p-3 text-xs text-slate-500">No strategy predictions match these filters yet.</p>';

    const shown = visible.slice(0, 200);
    rowsHost.innerHTML = shown.length ? '<div class="overflow-x-auto"><table class="w-full min-w-[680px] text-left text-[10px]"><thead class="text-slate-400"><tr><th class="p-2">Time</th><th class="p-2">Period</th><th class="p-2">Market</th><th class="p-2">Strategy</th><th class="p-2">Predicted</th><th class="p-2">Actual</th><th class="p-2">Result</th><th class="p-2">Sample</th></tr></thead><tbody>' +
      shown.map(row => '<tr class="border-t border-slate-800"><td class="p-2 whitespace-nowrap">' + escapeHtml(new Date(row.createdAt).toLocaleString()) + '</td><td class="p-2 font-mono">' + escapeHtml(row.period) + '</td><td class="p-2">' + escapeHtml(row.market) + '</td><td class="p-2">' + escapeHtml(row.strategyName) + '</td><td class="p-2 font-bold text-cyan-300">' + escapeHtml(row.predicted) + '</td><td class="p-2">' + escapeHtml(row.actual || "—") + '</td><td class="p-2 font-bold ' + (row.status === "HIT" ? 'text-emerald-300' : row.status === "MISS" ? 'text-rose-300' : 'text-amber-300') + '">' + escapeHtml(row.status) + '</td><td class="p-2">' + row.sampleSize + '</td></tr>').join("") +
      '</tbody></table></div><p class="px-2 py-2 text-[9px] text-slate-500">Showing ' + shown.length + ' of ' + visible.length + ' matching records. CSV exports all filtered records.</p>' :
      '<p class="p-3 text-xs text-slate-500">No saved strategy predictions match these filters yet.</p>';
    if (statusHost) {
      const relevant = ["30s", "1m"].map(tf => cloudSyncStatus.get(tf)).filter(Boolean);
      const failedCloud = relevant.find(item => item.ok === false);
      const cloudLabel = failedCloud
        ? " · Cloud backup unavailable (local data safe): " + String(failedCloud.error || "sync error").slice(0, 90)
        : relevant.length === 2 && relevant.every(item => item.ok)
          ? " · Cloud backup verified"
          : " · Cloud backup syncing";
      statusHost.textContent = rows.length
        ? rows.length + " saved predictions · " + rows.filter(row => row.status === "PENDING").length + " awaiting actual result · IndexedDB" + cloudLabel
        : "Ready · New verified live strategy signals will be tracked from now on." + cloudLabel;
    }
  }

  async function refresh() {
    try {
      const rows = await readAll();
      render(rows);
      return rows;
    } catch (error) {
      const status = root.document && root.document.getElementById("strategyPredictionStatus");
      if (status) status.textContent = "Prediction history unavailable: " + error.message;
      return [];
    }
  }

  function exportCsv() {
    refreshQueued = refreshQueued.then(async () => {
      const rows = await readAll();
      const visible = filterRows(rows, getFilters());
      if (!visible.length) {
        if (root.alert) root.alert("No strategy prediction rows to export for these filters.");
        return;
      }
      const blob = new Blob(["\uFEFF" + csv(visible)], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = root.document.createElement("a");
      anchor.href = url;
      anchor.download = "wingo-strategy-predictions-" + new Date().toISOString().slice(0, 10) + ".csv";
      root.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    }).catch(error => {
      const status = root.document && root.document.getElementById("strategyPredictionStatus");
      if (status) status.textContent = "CSV export failed: " + error.message;
    });
  }

  async function process(timeframe, liveRecords, targetPeriod, cards, liveFeedReady) {
    if (!["30s", "1m"].includes(timeframe) || liveFeedReady !== true) return;
    try {
      const newest = Array.isArray(liveRecords) && liveRecords[0] ? canonicalPeriod(liveRecords[0].period) : "";
      if (!newest) return;
      let changed = false;
      if (lastSettledPeriod.get(timeframe) !== newest) {
        const result = await settle(timeframe, liveRecords);
        lastSettledPeriod.set(timeframe, newest);
        changed = result.settled > 0;
      }
      const candidates = Array.isArray(cards) ? cards.filter(card =>
        card && card.hasModelPick === true && card.estimateOnly !== true &&
        normalizeMarket(card.label) && normalizeSignal(normalizeMarket(card.label), card.next)
      ) : [];
      if (canonicalPeriod(targetPeriod) && candidates.length) {
        const signature = candidates.map(card =>
          normalizeMarket(card.label) + "|" + String(card.name || "") + "|" + String(card.next || "")
        ).sort().join(";");
        const key = canonicalPeriod(targetPeriod) + "|" + signature;
        if (lastRecordedSignature.get(timeframe) !== key) {
          const result = await record(timeframe, targetPeriod, candidates);
          if (result.saved > 0) changed = true;
          lastRecordedSignature.set(timeframe, key);
        }
      }
      if (changed) {
        await trim();
        await refresh();
        syncCloud(timeframe);
      }
    } catch (error) {
      const status = root.document && root.document.getElementById("strategyPredictionStatus");
      if (status) status.textContent = "Strategy history sync error: " + error.message;
      if (root.console && root.console.warn) root.console.warn("Strategy prediction history:", error);
    }
  }


  const CLOUD_WORKER_BASE = "https://quant-wingo-proxy.akingstar205.workers.dev";
  const cloudSyncInFlight = new Map();
  const cloudSyncStatus = new Map();

  function isSettled(row) {
    return Boolean(row && ["HIT", "MISS", "EXPIRED"].includes(String(row.status || "").toUpperCase()));
  }

  async function mergeCloudRowsIntoLocal(timeframe, cloudRows) {
    const incoming = (Array.isArray(cloudRows) ? cloudRows : []).filter(row => {
      if (!row || row.timeframe !== timeframe || !canonicalPeriod(row.period)) return false;
      const market = normalizeMarket(row.market);
      const expectedId = timeframe + "|" + canonicalPeriod(row.period) + "|" + encodeURIComponent(String(row.strategyId || ""));
      return market && normalizeSignal(market, row.predicted) &&
        (row.id === expectedId || row.id === "legacy|" + expectedId);
    });
    if (!incoming.length) return 0;
    const database = await openDb();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const request = store.getAll();
      let changed = 0;
      request.onsuccess = () => {
        const local = new Map((request.result || []).map(row => [row.id, row]));
        incoming.forEach(cloudRow => {
          const previous = local.get(cloudRow.id);
          if (!previous) {
            store.add(cloudRow);
            changed++;
            return;
          }
          if (previous.predicted !== cloudRow.predicted ||
              previous.market !== cloudRow.market ||
              previous.strategyId !== cloudRow.strategyId) return;
          if (previous.status === "PENDING" && isSettled(cloudRow) &&
              (cloudRow.status === "EXPIRED" ||
               (Number.isInteger(cloudRow.actualNumber) && cloudRow.actualNumber >= 0 && cloudRow.actualNumber <= 9))) {
            store.put({ ...previous, ...cloudRow, createdAt: previous.createdAt || cloudRow.createdAt });
            changed++;
          }
        });
      };
      transaction.oncomplete = () => resolve(changed);
      transaction.onerror = () => reject(transaction.error || new Error("Cloud strategy history restore failed"));
      transaction.onabort = () => reject(transaction.error || new Error("Cloud strategy history restore aborted"));
    });
  }

  async function strategyCloudRequest(url, options = {}) {
    if (typeof root.fetch !== "function") throw new Error("Browser fetch is unavailable");
    const response = await root.fetch(url, {
      ...options,
      cache: "no-store",
      headers: { "Accept": "application/json", ...(options.headers || {}) }
    });
    let body = null;
    try { body = await response.json(); } catch (_) {}
    if (!response.ok || !body || body.ok !== true)
      throw new Error(String(body && body.error || "Strategy cloud HTTP " + response.status).slice(0, 220));
    return body;
  }

  function syncCloud(timeframe) {
    if (!["30s", "1m"].includes(timeframe)) return Promise.resolve({ ok: false, error: "Invalid timeframe" });
    if (cloudSyncInFlight.has(timeframe)) return cloudSyncInFlight.get(timeframe);
    const task = (async () => {
      const snapshotUrl = CLOUD_WORKER_BASE + "/strategy-history/snapshot?game=" + encodeURIComponent(timeframe);
      const snapshot = await strategyCloudRequest(snapshotUrl);
      if (snapshot.game !== timeframe || !Array.isArray(snapshot.rows))
        throw new Error("Strategy cloud snapshot shape is invalid");
      await mergeCloudRowsIntoLocal(timeframe, snapshot.rows);
      await trim();
      const localRows = (await readAll()).filter(row => row && row.timeframe === timeframe);
      const cloudById = new Map(snapshot.rows.map(row => [row.id, row]));
      const conflicts = localRows.filter(row => {
        const cloudRow = cloudById.get(row.id);
        if (!cloudRow) return false;
        if (row.predicted !== cloudRow.predicted || row.market !== cloudRow.market ||
            row.strategyId !== cloudRow.strategyId) return true;
        return isSettled(row) && isSettled(cloudRow) &&
          (row.status !== cloudRow.status || row.actualNumber !== cloudRow.actualNumber);
      });
      const upload = localRows.filter(row => {
        const cloudRow = cloudById.get(row.id);
        if (!cloudRow) return true;
        return row.predicted === cloudRow.predicted && row.market === cloudRow.market &&
          row.strategyId === cloudRow.strategyId && row.status !== "PENDING" &&
          cloudRow.status === "PENDING";
      });
      let uploaded = 0;
      for (let offset = 0; offset < upload.length; offset += 200) {
        const batch = upload.slice(offset, offset + 200);
        const result = await strategyCloudRequest(CLOUD_WORKER_BASE + "/strategy-history/sync?game=" + encodeURIComponent(timeframe), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rows: batch })
        });
        if (result.game !== timeframe) throw new Error("Strategy cloud sync timeframe mismatch");
        uploaded += batch.length;
      }
      const verified = await strategyCloudRequest(snapshotUrl);
      const verifiedById = new Map(verified.rows.map(row => [row.id, row]));
      for (const row of upload) {
        const saved = verifiedById.get(row.id);
        if (!saved || saved.predicted !== row.predicted ||
            (row.status !== "PENDING" &&
             (saved.status !== row.status || saved.actualNumber !== row.actualNumber))) {
          throw new Error("Strategy cloud read-back verification failed for period " + row.period);
        }
      }
      const status = { ok: conflicts.length === 0, timeframe, local: localRows.length,
        cloud: verified.rows.length, uploaded, restored: snapshot.rows.length,
        conflicts: conflicts.length,
        ...(conflicts.length ? { error: conflicts.length + " local/cloud conflict(s) preserved without overwrite" } : {}) };
      cloudSyncStatus.set(timeframe, status);
      await refresh();
      return status;
    })().catch(error => {
      const status = { ok: false, timeframe, error: String(error && error.message || error).slice(0, 220) };
      cloudSyncStatus.set(timeframe, status);
      if (root.console && root.console.warn) root.console.warn(timeframe + " strategy cloud backup:", error);
      refresh();
      return status;
    }).finally(() => cloudSyncInFlight.delete(timeframe));
    cloudSyncInFlight.set(timeframe, task);
    return task;
  }

  let migrationInFlight = null;

  function validTimestamp(value) {
    const parsed = Date.parse(value || "");
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
  }

  function legacyCandidate(timeframe, item, source) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const period = canonicalPeriod(item.period ?? item.issueNumber ?? item.issue);
    if (!period) return null;
    const market = normalizeMarket(item.market || (source === "performance" ? "NUMBER" : "NUMBER"));
    if (!["NUMBER", "BIG_SMALL"].includes(market)) return null;
    const rawPredicted = market === "NUMBER" ? (item.number ?? item.predicted) : (item.size ?? item.predicted);
    const predicted = normalizeSignal(market, rawPredicted);
    if (!predicted) return null;
    const oldStatus = String(item.status || "").toUpperCase();
    const actualRaw = item.actualNumber ?? (item.settlementRecord && item.settlementRecord.number);
    const actualNumber = actualRaw === null || actualRaw === undefined || actualRaw === ""
      ? null : Number(actualRaw);
    let status = "PENDING";
    if (oldStatus === "EXPIRED") status = "EXPIRED";
    else if (oldStatus === "MATCH" || oldStatus === "MISS" || oldStatus === "HIT") {
      if (!Number.isInteger(actualNumber) || actualNumber < 0 || actualNumber > 9) return null;
      status = outcomeFor(market, predicted, actualNumber) ? "HIT" : "MISS";
      const claimedHit = oldStatus === "MATCH" || oldStatus === "HIT";
      if (claimedHit !== (status === "HIT")) return null;
    } else if (oldStatus !== "PENDING" && source !== "performance") return null;
    else if (source === "performance" && Number.isInteger(actualNumber) && actualNumber >= 0 && actualNumber <= 9) {
      status = outcomeFor(market, predicted, actualNumber) ? "HIT" : "MISS";
    } else if (oldStatus !== "PENDING" && source === "performance") return null;

    const model = String(item.model || item.strategyName || item.strategy || (market === "NUMBER" ? "number-model" : "size-model"))
      .replace(/^history-v[0-9]+-/, "").trim().slice(0, 100);
    const strategyName = "Legacy aggregate · " + model;
    const strategyId = "legacy-aggregate|" + market + "|" + model.toLowerCase();
    const actual = actualNumber === null ? null :
      market === "NUMBER" ? String(actualNumber) :
      (actualNumber >= 5 ? "BIG" : "SMALL");
    const settledAt = validTimestamp(item.evaluatedAt || item.settlementVerifiedAt || item.settledAt);
    const createdAt = validTimestamp(item.createdAt || item.timestamp || item.created || item.time);
    const confidenceValue = Number(item.confidence ?? item.validationScore);
    const sampleValue = Number(item.sampleSize ?? item.tested);
    const id = "legacy|" + timeframe + "|" + period + "|" + encodeURIComponent(strategyId);
    return {
      id, timeframe, period, market, strategyId, strategyName, predicted, actual,
      actualNumber: actualNumber !== null && Number.isInteger(actualNumber) && actualNumber >= 0 && actualNumber <= 9 ? actualNumber : null,
      status, confidence: Number.isFinite(confidenceValue) && confidenceValue >= 0 && confidenceValue <= 100 ? confidenceValue : null,
      confidenceType: "legacy-source-value-not-calibrated",
      sampleSize: Number.isFinite(sampleValue) && sampleValue >= 0 ? Math.floor(sampleValue) : 0,
      createdAt, settledAt, sourceType: source === "performance" ? "LEGACY_PERFORMANCE_MIGRATION" : "LEGACY_LOCKED_MIGRATION",
      schemaVersion: 1
    };
  }

  async function migrateLegacyFromLocalStorage() {
    if (migrationInFlight) return migrationInFlight;
    migrationInFlight = (async () => {
      if (!root.localStorage) return { imported: 0, skipped: true };
      let locked = {}, performance = [];
      try {
        locked = JSON.parse(root.localStorage.getItem("wingo_locked_predictions_v1") || "{}");
        if (!locked || typeof locked !== "object" || Array.isArray(locked)) locked = {};
      } catch (error) {
        console.warn("Legacy locked ledger migration skipped; original value preserved:", error);
        locked = {};
      }
      try {
        performance = JSON.parse(root.localStorage.getItem("wingo_performance_history_v1") || "[]");
        if (!Array.isArray(performance)) performance = [];
      } catch (error) {
        console.warn("Legacy performance migration skipped; original value preserved:", error);
        performance = [];
      }
      const candidates = new Map();
      const conflicts = new Set();
      ["30s", "1m"].forEach(timeframe => {
        const list = Array.isArray(locked[timeframe]) ? locked[timeframe] : [];
        list.forEach(item => {
          const row = legacyCandidate(timeframe, item, "locked");
          if (!row) return;
          const previous = candidates.get(row.id);
          if (previous && (previous.predicted !== row.predicted ||
              previous.actualNumber !== row.actualNumber ||
              previous.status !== row.status)) conflicts.add(row.id);
          else if (!previous || (previous.status === "PENDING" && row.status !== "PENDING")) candidates.set(row.id, row);
        });
      });
      performance.forEach(item => {
        const timeframe = String(item && item.timeframe || "");
        if (!["30s", "1m"].includes(timeframe)) return;
        const row = legacyCandidate(timeframe, item, "performance");
        if (!row) return;
        const previous = candidates.get(row.id);
        if (previous && (previous.predicted !== row.predicted ||
            (previous.actualNumber !== null && row.actualNumber !== null && previous.actualNumber !== row.actualNumber))) {
          conflicts.add(row.id);
        } else if (!previous || (previous.status === "PENDING" && row.status !== "PENDING")) {
          candidates.set(row.id, row);
        }
      });
      conflicts.forEach(id => {
        candidates.delete(id);
        console.warn("Conflicting legacy prediction rows skipped:", id);
      });
      if (!candidates.size) return { imported: 0, skipped: false };
      const database = await openDb();
      return new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        const getAll = store.getAll();
        let imported = 0;
        getAll.onsuccess = () => {
          const existing = new Map((getAll.result || []).map(row => [row.id, row]));
          candidates.forEach(row => {
            const previous = existing.get(row.id);
            if (!previous) {
              store.add(row);
              imported++;
              return;
            }
            if (previous.predicted !== row.predicted ||
                (previous.actualNumber !== null && row.actualNumber !== null && previous.actualNumber !== row.actualNumber)) {
              console.warn("Existing IndexedDB legacy record conflicts; preserved:", row.id);
              return;
            }
            if (previous.status === "PENDING" && row.status !== "PENDING") {
              store.put({ ...previous, ...row, createdAt: previous.createdAt || row.createdAt });
              imported++;
            }
          });
        };
        transaction.oncomplete = () => resolve({ imported, skipped: false });
        transaction.onerror = () => reject(transaction.error || new Error("Legacy history migration failed"));
        transaction.onabort = () => reject(transaction.error || new Error("Legacy history migration aborted"));
      });
    })().finally(() => { migrationInFlight = null; });
    return migrationInFlight;
  }

  function clear() {
    return openDb().then(database => new Promise((resolve, reject) => {
      let transaction;
      try {
        transaction = database.transaction(STORE, "readwrite");
        transaction.objectStore(STORE).clear();
      } catch (error) {
        reject(error);
        return;
      }
      transaction.oncomplete = () => {
        lastSettledPeriod.clear();
        lastRecordedSignature.clear();
        resolve(true);
      };
      transaction.onerror = () => reject(
        transaction.error || new Error("Could not clear strategy prediction history")
      );
      transaction.onabort = () => reject(
        transaction.error || new Error("Strategy prediction history reset aborted")
      );
    }));
  }

  function init() {
    if (!root.document) return;
    ["strategyHistoryFilterTimeframe", "strategyHistoryFilterStrategy", "strategyHistoryFilterStatus",
      "strategyHistoryFilterFrom", "strategyHistoryFilterTo"].forEach(id => {
      const element = root.document.getElementById(id);
      if (element) element.addEventListener("change", refresh);
    });
    const exportButton = root.document.getElementById("strategyHistoryExportCsv");
    if (exportButton) exportButton.addEventListener("click", exportCsv);
    migrateLegacyFromLocalStorage().then(async () => {
      await Promise.all(["30s", "1m"].map(timeframe => syncCloud(timeframe)));
      await refresh();
    }).catch(error => {
      if (root.console && root.console.warn) root.console.warn("Legacy prediction migration:", error);
      refresh();
    });
  }

  root.WingoStrategyHistory = {
    canonicalPeriod, normalizeMarket, normalizeSignal, outcomeFor,
    buildScoreboard, csv, record, settle, trim, clear, refresh, process, syncCloud,
    migrateLegacyFromLocalStorage, init
  };
  if (root.document) {
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
})(typeof window !== "undefined" ? window : globalThis);
