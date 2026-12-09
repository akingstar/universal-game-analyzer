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


// Force fresh upstream/Firebase reads without Cloudflare-specific cache extensions.
function noStoreRequestOptions(options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("Cache-Control", "no-cache, no-store");
  headers.set("Pragma", "no-cache");
  const requestOptions = { ...options, headers, cache: "no-store" };
  delete requestOptions.cf;
  return requestOptions;
}

let firebaseEnvironment = null;

async function fetchNoStore(url, options = {}) {
  let requestOptions = options;
  if (String(url).startsWith(FIREBASE) && firebaseEnvironment) {
    const auth = await firebaseAuthHeaders(firebaseEnvironment);
    const headers = new Headers(options.headers || {});
    headers.set("Authorization", auth.Authorization);
    requestOptions = { ...options, headers };
  }
  return fetch(url, noStoreRequestOptions(requestOptions));
}

function responseHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOWED,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Cache-Control, Pragma, X-Firebase-ETag, If-Match, Authorization",
    "Cache-Control": "no-store"
  };
}



let firebaseTokenCache = "";
let firebaseTokenExpiresAt = 0;
let firebaseTokenPromise = null;

function base64UrlBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlText(value) {
  return base64UrlBytes(new TextEncoder().encode(value));
}

async function firebaseAuthHeaders(env) {
  if (firebaseTokenCache && Date.now() < firebaseTokenExpiresAt - 60000)
    return { "Authorization": "Bearer " + firebaseTokenCache };
  if (firebaseTokenPromise) {
    const token = await firebaseTokenPromise;
    return { "Authorization": "Bearer " + token };
  }
  firebaseTokenPromise = (async () => {
    const raw = env && env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) throw new Error("Firebase cloud writes are disabled: add FIREBASE_SERVICE_ACCOUNT_JSON as a Cloudflare Worker secret");
    let account;
    try { account = typeof raw === "string" ? JSON.parse(raw) : raw; }
    catch (_) { throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON"); }
    if (!account || !account.client_email || !account.private_key)
      throw new Error("Firebase service account must include client_email and private_key");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = base64UrlText(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." +
      base64UrlText(JSON.stringify({
        iss: account.client_email,
        scope: "https://www.googleapis.com/auth/firebase.database",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600
      }));
    const pem = String(account.private_key).replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
    const binary = atob(pem);
    const keyBytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", keyBytes,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key,
      new TextEncoder().encode(unsigned));
    const assertion = unsigned + "." + base64UrlBytes(new Uint8Array(signature));
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") +
        "&assertion=" + encodeURIComponent(assertion)
    });
    const payload = await response.json();
    if (!response.ok || !payload.access_token)
      throw new Error("Firebase OAuth token exchange failed: " +
        String(payload.error_description || payload.error || response.status).slice(0, 160));
    firebaseTokenCache = String(payload.access_token);
    firebaseTokenExpiresAt = Date.now() + Math.max(60, Number(payload.expires_in) || 3600) * 1000;
    return firebaseTokenCache;
  })();
  try {
    const token = await firebaseTokenPromise;
    return { "Authorization": "Bearer " + token };
  } finally {
    firebaseTokenPromise = null;
  }
}

const FIREBASE_RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

async function fetchFirebaseReadWithRetry(url, options = {}, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchNoStore(url, options);
      if (!FIREBASE_RETRYABLE.has(response.status) || attempt === maxAttempts)
        return response;
      lastError = new Error("Firebase read HTTP " + response.status);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) break;
    }
    await new Promise(resolve => setTimeout(resolve, 250 * attempt));
  }
  throw lastError || new Error("Firebase read failed after retries");
}

async function readPredictionSnapshot(game, env) {
  if (!["30s", "1m"].includes(game)) throw new Error("Invalid prediction timeframe");
  const auth = await firebaseAuthHeaders(env);
  const base = FIREBASE + "/universal-game-analyzer/predictions/";
  const readRows = async (path, limit) => {
    const url = base + path + ".json?orderBy=%22%24key%22&limitToLast=" + limit;
    const response = await fetchFirebaseReadWithRetry(url, {
      headers: { ...auth, "Accept": "application/json" }
    });
    if (!response.ok) throw new Error("Firebase snapshot " + path + " HTTP " + response.status);
    const value = await response.json();
    if (Array.isArray(value)) return value;
    return value && typeof value === "object" ? Object.values(value) : [];
  };
  const [legacyLocked, indexedLocked, bigSmallLocked, legacyPerformance, indexedPerformance] =
    await Promise.all([
      readRows("locked/" + game, 500),
      readRows("locked/" + game + "/byPeriod", 500),
      readRows("locked_bs/" + game + "/byPeriod", 1000),
      readRows("performance/" + game, 2000),
      readRows("performance/" + game + "/byPeriod", 2000)
    ]);
  return { ok: true, game, legacyLocked, indexedLocked, bigSmallLocked,
    legacyPerformance, indexedPerformance, fetchedAt: new Date().toISOString() };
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

function normalizeWingoTimestamp(rawTime) {
  if (typeof rawTime === "number" && Number.isFinite(rawTime)) {
    if (!Number.isSafeInteger(Math.round(rawTime))) return null;
    const value = rawTime < 1e12 ? Math.round(rawTime * 1000) : Math.round(rawTime);
    const date = new Date(value);
    return Number.isFinite(date.getTime()) &&
      date.getUTCFullYear() >= 2020 && date.getUTCFullYear() <= 2100
      ? value : null;
  }
  if (typeof rawTime !== "string" || !rawTime.trim()) return null;
  const valueText = rawTime.trim();
  if (/^\d+$/.test(valueText)) {
    if (!/^\d{10}(?:\d{3})?$/.test(valueText)) return null;
    const numeric = Number(valueText);
    const value = numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
    const date = new Date(value);
    return Number.isFinite(date.getTime()) &&
      date.getUTCFullYear() >= 2020 && date.getUTCFullYear() <= 2100
      ? value : null;
  }
  // Accept explicit calendar dates / ISO timestamps, not arbitrary strings
  // such as "30", "2026", or timer/countdown text.
  if (!/^\d{4}[-/]\d{2}[-/]\d{2}(?:[T\s].*)?$/.test(valueText)) return null;
  const parsed = Date.parse(valueText);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  return date.getUTCFullYear() >= 2020 && date.getUTCFullYear() <= 2100
    ? parsed : null;
}

function normalize(row) {
  if (!row || typeof row !== "object") return null;
  const period = String(row.issueNumber ?? row.issue ?? row.period ?? row.issue_no ?? row.periodNumber ?? "");
  const raw = row.number ?? row.openNumber ?? row.result ?? row.lotteryNumber ?? row.open_num;
  const numberText = String(raw ?? "").split(",")[0].trim();
  if (!/^\d+$/.test(period) || !/^[0-9]$/.test(numberText)) return null;
  const number = Number(numberText);
  const normalizedPeriod = BigInt(period).toString();
  const rawTime = row.timestamp ?? row.drawTime ?? row.openTime ?? row.createTime ??
    row.time ?? row.date ?? row.open_time ?? row.create_time;
  const timestamp = normalizeWingoTimestamp(rawTime);
  return { issueNumber: normalizedPeriod, number: String(number),
    ...(timestamp !== null ? { timestamp } : {}) };
}

// Freshness uses observed round advancement, never issue-ID wall-clock parsing.
function getWingoPeriodAgeMs() {
  // WinGo issue IDs are opaque identifiers (date + game/round sequence),
  // not timestamps. Never parse their digits as wall-clock time.
  return null;
}

async function confirmWingoFreshness(game, validation) {
  const url = FIREBASE + "/universal-game-analyzer/feed_monitor/" + game + ".json";
  const now = Date.now();
  const intervalMs = game === "30s" ? 30000 : 60000;
  const maxAgeMs = intervalMs * 3;
  const current = String(validation.latestPeriod || "");
  if (!/^\d{14,}$/.test(current)) {
    validation.stale = true;
    validation.live = false;
    validation.signalAllowed = false;
    validation.freshnessStatus = "invalid-period";
    return validation;
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    const read = await fetchNoStore(url, {
      headers: { "Accept": "application/json", "X-Firebase-ETag": "true" }
    });
    if (!read.ok) throw new Error(game + " feed monitor read HTTP " + read.status);
    const etag = read.headers.get("ETag");
    if (!etag) throw new Error(game + " feed monitor ETag unavailable");
    const stored = await read.json();
    const state = stored && typeof stored === "object" && !Array.isArray(stored)
      ? stored : null;
    const previous = String(state?.latestPeriod || "");
    let next = state;
    let advanced = false;

    if (!state || !/^\d{14,}$/.test(previous)) {
      next = {
        latestPeriod: current,
        previousPeriod: null,
        firstSeenAt: now,
        lastAdvancedAt: now,
        confirmations: 1,
        confirmed: false,
        checkedAt: now
      };
    } else if (BigInt(current) > BigInt(previous)) {
      const lastAdvancedAt = Number(state.lastAdvancedAt) || now;
      const recentAdvance = now - lastAdvancedAt <= maxAgeMs;
      const confirmations = recentAdvance ? Math.min(2, Number(state.confirmations || 1) + 1) : 1;
      next = {
        latestPeriod: current,
        previousPeriod: previous,
        firstSeenAt: Number(state.firstSeenAt) || now,
        lastAdvancedAt: now,
        confirmations,
        confirmed: confirmations >= 2,
        checkedAt: now
      };
      advanced = true;
    } else {
      next = { ...state, checkedAt: now };
    }

    if (next !== state && (
      !state ||
      next.latestPeriod !== state.latestPeriod ||
      next.confirmations !== state.confirmations ||
      next.confirmed !== state.confirmed
    )) {
      const write = await fetchNoStore(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": etag },
        body: JSON.stringify(next)
      });
      if (write.status === 412) continue;
      if (!write.ok) throw new Error(game + " feed monitor write HTTP " + write.status);
    }

    const periodRegressed = BigInt(current) < BigInt(previous || current);
    const ageMs = Math.max(0, now - (Number(next.lastAdvancedAt) || now));
    const confirmed = next.confirmed === true && !periodRegressed;
    validation.ageMs = ageMs;
    validation.ageMinutes = Number((ageMs / 60000).toFixed(2));
    validation.maxAgeMs = maxAgeMs;
    validation.stale = !confirmed || ageMs > maxAgeMs;
    validation.live = !validation.stale;
    validation.signalAllowed = !validation.stale;
    validation.periodAdvanced = advanced;
    validation.freshnessStatus = validation.stale
      ? (periodRegressed ? "period-regressed" : confirmed ? "round-not-advancing" : "confirming-round-advancement")
      : "rounds-advancing";
    validation.freshnessSource = "firebase-period-advance-monitor";
    return validation;
  }

  throw new Error(game + " feed monitor changed concurrently; retry");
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
function buildCacheBustedUrl(targetUrl, timestamp = Date.now(), randomValue = Math.random()) {
  const url = new URL(targetUrl);
  url.searchParams.set("ts", String(timestamp));
  url.searchParams.set("r", String(randomValue).replace(/^0\./, "") || "0");
  return url.toString();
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
  let bestStale = null;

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
        const response = await fetchNoStore(targetUrl, {
          headers, redirect: "follow", cache: "no-store"
        });

        if (response.ok) {
          try {
            const data = await response.clone().json();
            const validation = validateWingoPayload(game, data);
            await confirmWingoFreshness(game, validation);
            console.log("Wingo upstream checked:", game, targetUrl,
              "stale=" + validation.stale, "latest=" + validation.latestPeriod);
            if (validation.stale) {
              if (!bestStale || validation.ageMs < bestStale.validation.ageMs) {
                bestStale = { response, data, validation };
              }
              console.warn("Wingo stale source skipped while checking fallbacks:", game, targetUrl);
              break;
            }
            return { response, data, validation };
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

  if (bestStale) {
    console.warn("Wingo all sources stale; returning the least-stale valid source:",
      game, "latest=" + bestStale.validation.latestPeriod,
      "ageMinutes=" + bestStale.validation.ageMinutes);
    return bestStale;
  }

  throw lastError || new Error(game + " upstream unavailable");
}

function isUpstreamSnapshotMergeable(latestPeriod, stored) {
  if (!/^\d+$/.test(String(latestPeriod || ""))) return false;
  let newestStored = null;
  for (const key of Object.keys(stored || {})) {
    if (!/^\d+$/.test(key)) continue;
    try { const n=BigInt(key).toString(); if(newestStored===null||BigInt(n)>BigInt(newestStored))newestStored=n; } catch (_) {}
  }
  return newestStored===null||BigInt(latestPeriod)>=BigInt(newestStored);
}

function buildCachedHistoryPayload(game, stored, monitor, upstreamError, now=Date.now()) {
  if(!stored||typeof stored!=="object"||Array.isArray(stored))return null;
  const byPeriod=new Map(),conflicts=new Set();
  for(const [key,value] of Object.entries(stored)){
    if(!value||typeof value!=="object")continue;
    const record=normalize({...value,issueNumber:value.issueNumber??value.issue??key});
    if(!record)continue;
    const period=record.issueNumber;
    if(conflicts.has(period))continue;
    if(byPeriod.has(period)&&byPeriod.get(period).number!==record.number){byPeriod.delete(period);conflicts.add(period);continue;}
    byPeriod.set(period,record);
  }
  const records=[...byPeriod.values()].sort((a,b)=>{const x=BigInt(a.issueNumber),y=BigInt(b.issueNumber);return x>y?-1:x<y?1:0;});
  if(!records.length)return null;
  const intervalMs=game==="30s"?30000:60000,maxAgeMs=intervalMs*3;
  const lastAdvancedAt=Number(monitor&&monitor.lastAdvancedAt);
  const ageMs=Number.isFinite(lastAdvancedAt)&&lastAdvancedAt>0?Math.max(0,now-lastAdvancedAt):null;
  const stale=!(monitor&&monitor.confirmed===true)||ageMs===null||ageMs>maxAgeMs;
  const page=records.slice(0,500);
  return {data:{list:page},history:page,list:page,meta:{
    game,source:"firebase-cache",latestPeriod:records[0].issueNumber,returnedRecords:page.length,
    ageMs,ageMinutes:ageMs===null?null:Number((ageMs/60000).toFixed(2)),maxAgeMs,stale,live:false,signalAllowed:false,
    freshnessStatus:stale?"cached-stale":"cached-confirmed",freshnessSource:"firebase-period-advance-monitor",
    periodAdvanced:false,upstreamStatus:"unavailable-cached",upstreamError:String(upstreamError||"Upstream unavailable").slice(0,240),
    historyComplete:false,historyScope:"latest-500-cached-records",
    note:"Firebase history fallback; research estimates only. Cached data never authorizes a live signal."
  }};
}

async function readCachedHistoryPayload(game,upstreamError) {
  const historyUrl=FIREBASE+"/universal-game-analyzer/history/wingo_"+game+".json";
  const monitorUrl=FIREBASE+"/universal-game-analyzer/feed_monitor/"+game+".json";
  const response=await fetchNoStore(historyUrl,{headers:{"Accept":"application/json"}});
  if(!response.ok)return null;
  const stored=await response.json();
  let monitor=null;
  try{const r=await fetchNoStore(monitorUrl,{headers:{"Accept":"application/json"}});if(r.ok)monitor=await r.json();}catch(_){}
  return buildCachedHistoryPayload(game,stored,monitor,upstreamError);
}

async function collectGame(game, suppliedData = null, env = {}, validationOverride = null) {
  let data = suppliedData;
  let upstreamValidation = validationOverride;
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
    const existingResponse = await fetchNoStore(historyUrl, {
      headers: {
        "Accept": "application/json",
        "X-Firebase-ETag": "true"
      }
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
    if(upstreamValidation&&!isUpstreamSnapshotMergeable(upstreamValidation.latestPeriod,existing)){
      return {game,saved:0,alreadyPresent:0,conflictsSkipped:0,attempts:attempt,skippedOlderSnapshot:true,
        latestPeriod:upstreamValidation.latestPeriod,stale:upstreamValidation.stale,live:!upstreamValidation.stale,
        signalAllowed:!upstreamValidation.stale,ageMinutes:upstreamValidation.ageMinutes,source:"upstream"};
    }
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

    const save = await fetchNoStore(historyUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": etag
      },
      body: JSON.stringify(merged)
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

  const response = await fetchNoStore(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(summary)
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

function buildWorkerHistoryMap(historyObject) {
  const history = new Map();
  const conflicts = new Set();
  for (const [key, row] of Object.entries(historyObject || {})) {
    const rawPeriod = String(row?.issueNumber ?? row?.period ?? key);
    const digit = workerActualDigit(row?.number ?? row?.result);
    if (!/^\d+$/.test(rawPeriod) || digit === null) continue;
    const period = BigInt(rawPeriod).toString();
    if (conflicts.has(period)) continue;
    if (history.has(period) && history.get(period) !== digit) {
      history.delete(period);
      conflicts.add(period);
    } else if (!history.has(period)) {
      history.set(period, digit);
    }
  }
  return { history, conflicts };
}

async function autoPredictAndSettleOnce(game) {
  const lockUrl = FIREBASE + "/universal-game-analyzer/predictions/locked/" + game + "/byPeriod.json";
  const bsLockUrl = FIREBASE + "/universal-game-analyzer/predictions/locked_bs/" + game + "/byPeriod.json";
  const perfUrl = FIREBASE + "/universal-game-analyzer/predictions/performance/" + game + "/byPeriod.json";
  const [histRes, lockRes, bsLockRes, perfRes] = await Promise.all([
    fetchNoStore(FIREBASE + "/universal-game-analyzer/history/wingo_" + game + ".json"),
    fetchNoStore(lockUrl, { headers: { "X-Firebase-ETag": "true" } }),
    fetchNoStore(bsLockUrl, { headers: { "X-Firebase-ETag": "true" } }),
    fetchNoStore(perfUrl, { headers: { "X-Firebase-ETag": "true" } })
  ]);
  if (!histRes.ok) throw new Error("Firebase history GET HTTP " + histRes.status);
  if (!lockRes.ok) throw new Error("Firebase locked GET HTTP " + lockRes.status);
  if (!bsLockRes.ok) throw new Error("Firebase BIG_SMALL locked GET HTTP " + bsLockRes.status);
  if (!perfRes.ok) throw new Error("Firebase performance GET HTTP " + perfRes.status);

  const histObj = (await histRes.json()) || {};
  const lockObj = (await lockRes.json()) || {};
  const bsLockObj = (await bsLockRes.json()) || {};
  const perfObj = (await perfRes.json()) || {};
  if (typeof histObj !== "object" || Array.isArray(histObj) ||
      typeof lockObj !== "object" || Array.isArray(lockObj) ||
      typeof bsLockObj !== "object" || Array.isArray(bsLockObj) ||
      typeof perfObj !== "object" || Array.isArray(perfObj)) {
    throw new Error("Firebase ledger has invalid structure; writes aborted");
  }

  const lockEtag = lockRes.headers.get("ETag");
  const bsLockEtag = bsLockRes.headers.get("ETag");
  const perfEtag = perfRes.headers.get("ETag");
  if (!lockEtag || !bsLockEtag || !perfEtag)
    throw new Error("Firebase ETag missing; refusing non-conditional settlement writes");

  const { history: histMap } = buildWorkerHistoryMap(histObj);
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
  const bsLockPatch = {};
  const perfPatch = {};
  const nowIso = new Date().toISOString();
  const colOf = n => n === 0 ? "RED/VIOLET" : n === 5 ? "GREEN/VIOLET" : (n % 2 === 0 ? "RED" : "GREEN");
  const sizeOf = n => n >= 5 ? "BIG" : "SMALL";

  // Independently settle BIG/SMALL predictions against the same exact-period history.
  for (const [k, item] of Object.entries(bsLockObj)) {
    if (!item || typeof item !== "object") continue;
    const pRaw = String(item.period || k);
    if (!/^\d+$/.test(pRaw)) continue;
    const pKey = BigInt(pRaw).toString();
    const status = String(item.status || "").toUpperCase();
    if (!["PENDING", "MATCH", "MISS", "EXPIRED"].includes(status)) continue;
    if (status === "PENDING" && histMap.has(pKey)) {
      const actual = histMap.get(pKey);
      const predictedSize = String(item.size || "").trim().toUpperCase();
      if (!["BIG", "SMALL"].includes(predictedSize)) continue;
      const actualSize = sizeOf(actual);
      bsLockPatch[pKey] = {
        ...item, period: pKey, market: "BIG_SMALL",
        actualNumber: actual, actualSize,
        actualColour: colOf(actual),
        status: predictedSize === actualSize ? "MATCH" : "MISS",
        settlementSource: item.settlementSource || "CLOUDFLARE_CRON",
        evaluatedAt: item.evaluatedAt || nowIso
      };
    } else if (status === "PENDING" && latestBig - BigInt(pKey) > 50n) {
      bsLockPatch[pKey] = { ...item, status: "EXPIRED", evaluatedAt: item.evaluatedAt || nowIso };
    } else if (status === "MATCH" || status === "MISS") {
      const actual = histMap.get(pKey);
      const predictedSize = String(item.size || "").trim().toUpperCase();
      const actualSize = sizeOf(actual === undefined ? -1 : actual);
      if (actual !== undefined && ["BIG", "SMALL"].includes(predictedSize) &&
          String(item.status).toUpperCase() !== (predictedSize === actualSize ? "MATCH" : "MISS")) {
        console.warn(game + " BIG_SMALL settlement conflict preserved:", pKey);
      }
    }
  }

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
  if (Object.keys(bsLockPatch).length) {
    const write = await fetchNoStore(bsLockUrl, {
      method: "PUT", headers: { "Content-Type": "application/json", "If-Match": bsLockEtag },
      body: JSON.stringify({ ...bsLockObj, ...bsLockPatch })
    });
    if (write.status === 412) throw new Error("Firebase BIG_SMALL ledger changed concurrently; retry next cron");
    if (!write.ok) throw new Error("Firebase BIG_SMALL conditional PUT HTTP " + write.status);
  }
  if (Object.keys(lockPatch).length) {
    const write = await fetchNoStore(lockUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": lockEtag },
      body: JSON.stringify({ ...lockObj, ...lockPatch })
    });
    if (write.status === 412)
      throw new Error("Firebase locked ledger changed concurrently; retry next cron");
    if (!write.ok) throw new Error("Firebase lock conditional PUT HTTP " + write.status);
  }
  if (Object.keys(perfPatch).length) {
    const write = await fetchNoStore(perfUrl, {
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
    bsPatched: Object.keys(bsLockPatch).length,
    nextPeriod
  };
}

// Scheduled settlement and browser sync share the same Firebase ledgers.
// Retry the full read/ETag/write transaction after concurrent writes or
// transient Firebase failures so one path cannot permanently lose a settle.
async function autoPredictAndSettle(game) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await autoPredictAndSettleOnce(game);
    } catch (error) {
      lastError = error;
      const message = String(error && error.message || error || "");
      const retryable = /changed concurrently|retry next cron|HTTP 412|(?:conditional PUT|write HTTP) (408|425|429|500|502|503|504)/i.test(message) ||
        (error && error.name === "TypeError");
      if (!retryable || attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 200 * attempt));
    }
  }
  throw lastError || new Error("Cloud settlement transaction failed");
}


function normalizeStrategyHistoryRow(game, raw) {
  if (!["30s", "1m"].includes(game) || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const timeframe = String(raw.timeframe || "");
  if (timeframe !== game || Number(raw.schemaVersion || 1) !== 1) return null;
  const rawPeriod = String(raw.period ?? "");
  if (!/^\d+$/.test(rawPeriod)) return null;
  let period;
  try { period = BigInt(rawPeriod).toString(); } catch (_) { return null; }
  const market = String(raw.market || "").trim().toUpperCase();
  if (!["NUMBER", "BIG_SMALL", "COLOUR"].includes(market)) return null;
  const strategyId = String(raw.strategyId || "").trim().slice(0, 180);
  if (!strategyId) return null;
  const id = timeframe + "|" + period + "|" + encodeURIComponent(strategyId);
  const legacyId = "legacy|" + id;
  const recordId = String(raw.id || "");
  if (recordId !== id && recordId !== legacyId) return null;
  const predicted = String(raw.predicted ?? "").trim().toUpperCase();
  const validPrediction = market === "NUMBER" ? /^[0-9]$/.test(predicted) :
    market === "BIG_SMALL" ? /^(BIG|SMALL)$/.test(predicted) :
      /^(RED|GREEN|VIOLET|RED\/VIOLET|GREEN\/VIOLET)$/.test(predicted);
  if (!validPrediction) return null;
  const status = String(raw.status || "").trim().toUpperCase();
  if (!["PENDING", "HIT", "MISS", "EXPIRED"].includes(status)) return null;
  const actualRaw = raw.actualNumber;
  const actualNumber = actualRaw === null || actualRaw === undefined || actualRaw === ""
    ? null : workerActualDigit(actualRaw);
  if (actualRaw !== null && actualRaw !== undefined && actualRaw !== "" && actualNumber === null) return null;
  if (status === "HIT" || status === "MISS") {
    if (actualNumber === null) return null;
    const hit = market === "NUMBER" ? Number(predicted) === actualNumber :
      market === "BIG_SMALL" ? predicted === (actualNumber >= 5 ? "BIG" : "SMALL") :
        predicted.split("/").some(label => label === "VIOLET"
          ? actualNumber === 0 || actualNumber === 5
          : label === "RED" ? actualNumber % 2 === 0 : actualNumber % 2 === 1);
    if ((status === "HIT") !== hit) return null;
  }
  const createdAt = Date.parse(raw.createdAt || "");
  const settledAt = Date.parse(raw.settledAt || "");
  return {
    id: recordId, timeframe, period, market, strategyId,
    strategyName: String(raw.strategyName || "Unnamed strategy").slice(0, 120),
    predicted, actual: raw.actual == null ? null : String(raw.actual).slice(0, 40),
    actualNumber, status,
    confidence: Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : null,
    confidenceType: String(raw.confidenceType || "").slice(0, 80),
    sampleSize: Math.max(0, Math.min(1000000, Math.floor(Number(raw.sampleSize) || 0))),
    historicalWins: Math.max(0, Math.min(1000000, Math.floor(Number(raw.historicalWins) || 0))),
    historicalLosses: Math.max(0, Math.min(1000000, Math.floor(Number(raw.historicalLosses) || 0))),
    createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : "",
    ...(Number.isFinite(settledAt) ? { settledAt: new Date(settledAt).toISOString() } : {}),
    sourceType: String(raw.sourceType || "UNKNOWN").slice(0, 80),
    schemaVersion: 1,
    ...(raw.settlementSource ? { settlementSource: String(raw.settlementSource).slice(0, 80) } : {}),
    ...(raw.sourcePeriod ? { sourcePeriod: String(raw.sourcePeriod).slice(0, 80) } : {})
  };
}

function mergeStrategyHistorySnapshot(game, existing, incoming) {
  const rows = existing && typeof existing === "object" && !Array.isArray(existing)
    ? { ...existing } : {};
  let added = 0, updated = 0, conflicts = 0;
  for (const raw of Array.isArray(incoming) ? incoming.slice(0, 200) : []) {
    const row = normalizeStrategyHistoryRow(game, raw);
    if (!row) { conflicts++; continue; }
    const previousRaw = rows[row.id];
    if (!previousRaw) {
      rows[row.id] = row;
      added++;
      continue;
    }
    const previous = normalizeStrategyHistoryRow(game, previousRaw);
    if (!previous || previous.predicted !== row.predicted ||
        previous.market !== row.market || previous.strategyId !== row.strategyId ||
        previous.period !== row.period) {
      conflicts++;
      continue;
    }
    const previousSettled = ["HIT", "MISS", "EXPIRED"].includes(previous.status);
    const nextSettled = ["HIT", "MISS", "EXPIRED"].includes(row.status);
    if (previous.status === "PENDING" && nextSettled) {
      rows[row.id] = { ...previous, ...row, createdAt: previous.createdAt };
      updated++;
    } else if (previousSettled && nextSettled &&
        (previous.status !== row.status || previous.actualNumber !== row.actualNumber)) {
      conflicts++;
    }
  }
  const settled = Object.values(rows).filter(row => row &&
    row.timeframe === game && ["HIT", "MISS"].includes(String(row.status || "").toUpperCase()))
    .sort((a, b) => Date.parse(a.settledAt || a.createdAt || "") -
      Date.parse(b.settledAt || b.createdAt || ""));
  const removeCount = Math.max(0, settled.length - 5000);
  for (const row of settled.slice(0, removeCount)) delete rows[row.id];
  return { rows, added, updated, conflicts, trimmed: removeCount };
}

async function syncStrategyHistoryOnce(game, incoming, env) {
  const auth = await firebaseAuthHeaders(env);
  if (!["30s", "1m"].includes(game)) throw new Error("Invalid strategy history timeframe");
  const url = FIREBASE + "/universal-game-analyzer/strategy_predictions/" + game + "/byId.json";
  const read = await fetchFirebaseReadWithRetry(url, {
    headers: { ...auth, "Accept": "application/json", "X-Firebase-ETag": "true" }
  });
  if (!read.ok) throw new Error("Firebase strategy history read HTTP " + read.status);
  const etag = read.headers.get("ETag");
  if (!etag) throw new Error("Firebase strategy history ETag missing; write refused");
  const stored = await read.json();
  if (stored !== null && (typeof stored !== "object" || Array.isArray(stored)))
    throw new Error("Firebase strategy history has invalid structure");
  const merged = mergeStrategyHistorySnapshot(game, stored || {}, incoming);
  const changed = merged.added + merged.updated + merged.trimmed;
  if (changed) {
    const write = await fetchNoStore(url, {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/json", "If-Match": etag },
      body: JSON.stringify(merged.rows)
    });
    if (write.status === 412) throw new Error("Firebase strategy history changed concurrently");
    if (!write.ok) throw new Error("Firebase strategy history write HTTP " + write.status);
    const verify = await fetchFirebaseReadWithRetry(url, { headers: { ...auth, "Accept": "application/json" } });
    if (!verify.ok) throw new Error("Firebase strategy history verification HTTP " + verify.status);
    const verified = await verify.json();
    for (const raw of Array.isArray(incoming) ? incoming.slice(0, 200) : []) {
      const row = normalizeStrategyHistoryRow(game, raw);
      if (!row) continue;
      const saved = verified && verified[row.id];
      if (!saved || saved.predicted !== row.predicted ||
          (row.status !== "PENDING" && saved.status !== row.status))
        throw new Error("Firebase strategy history verification failed for " + row.period);
    }
  }
  return { added: merged.added, updated: merged.updated, conflicts: merged.conflicts,
    trimmed: merged.trimmed, total: Object.keys(merged.rows).length };
}

async function syncStrategyHistory(game, incoming, env) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await syncStrategyHistoryOnce(game, incoming, env); }
    catch (error) {
      lastError = error;
      const message = String(error && error.message || error || "");
      const retryable = /changed concurrently|HTTP 412|write HTTP (408|425|429|500|502|503|504)/i.test(message) ||
        (error && error.name === "TypeError");
      if (!retryable || attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 200 * attempt));
    }
  }
  throw lastError || new Error("Firebase strategy history sync failed");
}

async function syncPredictionLedgerOnce(game, incoming, env) {
  const auth = await firebaseAuthHeaders(env);
  if (!["30s", "1m"].includes(game)) throw new Error("Invalid prediction timeframe");
  const base = FIREBASE + "/universal-game-analyzer/";
  const historyUrl = base + "history/wingo_" + game + ".json";
  const lockUrl = base + "predictions/locked/" + game + "/byPeriod.json";
  const bsLockUrl = base + "predictions/locked_bs/" + game + "/byPeriod.json";
  const perfUrl = base + "predictions/performance/" + game + "/byPeriod.json";
  const [historyResponse, lockResponse, bsLockResponse, perfResponse] = await Promise.all([
    fetchFirebaseReadWithRetry(historyUrl, { headers: { ...auth, "Accept": "application/json" } }),
    fetchFirebaseReadWithRetry(lockUrl, { headers: { ...auth, "X-Firebase-ETag": "true" } }),
    fetchFirebaseReadWithRetry(bsLockUrl, { headers: { ...auth, "X-Firebase-ETag": "true" } }),
    fetchFirebaseReadWithRetry(perfUrl, { headers: { ...auth, "X-Firebase-ETag": "true" } })
  ]);
  if (!historyResponse.ok || !lockResponse.ok || !bsLockResponse.ok || !perfResponse.ok)
    throw new Error("Firebase cloud ledger read failed: " +
      [historyResponse.status, lockResponse.status, bsLockResponse.status, perfResponse.status].join("/"));
  const [historyObject, lockRaw, bsLockRaw, perfRaw] = await Promise.all([
    historyResponse.json(), lockResponse.json(), bsLockResponse.json(), perfResponse.json()
  ]);
  const lockEtag = lockResponse.headers.get("ETag");
  const bsLockEtag = bsLockResponse.headers.get("ETag");
  const perfEtag = perfResponse.headers.get("ETag");
  if (!lockEtag || !bsLockEtag || !perfEtag) throw new Error("Firebase ETag missing; cloud write refused");
  const lockObject = lockRaw && typeof lockRaw === "object" && !Array.isArray(lockRaw) ? lockRaw : {};
  const bsLockObject = bsLockRaw && typeof bsLockRaw === "object" && !Array.isArray(bsLockRaw) ? bsLockRaw : {};
  const perfObject = perfRaw && typeof perfRaw === "object" && !Array.isArray(perfRaw) ? perfRaw : {};
  const { history } = buildWorkerHistoryMap(historyObject);
  if (!history.size) throw new Error("Cloud history is empty; refusing prediction sync");
  const sortedPeriods = [...history.keys()].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
  const latestPeriod = sortedPeriods[sortedPeriods.length - 1];
  const nextPeriod = (BigInt(latestPeriod) + 1n).toString().padStart(latestPeriod.length, "0");
  const lockPatch = Object.create(null);
  const bsLockPatch = Object.create(null);
  const perfPatch = Object.create(null);
  const incomingRows = Array.isArray(incoming?.locked) ? incoming.locked.slice(0, 1000) : [];
  const incomingBsRows = Array.isArray(incoming?.lockedBS) ? incoming.lockedBS.slice(0, 1000) : [];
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
          raw.experimental !== true ||
          !["history-v8-", "size-v1-"].some(prefix => String(raw.model || "").startsWith(prefix)) ||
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
  for (const raw of incomingBsRows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rawPeriod = String(raw.period ?? "");
    const number = workerActualDigit(raw.number);
    const size = String(raw.size || "").trim().toUpperCase();
    if (!/^\d+$/.test(rawPeriod) || number === null || !["BIG", "SMALL"].includes(size)) continue;
    const period = BigInt(rawPeriod).toString();
    const status = String(raw.status || "").toUpperCase();
    const existing = bsLockObject[period];
    if (existing && ["MATCH", "MISS", "EXPIRED"].includes(String(existing.status || "").toUpperCase())) continue;
    const actual = history.get(period);
    let accepted;
    if (actual !== undefined) {
      const actualSize = actual >= 5 ? "BIG" : "SMALL";
      const suppliedActual = workerActualDigit(raw.actualNumber ?? raw.settlementRecord?.number);
      if (suppliedActual !== null && suppliedActual !== actual) continue;
      if (status !== "PENDING" && status !== (size === actualSize ? "MATCH" : "MISS")) continue;
      accepted = { ...(existing || {}), ...raw, period, market: "BIG_SMALL",
        number, size, actualNumber: actual, actualSize,
        actualColour: actual === 0 ? "RED/VIOLET" : actual === 5 ? "GREEN/VIOLET" : actual % 2 === 0 ? "RED" : "GREEN",
        status: size === actualSize ? "MATCH" : "MISS",
        settlementSource: "CLOUD_HISTORY_VERIFIED",
        evaluatedAt: raw.evaluatedAt || new Date().toISOString() };
    } else {
      if (status !== "PENDING" ||
          (BigInt(period) <= BigInt(latestPeriod) || BigInt(period) > BigInt(latestPeriod) + 2n) ||
          raw.experimental !== true ||
          !String(raw.model || "").startsWith("history-v8-") ||
          Number(raw.sampleSize) < 250 ||
          !Number.isFinite(Number(raw.validationScore)) ||
          Number(raw.validationScore) < 0 || Number(raw.validationScore) > 100) continue;
      accepted = { ...(existing || {}), ...raw, period, market: "BIG_SMALL",
        number, size, status: "PENDING", createdAt: raw.createdAt || new Date().toISOString() };
    }
    if (!existing || (String(existing.status || "").toUpperCase() === "PENDING" &&
        ["MATCH", "MISS"].includes(String(accepted.status || "").toUpperCase())))
      bsLockPatch[period] = accepted;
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
  if (Object.keys(bsLockPatch).length) {
    const saved = await fetchFirebaseReadWithRetry(bsLockUrl, {
      method: "PUT", headers: { ...auth, "Content-Type": "application/json", "If-Match": bsLockEtag },
      body: JSON.stringify({ ...bsLockObject, ...bsLockPatch })
    });
    if (saved.status === 412) throw new Error("Cloud BIG_SMALL ledger changed concurrently; retry");
    if (!saved.ok) throw new Error("Cloud BIG_SMALL ledger write HTTP " + saved.status);
  }
  if (Object.keys(lockPatch).length) {
    const saved = await fetchFirebaseReadWithRetry(lockUrl, {
      method: "PUT", headers: { ...auth, "Content-Type": "application/json", "If-Match": lockEtag },
      body: JSON.stringify({ ...lockObject, ...lockPatch })
    });
    if (saved.status === 412) throw new Error("Cloud locked ledger changed concurrently; retry");
    if (!saved.ok) throw new Error("Cloud locked ledger write HTTP " + saved.status);
  }
  if (Object.keys(perfPatch).length) {
    const saved = await fetchFirebaseReadWithRetry(perfUrl, {
      method: "PUT", headers: { ...auth, "Content-Type": "application/json", "If-Match": perfEtag },
      body: JSON.stringify({ ...perfObject, ...perfPatch })
    });
    if (saved.status === 412) throw new Error("Cloud performance ledger changed concurrently; retry");
    if (!saved.ok) throw new Error("Cloud performance ledger write HTTP " + saved.status);
  }
  if (Object.keys(lockPatch).length || Object.keys(bsLockPatch).length || Object.keys(perfPatch).length) {
    const [verifyLockResponse, verifyBsLockResponse, verifyPerfResponse] = await Promise.all([
      fetchFirebaseReadWithRetry(lockUrl, { cache: "no-store", headers: auth }),
      fetchFirebaseReadWithRetry(bsLockUrl, { cache: "no-store", headers: auth }),
      fetchFirebaseReadWithRetry(perfUrl, { cache: "no-store", headers: auth })
    ]);
    if (!verifyLockResponse.ok || !verifyBsLockResponse.ok || !verifyPerfResponse.ok)
      throw new Error("Cloud write verification read failed");
    const [verifyLocks, verifyBsLocks, verifyPerf] = await Promise.all([
      verifyLockResponse.json(), verifyBsLockResponse.json(), verifyPerfResponse.json()
    ]);
    for (const key of Object.keys(bsLockPatch)) {
      if (!verifyBsLocks || !verifyBsLocks[key] ||
          String(verifyBsLocks[key].status) !== String(bsLockPatch[key].status))
        throw new Error("Cloud BIG_SMALL ledger verification failed for " + key);
    }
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
    bigSmallAccepted: Object.keys(bsLockPatch).length,
    performanceVerified: Object.keys(perfPatch).length,
    cloudLockedTotal: Object.keys(mergedLocks).length };
}


// Retry complete ETag transactions after concurrent device/tab writes.
// Each retry re-reads the current Firebase values and ETags before patching.
async function syncPredictionLedger(game, incoming, env) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await syncPredictionLedgerOnce(game, incoming, env);
    } catch (error) {
      lastError = error;
      const message = String(error && error.message || error || "");
      const retryable = /changed concurrently|HTTP 412|write HTTP (408|425|429|500|502|503|504)/i.test(message) ||
        (error && error.name === "TypeError");
      if (!retryable || attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 180 * attempt));
    }
  }
  throw lastError || new Error("Cloud prediction transaction failed");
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
      games[game] = {
        ok: false,
        stale: true,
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
    firebaseEnvironment = env || null;
    const headers = responseHeaders();

    if (request.method === "OPTIONS")
      return new Response(null, { headers });

    const requestUrl = new URL(request.url);

    if (request.method === "GET" && requestUrl.pathname.endsWith("/strategy-history/snapshot")) {
      if ((request.headers.get("Origin") || "") !== ALLOWED)
        return Response.json({ ok: false, error: "Origin not allowed" }, { status: 403, headers });
      const game = requestUrl.searchParams.get("game") || "";
      try {
        if (!["30s", "1m"].includes(game)) throw new Error("Invalid strategy history timeframe");
        const url = FIREBASE + "/universal-game-analyzer/strategy_predictions/" + game + "/byId.json";
        const auth = await firebaseAuthHeaders(env);
        const response = await fetchFirebaseReadWithRetry(url, {
          headers: { ...auth, "Accept": "application/json" }
        });
        if (!response.ok) throw new Error("Firebase strategy snapshot HTTP " + response.status);
        const stored = await response.json();
        const rows = stored && typeof stored === "object" && !Array.isArray(stored)
          ? Object.values(stored).filter(row => normalizeStrategyHistoryRow(game, row)) : [];
        return Response.json({ ok: true, game, rows, fetchedAt: new Date().toISOString() }, { headers });
      } catch (error) {
        return Response.json({ ok: false, game,
          error: String(error.message || error).slice(0, 240) }, { status: 502, headers });
      }
    }
    if (request.method === "POST" && requestUrl.pathname.endsWith("/strategy-history/sync")) {
      if ((request.headers.get("Origin") || "") !== ALLOWED)
        return Response.json({ ok: false, error: "Origin not allowed" }, { status: 403, headers });
      const game = requestUrl.searchParams.get("game") || "";
      try {
        const bodyText = await request.text();
        if (bodyText.length > 1048576) throw new Error("Strategy history batch too large");
        const body = JSON.parse(bodyText || "{}");
        if (!Array.isArray(body.rows) || body.rows.length > 200)
          throw new Error("Strategy history batch must contain at most 200 rows");
        const result = await syncStrategyHistory(game, body.rows, env);
        return Response.json({ ok: true, game, ...result }, { headers });
      } catch (error) {
        return Response.json({ ok: false, game,
          error: String(error.message || error).slice(0, 240) }, { status: 502, headers });
      }
    }

    if (request.method === "GET" && requestUrl.pathname.endsWith("/predictions/snapshot")) {
      if ((request.headers.get("Origin") || "") !== ALLOWED)
        return Response.json({ ok: false, error: "Origin not allowed" }, { status: 403, headers });
      const game = requestUrl.searchParams.get("game") || "";
      try {
        return Response.json(await readPredictionSnapshot(game, env), { headers });
      } catch (error) {
        return Response.json({ ok: false, game,
          error: String(error.message || error).slice(0, 240) }, { status: 502, headers });
      }
    }
    if (request.method === "POST" && requestUrl.pathname.endsWith("/predictions/sync")) {
      if ((request.headers.get("Origin") || "") !== ALLOWED)
        return Response.json({ error: "Origin not allowed" }, { status: 403, headers });
      const game = requestUrl.searchParams.get("game") || "";
      try {
        const size = Number(request.headers.get("Content-Length") || 0);
        if (size > 524288) throw new Error("Payload too large");
        const body = await request.json();
        const result = await syncPredictionLedger(game, body, env);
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
        const statusResponse = await fetchNoStore(
          FIREBASE + "/universal-game-analyzer/worker_status.json",
          {
            headers: { "Accept": "application/json" }
          }
        );
        if (!statusResponse.ok) throw new Error("Worker status HTTP " + statusResponse.status);
        const status = await statusResponse.json();
        return Response.json({ statusAvailable: status !== null, collection: status }, { headers });
      } catch (error) {
        return Response.json({
          statusAvailable: false, collection: null,
          error: String(error && error.message || error).slice(0, 240)
        }, { status: 200, headers });
      }
    }

    const game = requestUrl.searchParams.get("game") || "1m";

    if (!ENDPOINTS[game])
      return Response.json(
        { error: "Unsupported game" },
        { status: 400, headers }
      );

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
          const collectionResult = await collectGame(game, data, {}, validation);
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
          freshnessStatus: validation.freshnessStatus || "unconfirmed",
          freshnessSource: validation.freshnessSource || "none",
          periodAdvanced: validation.periodAdvanced === true,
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

      return Response.json(payload, {
        headers: {
          ...headers, "X-Edge-Cache": "MISS",
          "X-Wingo-Feed": validation.stale ? "VALID-STALE-UPSTREAM" : "LIVE-UPSTREAM"
        }
      });

    } catch (error) {
      const detail=String(error&&error.message||error||"Upstream unavailable").slice(0,240);
      console.warn("Wingo original upstream unavailable:",game,detail);
      try {
        const cached=await readCachedHistoryPayload(game,detail);
        if(cached)return Response.json(cached,{headers:{...headers,"X-Edge-Cache":"FIREBASE","X-Wingo-Feed":"CACHED-STALE"}});
      } catch(cacheError) {
        console.warn("Wingo Firebase cache fallback failed:",game,String(cacheError&&cacheError.message||cacheError));
      }
      return Response.json({
        data:{list:[]},history:[],list:[],
        meta:{game,stale:true,live:false,source:"none",latestPeriod:null,ageMs:null,ageMinutes:null,returnedRecords:0,
          crowdDataAvailable:false,crowdSource:"none",signalAllowed:false,upstreamStatus:"unavailable",upstreamError:detail,
          note:"Upstream and Firebase cached history unavailable."}
      },{status:502,headers:{...headers,"X-Wingo-Feed":"UNAVAILABLE"}});
    }
  },

  async scheduled(controller, env, ctx) {
    firebaseEnvironment = env || null;
    ctx.waitUntil(collectBoth(env));
  }
};
