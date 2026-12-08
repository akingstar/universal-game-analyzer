const ALLOWED = "https://akingstar.github.io";

const FIREBASE =
  "https://fuck-u-1fd9c-default-rtdb.firebaseio.com";

const ENDPOINTS = {
  "30s": "https://draw.ar-lottery01.com/WinGo/WinGo_30S/GetHistoryIssuePage.json",
  "1m": "https://draw.ar-lottery01.com/WinGo/WinGo_1M/GetHistoryIssuePage.json"
};

const FALLBACK_ENDPOINTS = {
  "30s": "https://draw.ar-lottery06.com/WinGo/WinGo_30S/GetHistoryIssuePage.json",
  "1m": "https://draw.ar-lottery06.com/WinGo/WinGo_1M/GetHistoryIssuePage.json"
};

function responseHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOWED,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store"
  };
}

function extractRows(data) {
  const rows = data?.data?.list ||
    data?.data?.records ||
    data?.data?.history ||
    data?.history ||
    data?.list ||
    data?.records ||
    [];

  return Array.isArray(rows) ? rows : [];
}

function normalize(row) {
  if (!row || typeof row !== "object") return null;

  const period = String(
    row.issueNumber ?? row.issue ?? row.period ??
    row.issue_no ?? row.periodNumber ?? ""
  );

  const raw = row.number ?? row.openNumber ??
    row.result ?? row.lotteryNumber ?? row.open_num;

  const numberText = String(raw ?? "").split(",")[0].trim();

  if (!/^\d+$/.test(period) ||
      !/^[0-9]$/.test(numberText)) return null;

  const number = Number(numberText);
  const normalizedPeriod = BigInt(period).toString();

  return {
    issueNumber: normalizedPeriod,
    number: String(number)
  };
}

function getWingoPeriodAgeMs(period, now = Date.now()) {
  const value = String(period ?? "");
  if (!/^20\d{12}\d*$/.test(value)) return null;

  const parts = value.slice(0, 14);
  const year = Number(parts.slice(0, 4));
  const month = Number(parts.slice(4, 6));
  const day = Number(parts.slice(6, 8));
  const hour = Number(parts.slice(8, 10));
  const minute = Number(parts.slice(10, 12));
  const second = Number(parts.slice(12, 14));

  const wallClock = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallClock);
  if (check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day ||
      hour > 23 || minute > 59 || second > 59) return null;

  // WinGo issue IDs may encode UTC or India local time. Compare both
  // interpretations so timezone differences cannot make a stale feed look live.
  return Math.min(
    Math.abs(now - wallClock),
    Math.abs(now - (wallClock - 330 * 60 * 1000))
  );
}

function validateWingoPayload(game, data, now = Date.now()) {
  const records = extractRows(data).map(normalize).filter(Boolean);
  if (!records.length) throw new Error(game + " upstream returned no valid periods");
  records.sort((a, b) => {
    const x = BigInt(a.issueNumber), y = BigInt(b.issueNumber);
    return x > y ? -1 : x < y ? 1 : 0;
  });
  const latestPeriod = records[0].issueNumber;
  const ageMs = getWingoPeriodAgeMs(latestPeriod, now);
  const maxAgeMs = game === "30s" ? 180000 : 300000;
  return {
    records, latestPeriod, ageMs,
    ageMinutes: ageMs === null ? null : Number((ageMs / 60000).toFixed(2)),
    maxAgeMs, stale: ageMs === null || ageMs > maxAgeMs
  };
}
function isUpstreamAtLeastAsNewAsStored(upstreamPeriod, storedPeriod) {
  if (!storedPeriod) return true;
  try { return BigInt(String(upstreamPeriod)) >= BigInt(String(storedPeriod)); }
  catch (_) { return false; }
}
function buildCacheBustedUrl(targetUrl, timestamp = Date.now(), randomValue = Math.random()) {
  const url = new URL(targetUrl);
  url.searchParams.set("ts", String(timestamp));
  url.searchParams.set("r", String(randomValue).replace(/^0\./, "") || "0");
  return url.toString();
}
async function readLatestStoredPeriod(game) {
  const url = FIREBASE + "/universal-game-analyzer/history/wingo_" + game + ".json";
  const response = await fetch(url, {
    headers: { "Accept": "application/json", "Cache-Control": "no-cache, no-store", "Pragma": "no-cache" },
    cache: "no-store"
  });
  if (!response.ok) throw new Error(game + " Firebase comparison HTTP " + response.status);
  const stored = await response.json();
  const rows = stored && typeof stored === "object" && !Array.isArray(stored) ? Object.values(stored) : [];
  const periods = rows.map(normalize).filter(Boolean).map(row => row.issueNumber);
  periods.sort((a, b) => BigInt(a) > BigInt(b) ? -1 : BigInt(a) < BigInt(b) ? 1 : 0);
  return periods[0] || null;
}

function buildUpstreamHeaderProfiles(targetUrl) {
  let origin = "";
  try {
    origin = new URL(targetUrl).origin;
  } catch (_) {
    origin = "";
  }
  const ref = origin ? origin + "/" : "";

  return [
    {
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "en-US,en;q=0.9,hi;q=0.8",
      "Cache-Control": "no-cache",
      "Pragma": "no-cache",
      ...(origin ? { "Origin": origin, "Referer": ref } : {}),
      "User-Agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
    },
    {
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "en-GB,en-US;q=0.9,en;q=0.8",
      "Cache-Control": "no-cache",
      ...(origin ? { "Origin": origin, "Referer": ref } : {}),
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
    },
    {
      "Accept": "application/json",
      "User-Agent": "Mozilla/5.0"
    }
  ];
}

async function fetchUpstreamWithRetry(game, env = {}) {
  const retryable = new Set([408, 425, 429, 500, 502, 503, 504]);
  let storedLatestPeriod = null;
  try { storedLatestPeriod = await readLatestStoredPeriod(game); }
  catch (error) {
    console.warn("Wingo stored-period comparison unavailable:", game, String(error.message || error));
  }
  const botEndpoint = game === "30s"
    ? "https://api.wingobot.com/v2/30-sec-game-history"
    : "https://api.wingobot.com/v2/1-min-game-history";
  const targets = [];
  if (typeof env.WINGOBOT_API_KEY === "string" && env.WINGOBOT_API_KEY.trim()) {
    targets.push({
      url: botEndpoint,
      headers: {
        "Accept": "application/json",
        "Authorization": "Bearer " + env.WINGOBOT_API_KEY.trim(),
        "Cache-Control": "no-cache, no-store",
        "Pragma": "no-cache",
        "User-Agent": "AK-WinGo-Cloud-Collector/1.0"
      }
    });
  }
  for (const url of [ENDPOINTS[game], FALLBACK_ENDPOINTS[game]].filter(Boolean)) {
    targets.push({ url, headers: null });
  }
  let lastError;

  for (const target of targets) {
    const profiles = target.headers ? [target.headers] : buildUpstreamHeaderProfiles(target.url);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const headers = {
        ...profiles[(attempt - 1) % profiles.length],
        "Cache-Control": "no-cache, no-store",
        "Pragma": "no-cache"
      };
      const targetUrl = buildCacheBustedUrl(target.url, Date.now());
      try {
        const response = await fetch(targetUrl, {
          headers, redirect: "follow", cache: "no-store"
        });

        if (response.ok) {
          try {
            const data = await response.clone().json();
            const validation = validateWingoPayload(game, data);
            if (!isUpstreamAtLeastAsNewAsStored(validation.latestPeriod, storedLatestPeriod)) {
              lastError = new Error("Older Wingo upstream (" + game + "): upstream period " +
                validation.latestPeriod + " is older than Firebase period " + storedLatestPeriod);
              console.warn("Wingo upstream older than stored history:", game, targetUrl);
              break;
            }
            console.log("Wingo upstream selected:", game, targetUrl,
              "stale=" + validation.stale, "latest=" + validation.latestPeriod);
            return { response, data, validation, storedLatestPeriod };
          } catch (error) {
            lastError = error;
            console.warn("Wingo upstream payload rejected:", game, targetUrl, String(error.message || error));
            if (String(error.message || error).startsWith("Stale Wingo upstream")) break;
            if (attempt === 3) break;
            await new Promise(resolve => setTimeout(resolve, attempt * 1000));
            continue;
          }
        }

        const status = response.status;
        const detail = [
          game + " upstream HTTP " + status,
          "host=" + new URL(targetUrl).host,
          "server=" + (response.headers.get("Server") || "unknown"),
          "cf-ray=" + (response.headers.get("CF-Ray") || "unknown"),
          "retry-after=" + (response.headers.get("Retry-After") || "none")
        ].join("; ");

        lastError = new Error(detail);
        console.warn("Wingo upstream failed:", detail);

        if (!retryable.has(status) || attempt === 3) break;
      } catch (error) {
        lastError = error;
        console.warn(
          "Wingo upstream request failed:",
          game,
          new URL(targetUrl).host,
          attempt,
          String(error.message || error)
        );

        if (attempt === 3) break;
      }

      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }

  throw lastError || new Error(game + " upstream unavailable");
}

function buildUnavailableHistoryPayload(game, upstreamError, fallbackError) {
  const message = value => String(value && value.message || value || "unavailable").slice(0, 240);
  const meta = {
    game, stale: true, live: false, source: "none",
    crowdDataAvailable: false, crowdSource: "none",
    upstreamStatus: "unavailable",
    upstreamError: message(upstreamError),
    fallbackError: message(fallbackError),
    latestPeriod: null, ageMinutes: null, returnedRecords: 0,
    historyComplete: false, historyScope: "unavailable",
    signalAllowed: false,
    note: "No cached history could be read. Predictions are prior estimates only; live actions remain disabled."
  };
  return { data: { list: [] }, history: [], list: [], meta };
}

async function readLastKnownHistory(game, error) {
  const url = FIREBASE + "/universal-game-analyzer/history/wingo_" + game + ".json";
  const response = await fetch(url, {
    headers: { "Accept": "application/json" },
    cf: { cacheTtl: 0, cacheEverything: false }
  });
  if (!response.ok) throw new Error(game + " Firebase fallback HTTP " + response.status);
  const stored = await response.json();
  const rows = stored && typeof stored === "object" && !Array.isArray(stored)
    ? Object.values(stored) : [];
  const records = rows.map(normalize).filter(Boolean);
  records.sort((a, b) => {
    const x = BigInt(a.issueNumber), y = BigInt(b.issueNumber);
    return x > y ? -1 : x < y ? 1 : 0;
  });
  if (!records.length) throw new Error(game + " has no last-known Firebase history");
  const latestPeriod = records[0].issueNumber;
  const ageMs = getWingoPeriodAgeMs(latestPeriod);
  return {
    history: records,
    meta: {
      game,
      stale: true,
      live: false,
      source: "firebase-last-known",
      crowdDataAvailable: false,
      crowdSource: "none",
      upstreamStatus: "unavailable-or-stale",
      upstreamError: String(error && error.message || error || "upstream unavailable").slice(0, 240),
      latestPeriod,
      ageMinutes: ageMs === null ? null : Math.round(ageMs / 60000),
      returnedRecords: records.length,
      historyComplete: true,
      historyScope: "stored-history",
      signalAllowed: false,
      note: "Last-known history is display/backtest-only. Fresh upstream data is required for live signals."
    }
  };
}

async function collectGame(game, suppliedData = null, env = {}) {
  let data = suppliedData;
  let upstreamValidation = null;
  if (data === null) {
    const upstream = await fetchUpstreamWithRetry(game, env);
    data = upstream.data;
    upstreamValidation = upstream.validation;
  }

  const rows = extractRows(data);

  const payload = Object.create(null);
  const conflicts = new Set();

  for (const row of rows) {
    const record = normalize(row);
    if (!record) continue;

    const period = record.issueNumber;

    if (conflicts.has(period)) continue;

    if (Object.prototype.hasOwnProperty.call(payload, period)) {
      if (payload[period].number !== record.number) {
        delete payload[period];
        conflicts.add(period);
      }
      continue;
    }

    payload[period] = record;
  }

  if (conflicts.size) {
    console.warn(
      game + " conflicting upstream periods skipped:",
      [...conflicts]
    );
  }

  const count = Object.keys(payload).length;
  if (!count)
    throw new Error(game + " returned no valid results");

  const historyUrl =
    FIREBASE + "/universal-game-analyzer/history/wingo_" +
    game + ".json";

  // Use Firebase ETags to prevent concurrent runs overwriting newer history.
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const existingResponse = await fetch(historyUrl, {
      headers: {
        "Accept": "application/json",
        "X-Firebase-ETag": "true"
      },
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    if (!existingResponse.ok)
      throw new Error(game + " Firebase history read HTTP " +
        existingResponse.status);

    const etag = existingResponse.headers.get("ETag");
    if (!etag)
      throw new Error(game + " Firebase ETag unavailable; write aborted");

    const existingData = await existingResponse.json();

    if (existingData !== null &&
        (typeof existingData !== "object" ||
         Array.isArray(existingData))) {
      throw new Error(game + " Firebase history has invalid structure");
    }

    const existing = existingData || {};
    const additions = Object.create(null);
    let alreadyPresent = 0;
    let conflictsSkipped = 0;

    for (const [period, record] of Object.entries(payload)) {
      const existingKey = Object.keys(existing).find(key => {
        if (!/^\d+$/.test(key)) return false;

        try {
          return BigInt(key).toString() === period;
        } catch (_) {
          return false;
        }
      });

      if (existingKey === undefined) {
        additions[period] = record;
        continue;
      }

      const oldNumber = String(
        existing[existingKey]?.number ??
        existing[existingKey]?.result ?? ""
      );

      if (oldNumber === record.number) {
        alreadyPresent++;
      } else {
        conflictsSkipped++;
        console.warn(
          game + " existing normalized-period conflict skipped:",
          period
        );
      }
    }

    const newCount = Object.keys(additions).length;

    if (!newCount) {
      return {
        game, saved: 0, alreadyPresent, conflictsSkipped, attempts: attempt,
        ...(upstreamValidation ? {
          latestPeriod: upstreamValidation.latestPeriod,
          stale: upstreamValidation.stale, live: !upstreamValidation.stale,
          signalAllowed: !upstreamValidation.stale,
          ageMinutes: upstreamValidation.ageMinutes, source: "upstream"
        } : {})
      };
    }

    // Firebase ETag conditional writes use PUT.
    // Merge against the latest snapshot and reject stale ETags.
    // Preserve complete Firebase history; append new periods only.
    const merged = { ...existing, ...additions };

    const save = await fetch(historyUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": etag
      },
      body: JSON.stringify(merged),
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    if (save.status === 412) {
      console.warn(
        game + " Firebase history changed concurrently; retrying:",
        attempt
      );
      continue;
    }

    if (!save.ok)
      throw new Error(game + " Firebase conditional save HTTP " +
        save.status);

    return {
      game, saved: newCount, alreadyPresent, conflictsSkipped, attempts: attempt,
      ...(upstreamValidation ? {
        latestPeriod: upstreamValidation.latestPeriod,
        stale: upstreamValidation.stale, live: !upstreamValidation.stale,
        signalAllowed: !upstreamValidation.stale,
        ageMinutes: upstreamValidation.ageMinutes, source: "upstream"
      } : {})
    };
  }

  throw new Error(
    game + " Firebase history kept changing; retry limit reached"
  );
}

async function writeCronStatus(summary) {
  const url =
    FIREBASE + "/universal-game-analyzer/worker_status.json";

  const response = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(summary),
    cf: { cacheTtl: 0, cacheEverything: false }
  });

  if (!response.ok) {
    throw new Error("Firebase cron status HTTP " + response.status);
  }

  return true;
}


function buildWorkerStrategy84(hist) {
  const base = Array(10).fill(0);

  if (hist.length >= 3) {
    const n1 = hist[hist.length - 1];
    const n2 = hist[hist.length - 2];
    const n3 = hist[hist.length - 3];
    const w3 = (((3 * n1 + 2 * n2 + n3) % 10) + 10) % 10;
    base[w3] += 1.3;
    base[(w3 + 5) % 10] += 0.45;
  }

  const last = hist[hist.length - 1];
  for (let i = 0; i < hist.length - 1; i++) {
    if (hist[i] === last) {
      base[hist[i + 1]] += 0.35 + 0.35 * (i / Math.max(1, hist.length - 1));
    }
  }

  if (!base.some(Boolean)) {
    hist.slice(-12).forEach((n, i, arr) => {
      base[n] += Math.pow(0.8, arr.length - 1 - i);
    });
  }

  const ref = Array(10).fill(0);
  hist.slice(-12).forEach((n, i, arr) => {
    ref[n] += Math.pow(0.8, arr.length - 1 - i);
  });

  let bTop = 0, rTop = 0;
  for (let d = 1; d < 10; d++) {
    if (base[d] > base[bTop]) bTop = d;
    if (ref[d] > ref[rTop]) rTop = d;
  }

  if (bTop === rTop && ((bTop >= 5) === (rTop >= 5))) {
    const maxB = Math.max(...base);
    const inv = Array(10).fill(0);
    for (let d = 0; d < 10; d++) {
      inv[9 - d] = Math.max(0.05, (maxB - base[d]) + 0.15);
    }
    return inv;
  }

  return base;
}

function workerSelectModel(history) {
  const methods = ["strategy84", "ngram", "transition", "recency", "frequency"];
  function guess(h, method) {
    if (!h.length) return [];
    const scores = Array(10).fill(0);
    if (method === "ngram") {
      for (let k = Math.min(4, h.length - 1); k >= 1; k--) {
        const tail = h.slice(-k);
        const counts = Array(10).fill(0);
        for (let i = 0; i < h.length - k; i++) {
          if (tail.every((v, j) => h[i + j] === v)) counts[h[i + k]]++;
        }
        if (counts.reduce((a, b) => a + b, 0) >= 2) {
          const top = counts.map((score, digit) => ({ score, digit }))
            .filter(x => x.score > 0)
            .sort((a, b) => b.score - a.score || a.digit - b.digit)
            .slice(0, 3).map(x => x.digit);
          if (top.length === 3) return top;
          const fb = Array(10).fill(0);
          h.slice(-12).forEach((n, i, arr) => { fb[n] += Math.pow(0.8, arr.length - 1 - i); });
          const ex = fb.map((score, digit) => ({ score, digit }))
            .filter(x => !top.includes(x.digit))
            .sort((a, b) => b.score - a.score || a.digit - b.digit)
            .map(x => x.digit);
          return [...top, ...ex].slice(0, 3);
        }
      }
      h.slice(-12).forEach((n, i, arr) => { scores[n] += Math.pow(0.8, arr.length - 1 - i); });
    } else if (method === "transition") {
      const last = h[h.length - 1];
      for (let i = 0; i < h.length - 1; i++) {
        if (h[i] === last) scores[h[i + 1]] += 0.5 + (i / h.length);
      }
      if (!scores.some(Boolean)) {
        h.slice(-12).forEach((n, i, arr) => { scores[n] += Math.pow(0.8, arr.length - 1 - i); });
      }
    } else if (method === "recency") {
      h.slice(-15).forEach((n, i, arr) => { scores[n] += Math.pow(0.75, arr.length - 1 - i); });
    } else if (method === "strategy84") {
      const s84 = buildWorkerStrategy84(h);
      for (let d = 0; d < 10; d++) scores[d] += s84[d];
    } else {
      h.slice(-30).forEach(n => scores[n]++);
    }
    return scores.map((score, digit) => ({ score, digit }))
      .sort((a, b) => b.score - a.score || a.digit - b.digit)
      .slice(0, 3).map(x => x.digit);
  }

  function evalMethod(method, from, to) {
    let top1 = 0, top3 = 0, sizeHits = 0, tested = 0;
    for (let i = from; i < to; i++) {
      const actual = history[i];
      const g = guess(history.slice(0, i), method);
      if (!g.length) continue;
      tested++;
      if (g[0] === actual) top1++;
      if (g.includes(actual)) top3++;
      if ((g[0] >= 5) === (actual >= 5)) sizeHits++;
    }
    return tested ? ((sizeHits / tested) * 50 + (top3 / tested) * 30 + (top1 / tested) * 20) : 0;
  }

  // Validate only the latest 60 points; each test uses all earlier history.
  const validationStart = Math.max(30, history.length - 60);
  const best = methods.sort(
    (a, b) =>
      evalMethod(b, validationStart, history.length) -
      evalMethod(a, validationStart, history.length)
  )[0] || "frequency";
  const top3 = guess(history, best);
  const num = top3[0] ?? 0;
  return { method: best, number: num, top3 };
}

function workerActualDigit(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const text = String(value).trim();
  if (!/^\d$/.test(text)) return null;
  return Number(text);
}

async function autoPredictAndSettle(game) {
  const lockUrl = FIREBASE + "/universal-game-analyzer/predictions/locked/" + game + "/byPeriod.json";
  const perfUrl = FIREBASE + "/universal-game-analyzer/predictions/performance/" + game + "/byPeriod.json";
  const [histRes, lockRes, perfRes] = await Promise.all([
    fetch(FIREBASE + "/universal-game-analyzer/history/wingo_" + game + ".json"),
    fetch(lockUrl, { headers: { "X-Firebase-ETag": "true" } }),
    fetch(perfUrl, { headers: { "X-Firebase-ETag": "true" } })
  ]);
  if (!histRes.ok) throw new Error("Firebase history GET HTTP " + histRes.status);
  if (!lockRes.ok) throw new Error("Firebase locked GET HTTP " + lockRes.status);
  if (!perfRes.ok) throw new Error("Firebase performance GET HTTP " + perfRes.status);

  const histObj = (await histRes.json()) || {};
  const lockObj = (await lockRes.json()) || {};
  const perfObj = (await perfRes.json()) || {};
  if (typeof histObj !== "object" || Array.isArray(histObj) ||
      typeof lockObj !== "object" || Array.isArray(lockObj) ||
      typeof perfObj !== "object" || Array.isArray(perfObj)) {
    throw new Error("Firebase ledger has invalid structure; writes aborted");
  }

  const lockEtag = lockRes.headers.get("ETag");
  const perfEtag = perfRes.headers.get("ETag");
  if (!lockEtag || !perfEtag)
    throw new Error("Firebase ETag missing; refusing non-conditional settlement writes");

  const histMap = new Map();
  for (const [k, v] of Object.entries(histObj)) {
    const pStr = String(v?.issueNumber ?? v?.period ?? k);
    const n = workerActualDigit(v?.number ?? v?.result);
    if (/^\d+$/.test(pStr) && n !== null) {
      const period = BigInt(pStr).toString();
      if (histMap.has(period) && histMap.get(period) !== n) {
        histMap.delete(period);
        console.warn(game + " conflicting Firebase history period excluded:", period);
      } else if (!histMap.has(period)) {
        histMap.set(period, n);
      }
    }
  }
  if (histMap.size < 60)
    return { ok: false, reason: "insufficient history: " + histMap.size };

  const sortedPeriods = [...histMap.keys()].sort((a, b) => {
    const x = BigInt(a), y = BigInt(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const latestPeriod = sortedPeriods[sortedPeriods.length - 1];
  const latestBig = BigInt(latestPeriod);
  const nextPeriod = (latestBig + 1n).toString().padStart(latestPeriod.length, "0");

  const lockPatch = {};
  const perfPatch = {};
  const nowIso = new Date().toISOString();
  const colOf = n => n === 0 ? "RED/VIOLET" : n === 5 ? "GREEN/VIOLET" : (n % 2 === 0 ? "RED" : "GREEN");
  const sizeOf = n => n >= 5 ? "BIG" : "SMALL";

  // Retry-safe: settle pending rows, then repair metadata/performance for
  // already-settled rows so a failed second write is recovered next run.
  for (const [k, item] of Object.entries(lockObj)) {
    if (!item || typeof item !== "object") continue;
    const pRaw = String(item.period || k);
    if (!/^\d+$/.test(pRaw)) continue;
    const pKey = BigInt(pRaw).toString();
    const status = String(item.status || "").toUpperCase();
    if (!["PENDING", "MATCH", "MISS", "EXPIRED"].includes(status)) continue;

    let settled = item;
    if (status === "PENDING" && histMap.has(pKey)) {
      const actual = histMap.get(pKey);
      const predicted = workerActualDigit(item.number);
      if (predicted === null) {
        console.warn(game + " invalid locked prediction skipped:", pKey);
        continue;
      }
      settled = {
        ...item,
        number: predicted,
        size: sizeOf(predicted),
        colour: colOf(predicted),
        actualNumber: actual,
        actualSize: sizeOf(actual),
        actualColour: colOf(actual),
        status: actual === predicted ? "MATCH" : "MISS",
        settlementSource: item.settlementSource || "CLOUDFLARE_CRON",
        evaluatedAt: item.evaluatedAt || nowIso
      };
      lockPatch[pKey] = settled;
    } else if (status === "PENDING" && latestBig - BigInt(pKey) > 50n) {
      lockPatch[pKey] = {
        ...item,
        status: "EXPIRED",
        evaluatedAt: item.evaluatedAt || nowIso
      };
      continue;
    } else if (status === "MATCH" || status === "MISS") {
      const storedActual = workerActualDigit(item.actualNumber);
      const historyActual = histMap.get(pKey);
      if (storedActual !== null && historyActual !== undefined &&
          storedActual !== historyActual) {
        console.warn(game + " settled locked/history conflict preserved:", pKey);
        continue;
      }
      const actual = storedActual !== null ? storedActual : historyActual;
      if (actual === undefined) continue;

      const predicted = workerActualDigit(item.number);
      if (predicted === null) continue;
      const expectedStatus = actual === predicted ? "MATCH" : "MISS";
      const corrected = {
        ...item,
        number: predicted,
        size: sizeOf(predicted),
        colour: colOf(predicted),
        actualNumber: actual,
        actualSize: sizeOf(actual),
        actualColour: colOf(actual),
        status: expectedStatus,
        evaluatedAt: item.evaluatedAt || item.settlementVerifiedAt || nowIso
      };
      if (corrected.number !== item.number ||
          corrected.size !== item.size ||
          corrected.colour !== item.colour ||
          corrected.actualNumber !== item.actualNumber ||
          corrected.actualSize !== item.actualSize ||
          corrected.actualColour !== item.actualColour ||
          corrected.status !== status ||
          corrected.evaluatedAt !== item.evaluatedAt) {
        lockPatch[pKey] = corrected;
      }
      settled = corrected;
    } else {
      continue;
    }

    if (!["MATCH", "MISS"].includes(String(settled.status || "").toUpperCase())) continue;
    const actual = workerActualDigit(settled.actualNumber);
    const predicted = workerActualDigit(settled.number);
    if (actual === null || predicted === null) continue;

    const expectedStatus = actual === predicted ? "MATCH" : "MISS";
    if (String(settled.status).toUpperCase() !== expectedStatus) continue;

    const existingPerf = perfObj[pKey] && typeof perfObj[pKey] === "object"
      ? perfObj[pKey] : null;
    if (existingPerf) {
      const existingActual = workerActualDigit(existingPerf.actualNumber);
      const existingPredicted = workerActualDigit(existingPerf.number);
      if ((existingActual !== null && existingActual !== actual) ||
          (existingPredicted !== null && existingPredicted !== predicted)) {
        console.warn(game + " conflicting performance ledger row preserved:", pKey);
        continue;
      }
    }

    const perfRow = {
      ...(existingPerf || {}),
      timeframe: game,
      period: pKey,
      market: "NUMBER",
      signalAllowed: settled.signalAllowed === true,
      experimental: settled.experimental === true,
      number: predicted,
      actualNumber: actual,
      actualSize: sizeOf(actual),
      actualColour: colOf(actual),
      status: expectedStatus,
      size: sizeOf(predicted),
      colour: colOf(predicted),
      model: existingPerf && existingPerf.model
        ? existingPerf.model
        : String(settled.model || "unknown").replace(/history-v[78]-/g, ""),
      top3Numbers: existingPerf && Array.isArray(existingPerf.top3Numbers)
        ? existingPerf.top3Numbers
        : Array.isArray(settled.top3Numbers) ? settled.top3Numbers : [predicted],
      evaluatedAt: existingPerf && existingPerf.evaluatedAt
        ? existingPerf.evaluatedAt
        : settled.evaluatedAt || nowIso
    };

    const performanceNeedsRepair = !existingPerf ||
      workerActualDigit(existingPerf.actualNumber) === null ||
      workerActualDigit(existingPerf.actualNumber) !== actual ||
      workerActualDigit(existingPerf.number) === null ||
      workerActualDigit(existingPerf.number) !== predicted ||
      String(existingPerf.actualSize || "").trim().toUpperCase() !== sizeOf(actual) ||
      String(existingPerf.actualColour || "").trim().toUpperCase() !== colOf(actual) ||
      String(existingPerf.size || "").trim().toUpperCase() !==
        String(settled.size || sizeOf(predicted)).toUpperCase() ||
      String(existingPerf.colour || "").trim().toUpperCase() !==
        String(settled.colour || colOf(predicted)).toUpperCase() ||
      String(existingPerf.status || "").toUpperCase() !== expectedStatus;
    if (performanceNeedsRepair) perfPatch[pKey] = perfRow;
  }

  // Research-only Worker models have no validated signal gate. Do not create
  // user-facing PENDING predictions from them. Existing locked records remain
  // immutable and continue through the settlement/recovery logic above.
  if (Object.keys(lockPatch).length) {
    const write = await fetch(lockUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": lockEtag },
      body: JSON.stringify({ ...lockObj, ...lockPatch })
    });
    if (write.status === 412)
      throw new Error("Firebase locked ledger changed concurrently; retry next cron");
    if (!write.ok) throw new Error("Firebase lock conditional PUT HTTP " + write.status);
  }
  if (Object.keys(perfPatch).length) {
    const write = await fetch(perfUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": perfEtag },
      body: JSON.stringify({ ...perfObj, ...perfPatch })
    });
    if (write.status === 412)
      throw new Error("Firebase performance ledger changed concurrently; retry next cron");
    if (!write.ok) throw new Error("Firebase performance conditional PUT HTTP " + write.status);
  }
  return {
    ok: true,
    lockedPatched: Object.keys(lockPatch).length,
    perfPatched: Object.keys(perfPatch).length,
    nextPeriod
  };
}
async function syncPredictionLedger(game, incoming) {
  if (!["30s", "1m"].includes(game)) throw new Error("Invalid prediction timeframe");
  const base = FIREBASE + "/universal-game-analyzer/";
  const historyUrl = base + "history/wingo_" + game + ".json";
  const lockUrl = base + "predictions/locked/" + game + "/byPeriod.json";
  const perfUrl = base + "predictions/performance/" + game + "/byPeriod.json";
  const [historyResponse, lockResponse, perfResponse] = await Promise.all([
    fetch(historyUrl, { headers: { "Accept": "application/json" }, cf: { cacheTtl: 0 } }),
    fetch(lockUrl, { headers: { "X-Firebase-ETag": "true" }, cf: { cacheTtl: 0 } }),
    fetch(perfUrl, { headers: { "X-Firebase-ETag": "true" }, cf: { cacheTtl: 0 } })
  ]);
  if (!historyResponse.ok || !lockResponse.ok || !perfResponse.ok)
    throw new Error("Firebase cloud ledger read failed: " +
      [historyResponse.status, lockResponse.status, perfResponse.status].join("/"));
  const [historyObject, lockRaw, perfRaw] = await Promise.all([
    historyResponse.json(), lockResponse.json(), perfResponse.json()
  ]);
  const lockEtag = lockResponse.headers.get("ETag");
  const perfEtag = perfResponse.headers.get("ETag");
  if (!lockEtag || !perfEtag) throw new Error("Firebase ETag missing; cloud write refused");
  const lockObject = lockRaw && typeof lockRaw === "object" && !Array.isArray(lockRaw) ? lockRaw : {};
  const perfObject = perfRaw && typeof perfRaw === "object" && !Array.isArray(perfRaw) ? perfRaw : {};
  const history = new Map();
  const historyConflicts = new Set();
  for (const [key, row] of Object.entries(historyObject || {})) {
    const rawPeriod = String(row?.issueNumber ?? row?.period ?? key);
    const digit = workerActualDigit(row?.number ?? row?.result);
    if (!/^\d+$/.test(rawPeriod) || digit === null) continue;
    const period = BigInt(rawPeriod).toString();
    if (historyConflicts.has(period)) continue;
    if (history.has(period) && history.get(period) !== digit) {
      history.delete(period);
      historyConflicts.add(period);
    } else if (!history.has(period)) {
      history.set(period, digit);
    }
  }
  if (!history.size) throw new Error("Cloud history is empty; refusing prediction sync");
  const sortedPeriods = [...history.keys()].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
  const latestPeriod = sortedPeriods[sortedPeriods.length - 1];
  const nextPeriod = (BigInt(latestPeriod) + 1n).toString().padStart(latestPeriod.length, "0");
  const lockPatch = Object.create(null);
  const perfPatch = Object.create(null);
  const incomingRows = Array.isArray(incoming?.locked) ? incoming.locked.slice(0, 1000) : [];
  for (const raw of incomingRows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rawPeriod = String(raw.period ?? "");
    const number = workerActualDigit(raw.number);
    if (!/^\d+$/.test(rawPeriod) || number === null) continue;
    const period = BigInt(rawPeriod).toString();
    const status = String(raw.status || "").toUpperCase();
    const market = String(raw.market || "NUMBER").toUpperCase();
    if (market !== "NUMBER") continue;
    const existing = lockObject[period];
    if (existing && ["MATCH", "MISS", "EXPIRED"].includes(String(existing.status || "").toUpperCase())) continue;
    const actual = history.get(period);
    let accepted;
    if (actual !== undefined) {
      const expectedStatus = actual === number ? "MATCH" : "MISS";
      const suppliedActual = workerActualDigit(raw.actualNumber ?? raw.settlementRecord?.number);
      if (suppliedActual !== null && suppliedActual !== actual) continue;
      if (status !== "PENDING" && status !== expectedStatus) continue;
      accepted = {
        ...(existing || {}), ...raw, period, number, actualNumber: actual,
        size: number >= 5 ? "BIG" : "SMALL",
        actualSize: actual >= 5 ? "BIG" : "SMALL",
        actualColour: actual === 0 ? "RED/VIOLET" : actual === 5 ? "GREEN/VIOLET" : actual % 2 === 0 ? "RED" : "GREEN",
        status: expectedStatus, settlementSource: "CLOUD_HISTORY_VERIFIED",
        evaluatedAt: raw.evaluatedAt || new Date().toISOString()
      };
    } else {
      if (status !== "PENDING" ||
          (BigInt(period) <= BigInt(latestPeriod) || BigInt(period) > BigInt(latestPeriod) + 2n) ||
          raw.signalAllowed !== true ||
          !String(raw.model || "").startsWith("history-v8-") ||
          Number(raw.sampleSize) < 250 ||
          !Number.isFinite(Number(raw.validationScore)) ||
          Number(raw.validationScore) < 0 || Number(raw.validationScore) > 100) continue;
      accepted = { ...(existing || {}), ...raw, period, number, status: "PENDING",
        createdAt: raw.createdAt || new Date().toISOString() };
    }
    if (!existing ||
        (String(existing.status || "").toUpperCase() === "PENDING" &&
         ["MATCH", "MISS"].includes(String(accepted.status || "").toUpperCase())))
      lockPatch[period] = accepted;
  }
  const mergedLocks = { ...lockObject, ...lockPatch };
  for (const [period, item] of Object.entries(mergedLocks)) {
    if (!item || String(item.market || "NUMBER").toUpperCase() !== "NUMBER" ||
        !["MATCH", "MISS"].includes(String(item.status || "").toUpperCase())) continue;
    const key = BigInt(String(item.period || period)).toString();
    const actual = history.get(key);
    const predicted = workerActualDigit(item.number);
    if (actual === undefined || predicted === null || workerActualDigit(item.actualNumber) !== actual) continue;
    const expectedStatus = actual === predicted ? "MATCH" : "MISS";
    if (String(item.status).toUpperCase() !== expectedStatus) continue;
    const oldPerf = perfObject[period];
    if (oldPerf) {
      const oldActual = workerActualDigit(oldPerf.actualNumber);
      const oldPredicted = workerActualDigit(oldPerf.number);
      if ((oldActual !== null && oldActual !== actual) ||
          (oldPredicted !== null && oldPredicted !== predicted)) continue;
    }
    const nextPerformance = {
      ...(oldPerf || {}), timeframe: game, period, market: item.market || "NUMBER",
      signalAllowed: item.signalAllowed === true, number: predicted, actualNumber: actual,
      size: predicted >= 5 ? "BIG" : "SMALL",
      actualSize: actual >= 5 ? "BIG" : "SMALL",
      colour: item.colour || (predicted === 0 ? "RED/VIOLET" : predicted === 5 ? "GREEN/VIOLET" : predicted % 2 === 0 ? "RED" : "GREEN"),
      actualColour: actual === 0 ? "RED/VIOLET" : actual === 5 ? "GREEN/VIOLET" : actual % 2 === 0 ? "RED" : "GREEN",
      status: expectedStatus, model: String(item.model || "unknown"),
      top3Numbers: Array.isArray(item.top3Numbers) ? item.top3Numbers.slice(0, 3) : [predicted],
      evaluatedAt: item.evaluatedAt || new Date().toISOString()
    };
    if (!oldPerf ||
        workerActualDigit(oldPerf.number) !== predicted ||
        workerActualDigit(oldPerf.actualNumber) !== actual ||
        String(oldPerf.status || "").toUpperCase() !== expectedStatus ||
        String(oldPerf.market || "NUMBER").toUpperCase() !== String(nextPerformance.market).toUpperCase() ||
        String(oldPerf.model || "") !== String(nextPerformance.model || "")) {
      perfPatch[period] = nextPerformance;
    }
  }
  if (Object.keys(lockPatch).length) {
    const saved = await fetch(lockUrl, {
      method: "PUT", headers: { "Content-Type": "application/json", "If-Match": lockEtag },
      body: JSON.stringify({ ...lockObject, ...lockPatch }), cf: { cacheTtl: 0 }
    });
    if (saved.status === 412) throw new Error("Cloud locked ledger changed concurrently; retry");
    if (!saved.ok) throw new Error("Cloud locked ledger write HTTP " + saved.status);
  }
  if (Object.keys(perfPatch).length) {
    const saved = await fetch(perfUrl, {
      method: "PUT", headers: { "Content-Type": "application/json", "If-Match": perfEtag },
      body: JSON.stringify({ ...perfObject, ...perfPatch }), cf: { cacheTtl: 0 }
    });
    if (saved.status === 412) throw new Error("Cloud performance ledger changed concurrently; retry");
    if (!saved.ok) throw new Error("Cloud performance ledger write HTTP " + saved.status);
  }
  if (Object.keys(lockPatch).length || Object.keys(perfPatch).length) {
    const [verifyLockResponse, verifyPerfResponse] = await Promise.all([
      fetch(lockUrl, { cache: "no-store", cf: { cacheTtl: 0 } }),
      fetch(perfUrl, { cache: "no-store", cf: { cacheTtl: 0 } })
    ]);
    if (!verifyLockResponse.ok || !verifyPerfResponse.ok)
      throw new Error("Cloud write verification read failed");
    const [verifyLocks, verifyPerf] = await Promise.all([
      verifyLockResponse.json(), verifyPerfResponse.json()
    ]);
    for (const key of Object.keys(lockPatch)) {
      if (!verifyLocks || !verifyLocks[key] ||
          String(verifyLocks[key].status) !== String(lockPatch[key].status))
        throw new Error("Cloud locked ledger verification failed for " + key);
    }
    for (const key of Object.keys(perfPatch)) {
      if (!verifyPerf || !verifyPerf[key] ||
          String(verifyPerf[key].status) !== String(perfPatch[key].status))
        throw new Error("Cloud performance verification failed for " + key);
    }
  }
  return { ok: true, game, latestPeriod, nextPeriod,
    lockedAccepted: Object.keys(lockPatch).length,
    performanceVerified: Object.keys(perfPatch).length,
    cloudLockedTotal: Object.keys(mergedLocks).length };
}

async function collectBoth(env = {}) {
  const startedAt = new Date().toISOString();
  const games = {};

  // Run one upstream collection at a time to avoid parallel request bursts.
  for (const game of ["30s", "1m"]) {
    try {
      const result = await collectGame(game, null, env);
      let autoPred = null;
      if (result.live === true) {
        try { autoPred = await autoPredictAndSettle(game); }
        catch (e) { autoPred = { ok: false, error: String(e) }; }
      } else {
        autoPred = { ok: false, skipped: true, reason: "Upstream payload valid but stale; live settlement/prediction disabled." };
      }
      games[game] = {
        ...result,
        historyOk: true,
        settlementOk: Boolean(autoPred && autoPred.ok === true),
        ok: Boolean(autoPred && autoPred.ok === true),
        autoPred
      };
      console.log("Wingo auto collection:", games[game]);
    } catch (error) {
      let lastKnown = null;
      try {
        const fallback = await readLastKnownHistory(game, error);
        lastKnown = {
          stale: true,
          source: fallback.meta.source,
          latestPeriod: fallback.meta.latestPeriod,
          ageMinutes: fallback.meta.ageMinutes,
          records: fallback.meta.returnedRecords
        };
      } catch (_) {}
      games[game] = {
        ok: false,
        stale: true,
        lastKnown,
        error: String(error.message || error || "Unknown error")
      };
      console.error("Wingo collection failed:", game, games[game].error);
    }
  }

  const summary = {
    collectionMode: "scheduled-upstream",
    scheduledUpstreamPolling: "enabled",
    note: "Scheduled upstream polling active; latest collection result shown below.",
    lastRunAt: startedAt,
    completedAt: new Date().toISOString(),
    success: Object.values(games).every(x => x.ok),
    games
  };

  try {
    await writeCronStatus(summary);
    console.log("Wingo cron status saved:", summary);
  } catch (error) {
    console.error(
      "Wingo cron status save failed:",
      String(error.message || error)
    );
  }

  return summary;
}

export default {
  async fetch(request, env, ctx) {
    const headers = responseHeaders();

    if (request.method === "OPTIONS")
      return new Response(null, { headers });

    const requestUrl = new URL(request.url);
    if (request.method === "POST" && requestUrl.pathname.endsWith("/predictions/sync")) {
      if ((request.headers.get("Origin") || "") !== ALLOWED)
        return Response.json({ error: "Origin not allowed" }, { status: 403, headers });
      const game = requestUrl.searchParams.get("game") || "";
      try {
        const size = Number(request.headers.get("Content-Length") || 0);
        if (size > 524288) throw new Error("Payload too large");
        const body = await request.json();
        const result = await syncPredictionLedger(game, body);
        return Response.json(result, { headers });
      } catch (error) {
        return Response.json({ ok: false, game,
          error: String(error.message || error).slice(0, 240) }, { status: 502, headers });
      }
    }

    if (request.method !== "GET")
      return Response.json(
        { error: "Method not allowed" },
        { status: 405, headers }
      );

    if (requestUrl.searchParams.get("status") === "1") {
      try {
        const statusResponse = await fetch(
          FIREBASE + "/universal-game-analyzer/worker_status.json",
          {
            headers: { "Accept": "application/json" },
            cf: { cacheTtl: 0, cacheEverything: false }
          }
        );

        if (!statusResponse.ok) {
          throw new Error("Firebase status HTTP " + statusResponse.status);
        }

        const status = await statusResponse.json();
        const lastKnown = {};
        for (const game of ["30s", "1m"]) {
          try {
            const fallback = await readLastKnownHistory(
              game, status && status.games && status.games[game] && status.games[game].error
                ? status.games[game].error : "status snapshot"
            );
            lastKnown[game] = fallback.meta;
            delete lastKnown[game].upstreamError;
          } catch (error) {
            lastKnown[game] = {
              stale: true,
              source: "none",
              error: String(error.message || error).slice(0, 180)
            };
          }
        }

        return Response.json({
          statusAvailable: status !== null,
          collection: status,
          lastKnown
        }, { headers });
      } catch (error) {
        const failure = String(error && error.message || error).slice(0, 240);
        const lastKnown = Object.fromEntries(["30s", "1m"].map(game => [
          game,
          buildUnavailableHistoryPayload(game, failure, "Firebase status unavailable").meta
        ]));
        return Response.json({
          statusAvailable: false, collection: null, lastKnown,
          error: failure, stale: true, live: false
        }, { status: 200, headers });
      }
    }

    const game = requestUrl.searchParams.get("game") || "1m";

    if (!ENDPOINTS[game])
      return Response.json(
        { error: "Unsupported game" },
        { status: 400, headers }
      );

    // Normalize the cache key so frontend timestamp parameters
    // cannot bypass the short edge cache.
    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheUrl = new URL(request.url);
    cacheUrl.pathname = "/__wingo_edge_cache";
    cacheUrl.search = "?game=" + encodeURIComponent(game);
    const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });

    if (cache) {
      try {
        const cached = await cache.match(cacheKey);
        if (cached) {
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers: {
              ...Object.fromEntries(cached.headers),
              ...headers,
              "X-Edge-Cache": "HIT"
            }
          });
        }
      } catch (cacheError) {
        console.warn("Wingo edge cache read failed:", cacheError);
      }
    }

    try {
      // Use the same primary + fallback retry policy as scheduled collection.
      // A primary-host outage must not disable the live dashboard route.
      const upstream = await fetchUpstreamWithRetry(game, env);
      const data = upstream.data;
      const validation = upstream.validation;
      const rows = validation.records;

      // Reuse this successful live response for the existing
      // ETag-protected, append-only Firebase collector.
      const bgTask = (async () => {
        try {
          const collectionResult = await collectGame(game, data);
          console.log(game + " live Firebase history collection:", JSON.stringify(collectionResult));
          if (!validation.stale && typeof autoPredictAndSettle === "function") {
            try { await autoPredictAndSettle(game); } catch (_) {}
          }
        } catch (collectionError) {
          console.error(
            game + " live Firebase collection failed:",
            String(collectionError.message || collectionError)
          );
        }
      })();
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(bgTask);

      const payload = {
        ...data,
        meta: {
          game,
          crowdDataAvailable: false,
          crowdSource: "none",
          firebaseCollection: {
            status: "queued",
            note: "Append-only Firebase save runs in the background; check Worker logs for its result."
          },
          returnedRecords: rows.length,
          latestPeriod: validation.latestPeriod,
          ageMinutes: validation.ageMinutes,
          stale: validation.stale,
          live: !validation.stale,
          signalAllowed: !validation.stale,
          source: "upstream",
          upstreamStatus: validation.stale ? "valid-but-stale" : "fresh",
          upstreamPage: Number(data?.data?.pageNo) || 1,
          upstreamTotalPages: Number(data?.data?.totalPage) || null,
          upstreamTotalCount: Number(data?.data?.totalCount) || null,
          historyComplete: false,
          historyScope: "latest-page-only",
          paginationSupported: false,
          serverCollection: "configured",
          note: "Only the latest upstream page is available; complete history is not confirmed."
        }
      };

      // Cache only successful normalized-game responses for five seconds.
      // Browser responses remain no-store; only the Cloudflare edge cache
      // uses this short TTL.
      if (cache && !validation.stale) {
        try {
          const cacheable = Response.json(payload, {
            headers: {
              ...headers,
              "Cache-Control": "public, max-age=0, s-maxage=5"
            }
          });
          await cache.put(cacheKey, cacheable);
        } catch (cacheError) {
          console.warn("Wingo edge cache write failed:", cacheError);
        }
      }

      return Response.json(payload, {
        headers: {
          ...headers, "X-Edge-Cache": "MISS",
          "X-Wingo-Feed": validation.stale ? "VALID-STALE-UPSTREAM" : "LIVE-UPSTREAM"
        }
      });

    } catch (error) {
      console.warn("Wingo live route falling back to last-known history:", game,
        String(error && error.message || error));
      try {
        const fallback = await readLastKnownHistory(game, error);
        return Response.json(fallback, {
          status: 200,
          headers: { ...headers, "X-Wingo-Feed": "STALE-FALLBACK" }
        });
      } catch (fallbackError) {
        const unavailable = buildUnavailableHistoryPayload(game, error, fallbackError);
        return Response.json(unavailable, {
          status: 200,
          headers: { ...headers, "X-Wingo-Feed": "UNAVAILABLE-FALLBACK" }
        });
      }
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(collectBoth(env));
  }
};
