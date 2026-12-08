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
            console.log("Wingo upstream selected:", game, targetUrl,
              "stale=" + validation.stale, "latest=" + validation.latestPeriod);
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

  throw lastError || new Error(game + " upstream unavailable");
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

      const payload = {
        ...data,
        meta: {
          game,
          crowdDataAvailable: false,
          crowdSource: "none",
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

      return Response.json(payload, {
        headers: {
          ...headers, "X-Edge-Cache": "MISS",
          "X-Wingo-Feed": validation.stale ? "VALID-STALE-UPSTREAM" : "LIVE-UPSTREAM"
        }
      });

    } catch (error) {
      const detail = String(error && error.message || error || "Upstream unavailable").slice(0, 240);
      console.warn("Wingo original upstream unavailable:", game, detail);
      return Response.json({
        data: { list: [] }, history: [], list: [],
        meta: {
          game, stale: true, live: false, source: "none",
          latestPeriod: null, ageMinutes: null, returnedRecords: 0,
          crowdDataAvailable: false, crowdSource: "none",
          signalAllowed: false, upstreamStatus: "unavailable",
          upstreamError: detail,
          note: "Original upstream unavailable. No cached history fallback is used."
        }
      }, { status: 502, headers: { ...headers, "X-Wingo-Feed": "UNAVAILABLE" } });
    }
  },

  async scheduled() {
    console.log("Scheduled Firebase history archive disabled; dashboard reads original upstream only.");
  }
};
