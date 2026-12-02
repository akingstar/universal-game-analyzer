const ALLOWED = "https://akingstar.github.io";

const FIREBASE =
  "https://fuck-u-1fd9c-default-rtdb.firebaseio.com";

const ENDPOINTS = {
  "30s": "https://draw.ar-lottery01.com/WinGo/WinGo_30S/GetHistoryIssuePage.json",
  "1m": "https://draw.ar-lottery01.com/WinGo/WinGo_1M/GetHistoryIssuePage.json"
};

function responseHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOWED,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store"
  };
}

function extractRows(data) {
  const rows = data?.data?.list ||
    data?.data?.records ||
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

async function fetchUpstreamWithRetry(game) {
  const retryable = new Set([429, 500, 502, 503, 504]);
  let lastError;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(ENDPOINTS[game], {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0"
        },
        cf: { cacheTtl: 0, cacheEverything: false }
      });

      if (response.ok) return response;

      const status = response.status;
      const detail = [
        game + " upstream HTTP " + status,
        "server=" + (response.headers.get("Server") || "unknown"),
        "cf-ray=" + (response.headers.get("CF-Ray") || "unknown"),
        "retry-after=" + (response.headers.get("Retry-After") || "none")
      ].join("; ");

      lastError = new Error(detail);

      // 403 and other non-retryable HTTP errors fail immediately.
      if (!retryable.has(status)) throw Object.assign(lastError, {
        retryable: false
      });

      if (attempt === 3) throw lastError;

      console.warn("Wingo upstream retry:", game, attempt, detail);
    } catch (error) {
      lastError = error;

      if (error.retryable === false || attempt === 3)
        throw error;

      console.warn(
        "Wingo upstream request attempt failed:",
        game,
        attempt,
        String(error.message || error)
      );
    }

    await new Promise(resolve => setTimeout(resolve, attempt * 1500));
  }

  throw lastError || new Error(game + " upstream unavailable");
}

async function collectGame(game, suppliedData = null) {
  let data = suppliedData;

  if (data === null) {
    const upstream = await fetchUpstreamWithRetry(game);
    data = await upstream.json();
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
        game,
        saved: 0,
        alreadyPresent,
        conflictsSkipped,
        attempts: attempt
      };
    }

    // Firebase ETag conditional writes use PUT.
    // Merge against the latest snapshot and reject stale ETags.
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
      game,
      saved: newCount,
      alreadyPresent,
      conflictsSkipped,
      attempts: attempt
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
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(summary),
    cf: { cacheTtl: 0, cacheEverything: false }
  });

  if (!response.ok) {
    throw new Error("Firebase cron status HTTP " + response.status);
  }

  return true;
}

async function collectBoth() {
  const startedAt = new Date().toISOString();
  const games = {};

  // Run one upstream collection at a time to avoid parallel request bursts.
  for (const game of ["30s", "1m"]) {
    try {
      const result = await collectGame(game);
      games[game] = { ok: true, ...result };
      console.log("Wingo auto collection:", games[game]);
    } catch (error) {
      games[game] = {
        ok: false,
        error: String(error.message || error || "Unknown error")
      };
      console.error("Wingo collection failed:", game, games[game].error);
    }
  }

  const summary = {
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
  async fetch(request) {
    const headers = responseHeaders();

    if (request.method === "OPTIONS")
      return new Response(null, { headers });

    if (request.method !== "GET")
      return Response.json(
        { error: "Method not allowed" },
        { status: 405, headers }
      );

    const requestUrl = new URL(request.url);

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

        return Response.json({
          statusAvailable: status !== null,
          collection: status
        }, { headers });
      } catch (error) {
        return Response.json({
          statusAvailable: false,
          error: String(error.message || error)
        }, { status: 502, headers });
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
      const upstream = await fetch(ENDPOINTS[game], {
        headers: {
          "Accept": "application/json",
          "User-Agent": "Mozilla/5.0"
        },
        cf: { cacheTtl: 0, cacheEverything: false }
      });

      if (!upstream.ok)
        throw new Error("Upstream HTTP " + upstream.status);

      const data = await upstream.json();
      const rows = extractRows(data);

      // Reuse this successful live response for the existing
      // ETag-protected, append-only Firebase collector.
      let firebaseCollection = null;
      try {
        firebaseCollection = await collectGame(game, data);
      } catch (collectionError) {
        console.error(
          game + " live Firebase collection failed:",
          String(collectionError.message || collectionError)
        );
      }

      const payload = {
        ...data,
        meta: {
          game,
          firebaseCollection: firebaseCollection
            ? {
                ok: true,
                saved: firebaseCollection.saved,
                alreadyPresent: firebaseCollection.alreadyPresent,
                conflictsSkipped: firebaseCollection.conflictsSkipped
              }
            : { ok: false, error: "Firebase append failed; check Worker logs" },
          returnedRecords: rows.length,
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
      if (cache) {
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
        headers: { ...headers, "X-Edge-Cache": "MISS" }
      });

    } catch (error) {
      return Response.json({
        error: "Upstream history unavailable",
        game,
        detail: String(error.message || error)
      }, { status: 502, headers });
    }
  },

  async scheduled(controller, env, ctx) {
    // Upstream returns Cloudflare HTTP 403 from scheduled execution regions.
    // Do not repeatedly poll a blocked upstream. Successful live GET requests
    // continue collecting records through collectGame() and Firebase ETags.
    const now = new Date().toISOString();
    const status = {
      lastRunAt: now,
      completedAt: now,
      success: true,
      collectionMode: "live-get-only",
      scheduledUpstreamPolling: "disabled",
      note: "Scheduled upstream polling disabled after regional HTTP 403. Firebase history is appended from successful live GET requests.",
      games: {
        "30s": { ok: null, skipped: true, reason: "Live GET collection only" },
        "1m": { ok: null, skipped: true, reason: "Live GET collection only" }
      }
    };

    ctx.waitUntil(
      writeCronStatus(status).catch(error => {
        console.error("Live-only status write failed:", String(error.message || error));
      })
    );
  }
};
