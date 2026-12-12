let firebaseSyncTimer = null;

const WINGO_LOCKED_PREDICTIONS_KEY = "wingo_locked_predictions_v1";
const WINGO_STATS_RESET_KEY = "wingo_stats_reset_at_v1";

function readInitialGlobalState() {
    const storageKey = "universal_terminal_v90";
    const backupKey = "universal_terminal_v90_recovery_backup";
    let raw;

    try {
        raw = localStorage.getItem(storageKey);
    } catch (error) {
        console.warn("Saved state could not be read:", error);
        return null;
    }

    if (!raw) return null;

    try {
        const parsed = JSON.parse(raw);

        if (parsed && typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            parsed.timeframes &&
            typeof parsed.timeframes === "object" &&
            !Array.isArray(parsed.timeframes)) {
            return parsed;
        }

        throw new Error("Saved state has an invalid structure");
    } catch (error) {
        // Preserve the original corrupt value before using defaults.
        try {
            if (localStorage.getItem(backupKey) === null) {
                localStorage.setItem(backupKey, raw);
            }
        } catch (backupError) {
            console.warn("Saved state recovery backup failed:", backupError);
        }

        console.warn("Invalid saved state; starting with defaults:", error);
        return null;
    }
}

let globalState = readInitialGlobalState() || {
    activeTimeframe: '30s',
    baseBet: 10,
    strategy: 'flat',
    reverseMode: false,
    timeframes: {
        '30s': { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } },
        '1m':  { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } },
        '3m':  { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } },
        '5m':  { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } }
    }
};


// Risk policy: no Martingale or loss-recovery progression.
globalState.strategy = 'flat';

function switchTimeframe(tf) {
    globalState.activeTimeframe = tf;
    try { localStorage.setItem("wingo_active_tf", tf); } catch (_) {}
    ['30s', '1m', '3m', '5m'].forEach(m => {
        const btn = document.getElementById("tab" + m);
        if (!btn) return;
        if (m === tf) {
            btn.className = "py-2.5 rounded-xl bg-emerald-500 text-slate-950 transition-all cursor-pointer shadow-lg shadow-emerald-500/20 font-extrabold";
            btn.style.backgroundColor = "#10b981";
            btn.style.color = "#020617";
        } else {
            btn.className = "py-2.5 rounded-xl bg-slate-900 text-slate-400 hover:text-slate-200 transition-all cursor-pointer font-bold";
            btn.style.backgroundColor = "#0f172a";
            btn.style.color = "#94a3b8";
        }
    });
    if (typeof latestWingoRecordsByTimeframe !== 'undefined' && Array.isArray(latestWingoRecordsByTimeframe[tf]) && latestWingoRecordsByTimeframe[tf].length) {
        if (typeof renderWingoHistory === 'function') renderWingoHistory(latestWingoRecordsByTimeframe[tf]);
    }
    if (typeof setIntegrationStatus === 'function') {
        const cs = window.__wingoPredictionCloudStatus && window.__wingoPredictionCloudStatus[tf];
        if (cs && cs.ok && cs.local) {
            setIntegrationStatus("firebaseStatus", "Local only (" + tf.toUpperCase() + ") · cloud writes disabled", false);
        } else if (cs && cs.ok) {
            setIntegrationStatus("firebaseStatus", "Cloud synced (" + tf.toUpperCase() + ")", true);
        } else if (cs && !cs.ok) {
            setIntegrationStatus("firebaseStatus",
                "Cloud sync issue (" + tf.toUpperCase() + ") · " +
                String(cs.error || "unknown error").slice(0, 90), false);
        } else {
            setIntegrationStatus("firebaseStatus", "Syncing (" + tf.toUpperCase() + ")...", false);
        }
    }
    if (typeof updateWingoTimers === 'function') updateWingoTimers();
    if (window.__wingoHistoryReady &&
        latestWingoRecordsByTimeframe &&
        latestWingoRecordsByTimeframe[tf]) {
        latestWingoRecords = latestWingoRecordsByTimeframe[tf];
    }
    saveState();
    if (typeof renderDashboard === 'function') renderDashboard();
    if (window.__wingoHistoryReady && ["30s", "1m"].includes(tf))
        fetchWingoHistory(tf);
}


function saveState() {
    try {
        const serialized = JSON.stringify(globalState);
        localStorage.setItem('universal_terminal_v90', serialized);
    } catch (error) {
        console.error(
            "Local save failed; existing saved data was preserved.",
            error
        );
        return false;
    }

    if (typeof queueFirebaseSync === "function") {
        try {
            queueFirebaseSync();
        } catch (error) {
            console.warn("Cloud sync queue failed; local save is safe.", error);
        }
    }

    return true;
}

async function resetSession() {
    if (!confirm("Reset locally saved result history, predictions and statistics?")) {
        return;
    }

    const keys = [
        "universal_terminal_v90",
        WINGO_LOCKED_PREDICTIONS_KEY,
        "wingo_performance_history_v1",
        WINGO_STATS_RESET_KEY
    ];
    const previous = {};

    // Capture every value before changing storage; a failed read must not
    // trigger rollback against values that were never captured.
    try {
        for (const key of keys) {
            previous[key] = localStorage.getItem(key);
        }
    } catch (error) {
        alert("Reset could not read the current session safely: " + error.message);
        return;
    }

    try {
        for (const key of keys) {
            localStorage.removeItem(key);
        }
        localStorage.setItem(WINGO_STATS_RESET_KEY, String(Date.now()));

        if (!window.WingoStrategyHistory ||
            typeof window.WingoStrategyHistory.clear !== "function") {
            throw new Error("Strategy history reset is unavailable");
        }

        await window.WingoStrategyHistory.clear();
    } catch (error) {
        for (const key of keys) {
            try {
                if (previous[key] === null) {
                    localStorage.removeItem(key);
                } else {
                    localStorage.setItem(key, previous[key]);
                }
            } catch (rollbackError) {
                console.error("Reset rollback failed for:", key, rollbackError);
            }
        }

        alert("Reset failed. Previous local session was restored where storage allowed: " + error.message);
        return;
    }

    location.reload();
}

function exportState() {
    let objectUrl = null;

    try {
        const readBackupValue = (key, fallback) => {
            try {
                const value = JSON.parse(localStorage.getItem(key) || "null");
                return value == null ? fallback : value;
            } catch (error) {
                console.warn("Backup value could not be read:", key, error);
                return fallback;
            }
        };

        const backup = {
            ...globalState,
            _predictionHistory: {
                locked: readBackupValue(WINGO_LOCKED_PREDICTIONS_KEY, {}),
                performance: readBackupValue("wingo_performance_history_v1", [])
            }
        };

        const serialized = JSON.stringify(backup, null, 2);
        if (typeof serialized !== "string")
            throw new Error("Session data could not be serialized.");

        const blob = new Blob(
            [serialized],
            { type: "application/json" }
        );

        objectUrl = URL.createObjectURL(blob);

        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = `wingo-session-${new Date().toISOString().slice(0, 10)}.json`;
        link.style.display = "none";

        document.body.appendChild(link);
        link.click();
        link.remove();

        const urlToRevoke = objectUrl;
        objectUrl = null;
        setTimeout(() => URL.revokeObjectURL(urlToRevoke), 1000);
    } catch (error) {
        if (objectUrl) {
            try {
                URL.revokeObjectURL(objectUrl);
            } catch (cleanupError) {
                console.warn("Export URL cleanup failed:", cleanupError);
            }
        }

        console.error("Session export failed:", error);
        alert("Backup export failed: " + (error.message || "Unknown error"));
    }
}

function limitPerformanceRowsByTimeframe(rows) {
    const supportedTimeframes = new Set(["30s", "1m", "3m", "5m"]);
    const groupedPerformance = new Map();

    if (!Array.isArray(rows)) return [];

    for (const item of rows) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        if (!supportedTimeframes.has(item.timeframe)) continue;

        if (!Number.isInteger(item.number) ||
            item.number < 0 || item.number > 9 ||
            !Number.isInteger(item.actualNumber) ||
            item.actualNumber < 0 || item.actualNumber > 9) {
            continue;
        }

        let normalizedPeriod;
        try {
            const rawPeriod = String(item.period);
            if (!/^\d+$/.test(rawPeriod)) continue;
            normalizedPeriod = BigInt(rawPeriod).toString();
        } catch (_) {
            continue;
        }

        if (!groupedPerformance.has(item.timeframe)) {
            groupedPerformance.set(item.timeframe, []);
        }

        groupedPerformance.get(item.timeframe).push({
            ...item,
            period: normalizedPeriod
        });
    }

    const restoredPerformance = [];

    for (const group of groupedPerformance.values()) {
        restoredPerformance.push(...group.slice(-2000));
    }

    return restoredPerformance;
}
function importState(input) {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;

    file.text().then(text => {
        let data = null;
        try {
            data = JSON.parse(text);
        } catch (error) {
            console.warn("Backup file JSON invalid:", error);
            return;
        }
        const tfs = ["30s", "1m", "3m", "5m"];

        const valid = data &&
            typeof data === "object" &&
            !Array.isArray(data) &&
            data.timeframes &&
            typeof data.timeframes === "object" &&
            !Array.isArray(data.timeframes) &&
            tfs.every(tf =>
                data.timeframes[tf] &&
                typeof data.timeframes[tf] === "object" &&
                !Array.isArray(data.timeframes[tf]) &&
                Array.isArray(data.timeframes[tf].history)
            );

        if (!valid) throw new Error("Not a valid session backup.");

        if (!tfs.includes(data.activeTimeframe))
            data.activeTimeframe = "30s";
        if (![10, 50, 100, 500].includes(data.baseBet))
            data.baseBet = 10;
        // Imported configurations cannot enable loss-doubling.
        data.strategy = "flat";

        data.reverseMode = Boolean(data.reverseMode);

        if (!confirm("Restore this backup? Current local session will be replaced."))
            return;

        const predictionBackup = data._predictionHistory;
        delete data._predictionHistory;

        const storageKeys = [
            "universal_terminal_v90",
            WINGO_LOCKED_PREDICTIONS_KEY,
            "wingo_performance_history_v1"
        ];

        const previous = {};

        // Read every current value before changing any storage entry.
        for (const key of storageKeys) {
            previous[key] = localStorage.getItem(key);
        }

        try {
            localStorage.setItem(
                "universal_terminal_v90",
                JSON.stringify(data)
            );

            if (predictionBackup &&
                predictionBackup.locked &&
                typeof predictionBackup.locked === "object" &&
                !Array.isArray(predictionBackup.locked)) {
                localStorage.setItem(
                    WINGO_LOCKED_PREDICTIONS_KEY,
                    JSON.stringify(predictionBackup.locked)
                );
            }

            if (predictionBackup &&
                Array.isArray(predictionBackup.performance)) {
                localStorage.setItem(
                    "wingo_performance_history_v1",
                    JSON.stringify(limitPerformanceRowsByTimeframe(predictionBackup.performance))
                );
            }
        } catch (error) {
            // Roll back all values if any restore write fails.
            for (const key of storageKeys) {
                try {
                    if (previous[key] === null) {
                        localStorage.removeItem(key);
                    } else {
                        localStorage.setItem(key, previous[key]);
                    }
                } catch (rollbackError) {
                    console.error("Restore rollback failed for:", key, rollbackError);
                }
            }

            throw new Error(
                "Restore could not be completed. Previous data was restored where storage allowed: " +
                error.message
            );
        }

        if (typeof fetchWingoHistory === "function") { fetchWingoHistory("30s"); fetchWingoHistory("1m"); }
    }).catch(err => alert("Restore failed: " + err.message));
}

// Live trend dashboard and chronological historical backtest.
// Records are newest-first: each historical target is tested only against
// older records at higher indexes, preventing future-data leakage.

function classifyTrend(history) {
    const valid = history.filter(r =>
        r && ["BIG", "SMALL"].includes(r.size)
    );
    if (valid.length < 10) return { signal: "WAIT", big: 0, small: 0 };

    const sample = valid.slice(0, 10);
    const big = sample.filter(r => r.size === "BIG").length;
    const small = sample.length - big;

    if (big >= 7) return { signal: "BIG", big, small };
    if (small >= 7) return { signal: "SMALL", big, small };
    return { signal: "WAIT", big, small };
}

function calculateHistoricalBacktest(records) {
    if (Array.isArray(records)) {
        const cached = calculateHistoricalBacktest.__cache?.get(records);
        if (cached) return cached;
    }
    const byPeriod = new Map();
    const conflicting = new Set();

    for (const r of Array.isArray(records) ? records : []) {
        if (!r || !/^\d+$/.test(String(r.period ?? ""))) continue;
        if (!["BIG", "SMALL"].includes(r.size)) continue;

        const period = BigInt(r.period).toString();
        if (conflicting.has(period)) continue;

        const existing = byPeriod.get(period);
        if (existing && existing.size !== r.size) {
            byPeriod.delete(period);
            conflicting.add(period);
            continue;
        }

        if (!existing) byPeriod.set(period, {
            ...r,
            period,
            size: r.size
        });
    }

    const valid = [...byPeriod.values()].sort((a, b) => {
        const x = a.period, y = b.period; /* normalised digit strings */
        if (x.length !== y.length) return y.length - x.length;
        return x > y ? -1 : x < y ? 1 : 0;
    });

    const strategies = {};

    for (const threshold of [7, 8, 9]) {
        let tested = 0;
        let wins = 0;
        let skipped = 0;

        // Each historical target uses only its 10 older records.
        for (let i = 0; i + 10 < valid.length; i++) {
            const sample = valid.slice(i + 1, i + 11);
            const big = sample.filter(r => r.size === "BIG").length;
            const small = sample.length - big;

            let signal = "WAIT";
            if (big >= threshold) signal = "BIG";
            else if (small >= threshold) signal = "SMALL";

            if (signal === "WAIT") {
                skipped++;
                continue;
            }

            tested++;
            if (signal === valid[i].size) wins++;
        }

        const rate = tested ? wins / tested * 100 : null;
        let lowerBound = null;

        if (tested > 0) {
            const z = 1.96;
            const phat = wins / tested;
            const denominator = 1 + z * z / tested;
            const centre = phat + z * z / (2 * tested);
            const margin = z * Math.sqrt(
                (phat * (1 - phat) + z * z / (4 * tested)) / tested
            );
            lowerBound = Math.max(
                0, (centre - margin) / denominator * 100
            );
        }

        strategies[threshold] = {
            threshold, tested, wins, losses: tested - wins,
            skipped, rate, lowerBound
        };
    }

    const result = { ...strategies[7], strategies };
    if (Array.isArray(records)) {
        const cache = calculateHistoricalBacktest.__cache ||
            (calculateHistoricalBacktest.__cache = new WeakMap());
        cache.set(records, result);
    }
    return result;
}
function updateSettings() {
    // Betting configuration is disabled; legacy saved state remains untouched.
    renderDashboard();
}

function renderTimeframeComparison() {
    const container = document.getElementById("timeframeComparison");
    if (!container) return;

    const timeframes = [
        { id: "30s", name: "30 Seconds" },
        { id: "1m", name: "1 Minute" },
        { id: "3m", name: "3 Minutes" },
        { id: "5m", name: "5 Minutes" }
    ];

    container.replaceChildren();

    for (const tf of timeframes) {
        const records = Array.isArray(latestWingoRecordsByTimeframe[tf.id])
            ? latestWingoRecordsByTimeframe[tf.id]
            : [];

        const valid = records.filter(r =>
            r &&
            ["BIG", "SMALL"].includes(r.size) &&
            Number.isInteger(r.number) &&
            r.number >= 0 && r.number <= 9
        );

        const liveRecords = latestLiveWingoRecordsByTimeframe[tf.id] || [];
        const isLive = liveRecords.length > 0;
        const status = isLive ? "LIVE DATA" : valid.length > 0 ? "CACHED EST." : "PRIOR EST.";

        const recent = valid.slice(0, 10);
        const estimate = estimateWingoHistoricalPicks(valid);
        const big = recent.filter(r => r.size === "BIG").length;
        const small = recent.length - big;
        const bigPct = recent.length ? big / recent.length * 100 : estimate.bigPct;
        const smallPct = recent.length ? small / recent.length * 100 : estimate.smallPct;

        const streakSize = valid.length ? valid[0].size : null;
        let streak = 0;

        if (streakSize) {
            for (const record of valid) {
                if (record.size !== streakSize) break;
                streak++;
            }
        }

        const counts = Array.from({ length: 10 }, (_, n) => ({
            number: n,
            count: recent.filter(r => r.number === n).length
        }));

        const maxCount = Math.max(0, ...counts.map(x => x.count));
        const mostFrequent = maxCount
            ? counts.filter(x => x.count === maxCount)
                .map(x => x.number).join(", ")
            : "—";

        const backtest = calculateHistoricalBacktest(valid);
        const backtestText = backtest.rate === null
            ? "Insufficient signals"
            : backtest.rate.toFixed(1) + "% (" +
              backtest.wins + "/" + backtest.tested + ")";

        const card = document.createElement("div");
        card.className =
            "bg-slate-950/80 border border-slate-800 rounded-xl p-3 min-w-0";

        const statusColor = isLive
            ? "text-emerald-400"
            : valid.length
                ? "text-amber-400"
                : "text-rose-400";

        const frequencyText = counts
            .map(x => x.number + ":" + x.count)
            .join(" · ");

        card.innerHTML = `
            <div class="flex items-center justify-between gap-2 mb-3">
                <strong class="text-sm text-slate-100">WinGo ${tf.name || tf.id || "Unknown timeframe"}</strong>
                <span class="text-[9px] font-bold ${statusColor}">${status}</span>
            </div>
            <div class="grid grid-cols-3 gap-2 text-center mb-3">
                <div class="bg-slate-900 rounded-lg p-2">
                    <span class="block text-[9px] text-slate-500">RECORDS</span>
                    <strong class="text-sm text-slate-200">${valid.length}</strong>
                </div>
                <div class="bg-slate-900 rounded-lg p-2">
                    <span class="block text-[9px] text-slate-500">BIG</span>
                    <strong class="text-sm text-emerald-400">${big} · ${formatWingoPct(bigPct)}</strong>
                </div>
                <div class="bg-slate-900 rounded-lg p-2">
                    <span class="block text-[9px] text-slate-500">SMALL</span>
                    <strong class="text-sm text-rose-400">${small} · ${formatWingoPct(smallPct)}</strong>
                </div>
            </div>
            <div class="space-y-2 text-[10px] text-slate-300">
                <p><span class="text-slate-500">Latest streak:</span>
                    ${streakSize ? streakSize + " · " + streak : estimate.streakSize + " · 0 · PRIOR EST."}
                </p>
                <p class="break-words"><span class="text-slate-500">Numbers (last 10):</span>
                    ${valid.length ? counts.map(x => x.number + ":" + x.count + " (" + formatWingoPct(x.count / valid.length * 100) + ")").join(" · ") : estimate.topDigits.map(x => x.number + ":" + formatWingoPct(x.pct)).join(" · ")}
                </p>
                <p><span class="text-slate-500">Most frequent:</span>
                    ${mostFrequent}${maxCount ? " · " + maxCount + " times" : ""}
                </p>
                <p><span class="text-slate-500">Historical backtest:</span>
                    ${backtestText}
                </p>
            </div>
            ${!valid.length
                ? '<p class="text-[9px] text-rose-400 mt-3">No verified history available for this timeframe.</p>'
                : '<p class="text-[9px] text-slate-500 mt-3">Historical description only · Not a prediction</p>'}
        `;

        container.appendChild(card);
    }
}


const __wingoModelCache = new Map();

function makeWingoModelCacheKey(records) {
    const arr = Array.isArray(records) ? records : [];
    let h1 = 2166136261;
    let h2 = 2246822519;

    for (const r of arr) {
        const part = String(r?.period ?? "") + ":" +
            String(r?.number ?? "") + "|";
        for (let i = 0; i < part.length; i++) {
            const c = part.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
            h2 = Math.imul(h2 ^ c, 3266489917) >>> 0;
        }
    }

    return arr.length + "|" + h1 + "|" + h2;
}

function selectWingoPredictionModel(records) {
    const key = makeWingoModelCacheKey(records);
    const hit = __wingoModelCache.get(key);
    if (hit) {
        window.__wingoLastPerModelNext = hit.perModel;
        return hit.result;
    }

    const result = selectWingoPredictionModelRaw(records);
    __wingoModelCache.set(key, {
        result,
        perModel: window.__wingoLastPerModelNext
    });

    if (__wingoModelCache.size > 20) {
        __wingoModelCache.delete(__wingoModelCache.keys().next().value);
    }
    return result;
}
function selectWingoPredictionModelRaw(records) {
    const methods = ["ensemble", "strategy84", "markov2", "ngram", "transition", "recency", "frequency"];

    // Canonical period order: oldest first, independent of input ordering.
    // Conflicting duplicate periods are excluded from model training.
    const recordsByPeriod = new Map();
    const conflictingPeriods = new Set();

    for (const record of Array.isArray(records) ? records : []) {
        if (!record || !/^\d+$/.test(String(record.period ?? ""))) continue;

        const numberText = String(record.number ?? "").trim();
        if (!/^[0-9]$/.test(numberText)) continue;

        const period = BigInt(record.period).toString();
        const number = Number(numberText);

        if (conflictingPeriods.has(period)) continue;

        const existing = recordsByPeriod.get(period);
        if (existing !== undefined && existing !== number) {
            recordsByPeriod.delete(period);
            conflictingPeriods.add(period);
            console.warn("Backtest conflicting period excluded:", period);
            continue;
        }

        recordsByPeriod.set(period, number);
    }

    const history = [...recordsByPeriod.entries()]
        .sort((a, b) => {
            const x = BigInt(a[0]);
            const y = BigInt(b[0]);
            return x < y ? -1 : x > y ? 1 : 0;
        })
        .map(([, number]) => number)
        .slice(-400);

        function buildStrategy84Scores(hist) {
            const base = Array(10).fill(0);
            if (hist.length >= 3) {
                const n1 = hist[hist.length - 1], n2 = hist[hist.length - 2], n3 = hist[hist.length - 3];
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
                hist.slice(-12).forEach((n, i, arr) => { base[n] += Math.pow(0.8, arr.length - 1 - i); });
            }
            const ref = Array(10).fill(0);
            hist.slice(-12).forEach((n, i, arr) => { ref[n] += Math.pow(0.8, arr.length - 1 - i); });
            let bTop = 0, rTop = 0;
            for (let d = 1; d < 10; d++) {
                if (base[d] > base[bTop]) bTop = d;
                if (ref[d] > ref[rTop]) rTop = d;
            }
            if (bTop === rTop && ((bTop >= 5) === (rTop >= 5))) {
                const maxB = Math.max(...base);
                const inv = Array(10).fill(0);
                for (let d = 0; d < 10; d++) inv[9 - d] = Math.max(0.05, (maxB - base[d]) + 0.15);
                return inv;
            }
            return base;
        }

    function guess(h, method) {
        if (!h.length) return [];

        const scores = Array(10).fill(0);

        if (method === "ngram") {
            for (let k = Math.min(4, h.length - 1); k >= 1; k--) {
                const tail = h.slice(-k);
                const counts = Array(10).fill(0);

                for (let i = 0; i < h.length - k; i++) {
                    if (tail.every((v, j) => h[i + j] === v)) {
                        counts[h[i + k]]++;
                    }
                }

                const matches = counts.reduce((a, b) => a + b, 0);
                if (matches >= 2) {
                    const top = counts.map((score, digit) => ({ score, digit }))
                        .filter(x => x.score > 0)
                        .sort((a, b) => b.score - a.score || a.digit - b.digit)
                        .slice(0, 3)
                        .map(x => x.digit);
                    if (top.length < 3) {
                        const fallbackScores = Array(10).fill(0);
                        h.slice(-30).forEach(n => fallbackScores[n]++);
                        const extras = fallbackScores.map((score, digit) => ({ score, digit }))
                            .filter(x => !top.includes(x.digit))
                            .sort((a, b) => b.score - a.score || a.digit - b.digit)
                            .map(x => x.digit);
                        return [...top, ...extras].slice(0, 3);
                    }
                    return top;
                }
            }
            h.slice(-12).forEach((n, i, arr) => {
                scores[n] += Math.pow(0.8, arr.length - 1 - i);
            });
        } else if (method === "transition") {
            const last = h[h.length - 1];
            for (let i = 0; i < h.length - 1; i++) {
                if (h[i] === last) scores[h[i + 1]] += 0.5 + (i / h.length);
            }
            if (!scores.some(Boolean)) {
                h.slice(-12).forEach((n, i, arr) => {
                    scores[n] += Math.pow(0.8, arr.length - 1 - i);
                });
            }
        } else if (method === "recency") {
            h.slice(-15).forEach((n, i, arr) => {
                scores[n] += Math.pow(0.75, arr.length - 1 - i);
            });
        } else if (method === "markov2") {
            const l1 = h[h.length - 1], l2 = h.length >= 2 ? h[h.length - 2] : null;
            for (let i = 0; i < h.length - 1; i++) {
                if (h[i] === l1) scores[h[i + 1]] += 1 + (i / h.length);
            }
            if (l2 !== null) {
                for (let i = 0; i < h.length - 2; i++) {
                    if (h[i] === l2) scores[h[i + 2]] += 0.8 + (i / h.length);
                }
            }
            if (!scores.some(Boolean)) h.slice(-12).forEach((n, i, arr) => { scores[n] += Math.pow(0.8, arr.length - 1 - i); });
        } else if (method === "ensemble") {
            ["strategy84", "ngram", "transition", "recency", "markov2"].forEach(sub => {
                const g = guess(h, sub);
                g.forEach((d, idx) => { scores[d] += (3 - idx); });
            });
        } else if (method === "strategy84") {
            const s84 = buildStrategy84Scores(h);
            for (let d = 0; d < 10; d++) scores[d] += s84[d];
        } else {
            h.slice(-12).forEach(n => scores[n]++);
        }

        return scores.map((score, digit) => ({ score, digit }))
            .sort((a, b) => b.score - a.score || a.digit - b.digit)
            .slice(0, 3)
            .map(x => x.digit);
    }

    function evaluate(method, from, to) {
        let top1 = 0, top3 = 0, sizeHits = 0, tested = 0;

        for (let i = from; i < to; i++) {
            const actual = history[i];
            const guesses = guess(history.slice(0, i), method);
            if (!guesses.length) continue;

            tested++;
            if (guesses[0] === actual) top1++;
            if (guesses.includes(actual)) top3++;
            if ((guesses[0] >= 5) === (actual >= 5)) sizeHits++;
        }

        return {
            tested,
            top1Accuracy: tested ? top1 / tested * 100 : 0,
            top3Accuracy: tested ? top3 / tested * 100 : 0,
            sizeAccuracy: tested ? sizeHits / tested * 100 : 0
        };
    }

    // Older 80% for model selection; latest 20% held out.
    const splitAt = Math.max(30, Math.floor(history.length * 0.8));
    const trainingStats = {};
    const validationStats = {};

    for (const method of methods) {
        trainingStats[method] = evaluate(method, 30, splitAt);
        validationStats[method] = evaluate(method, splitAt, history.length);
    }

    // Weighted model selection: training data only.
    // Held-out validation remains independent and is never used for selection.
    function selectionScore(stats) {
        return (
            stats.sizeAccuracy * 0.50 +
            stats.top3Accuracy * 0.30 +
            stats.top1Accuracy * 0.20
        );
    }

    const selected = methods
        .filter(m => trainingStats[m].tested > 0)
        .sort((a, b) =>
            selectionScore(trainingStats[b]) -
            selectionScore(trainingStats[a])
        )[0] || "frequency";

    const validation = validationStats[selected];
    const nextGuesses = guess(history, selected);
    const perModelNext = {};
    for (const m of methods) {
        const g = guess(history, m);
        if (g.length) {
            const n = g[0];
            perModelNext[m] = {
                number: n,
                top3: g,
                size: n >= 5 ? "BIG" : "SMALL",
                colour: n === 0 ? "RED/VIOLET" : n === 5 ? "GREEN/VIOLET" : (n % 2 === 0 ? "RED" : "GREEN")
            };
        }
    }
    window.__wingoLastPerModelNext = perModelNext;

    // Confidence uses independent walk-forward validation results.
    const validationScore =
        validation.sizeAccuracy * 0.50 +
        validation.top3Accuracy * 0.30 +
        validation.top1Accuracy * 0.20;

    // Historical backtests do not establish future probability.
    const confidence = "UNVERIFIED";
    const confidenceReason =
        "Experimental historical score only; not a probability or guarantee. " +
        validation.tested + " validation tests.";

    // Reject incomplete or invalid historical validation evidence.
    const hasValidEvidence =
        Number.isFinite(validation.tested) &&
        Number.isInteger(validation.tested) &&
        validation.tested >= 0 &&
        Number.isFinite(validationScore) &&
        Number.isFinite(validation.sizeAccuracy) &&
        Number.isFinite(validation.top3Accuracy) &&
        Number.isFinite(validation.top1Accuracy) &&
        validation.sizeAccuracy >= 0 && validation.sizeAccuracy <= 100 &&
        validation.top3Accuracy >= 0 && validation.top3Accuracy <= 100 &&
        validation.top1Accuracy >= 0 && validation.top1Accuracy <= 100 &&
        validation.tested >= 0;

    const signalAllowed =
        hasValidEvidence &&
        validation.tested >= 50 &&
        validationScore >= 60;

    const signalFilterReason = !hasValidEvidence
        ? "WAIT: invalid or incomplete validation evidence"
        : signalAllowed
            ? "Experimental signal only; no proven predictive edge"
            : validation.tested < 50
                ? "WAIT: fewer than 50 walk-forward validation tests"
                : "WAIT: validation score below experimental threshold";

    return {
        number: nextGuesses.length ? nextGuesses[0] : 0,
        top3: nextGuesses,
        method: selected,
        tested: validation.tested,
        sizeAccuracy: validation.sizeAccuracy,
        numberAccuracy: validation.top1Accuracy,
        top3Accuracy: validation.top3Accuracy,
        trainingSizeAccuracy: trainingStats[selected].sizeAccuracy,
        trainingTestCount: trainingStats[selected].tested,
        modelSelectionScore: selectionScore(trainingStats[selected]),
        modelStats: validationStats,
        confidence,
        confidenceReason,
        validationScore,
        signalAllowed,
        signalFilterReason
    };
}


function getWingoColourPass(predictedColour, actualNumber, actualColour) {
    const predicted = String(predictedColour || "").trim().toUpperCase();
    const actual = String(actualColour || "").trim().toUpperCase();
    const number = Number(actualNumber);

    if (!Number.isInteger(number) || number < 0 || number > 9) return null;

    const allowedActual = number === 0
        ? ["RED", "VIOLET", "RED/VIOLET"]
        : number === 5
            ? ["GREEN", "VIOLET", "GREEN/VIOLET"]
            : [number % 2 === 0 ? "RED" : "GREEN"];

    if (!allowedActual.includes(actual)) return null;

    const validPredictions = [
        "RED", "GREEN", "VIOLET", "RED/VIOLET", "GREEN/VIOLET"
    ];

    if (!validPredictions.includes(predicted)) return null;

    const predictedLabels = predicted.split("/");

    const winningLabels = number === 0
        ? ["RED", "VIOLET"]
        : number === 5
            ? ["GREEN", "VIOLET"]
            : [number % 2 === 0 ? "RED" : "GREEN"];

    return predictedLabels.some(label => winningLabels.includes(label));
}

function makeWingoPerformanceCacheKey(tf, history) {
    const rows = (Array.isArray(history) ? history : []).map(x => {
        if (!x) return null;
        return [
            String(x.period ?? ""),
            String(x.status ?? ""),
            x.actualNumber ?? null,
            x.number ?? null,
            String(x.size ?? ""),
            String(x.model ?? ""),
            Array.isArray(x.top3Numbers) ? x.top3Numbers : [],
            String(x.colour ?? ""),
            String(x.actualSize ?? ""),
            String(x.actualColour ?? "")
        ];
    });
    return JSON.stringify([String(tf), rows]);
}

window.__rwpCacheKey = window.__rwpCacheKey || {};
function recordWingoPerformance(tf, history) {
    const _k = makeWingoPerformanceCacheKey(tf, history);
    if (window.__rwpCacheKey[tf] === _k) return;
    const key = "wingo_performance_history_v1";
    const recoveryKey = key + "_recovery_backup";
    let rows = [];
    let originalRaw = null;

    try {
        originalRaw = localStorage.getItem(key);
        rows = JSON.parse(originalRaw || "[]");

        if (!Array.isArray(rows)) {
            throw new Error("Performance history root is not an array");
        }
    } catch (error) {
        // Never replace unreadable or malformed performance history.
        try {
            if (originalRaw !== null &&
                localStorage.getItem(recoveryKey) === null) {
                localStorage.setItem(recoveryKey, originalRaw);
            }
        } catch (backupError) {
            console.warn("Performance recovery backup failed:", backupError);
        }

        console.warn(
            "Performance history read failed; original data preserved:",
            error
        );
        return;
    }

    const evaluated = (Array.isArray(history) ? history : [])
        .filter(x => x && (x.status === "MATCH" || x.status === "MISS"));

    let changed = false;

    for (const x of evaluated) {
        const actual = Number(x.actualNumber);
        const predicted = Number(x.number);

        if (!x.period ||
            !Number.isInteger(actual) || actual < 0 || actual > 9 ||
            !Number.isInteger(predicted) || predicted < 0 || predicted > 9) {
            continue;
        }

        const top3Source = Array.isArray(x.top3Numbers)
            ? x.top3Numbers : [];
        const top3 = top3Source.map(Number)
            .filter(n => Number.isInteger(n) && n >= 0 && n <= 9)
            .slice(0, 3);

        let normalizedPeriod;
        try {
            normalizedPeriod = BigInt(String(x.period)).toString();
        } catch (_) {
            continue;
        }

        const item = {
            timeframe: tf,
            period: normalizedPeriod,
            market: "NUMBER",
            signalAllowed: x.signalAllowed === true,
            signalFilterReason: String(x.signalFilterReason || ""),
            number: predicted,
            actualNumber: actual,
            size: String(x.size || (predicted >= 5 ? "BIG" : "SMALL")).toUpperCase(),
            actualSize: String(x.actualSize || wingoActualSize(actual)).trim().toUpperCase(),
            colour: String(x.colour || "").trim().toUpperCase(),
            actualColour: String(x.actualColour || wingoActualColour(actual)).trim().toUpperCase(),
            model: String(x.model || "unknown").replace(/history-v[78]-/g, ""),
            top3Numbers: top3
        };

        const index = rows.findIndex(r => {
            if (!r || r.timeframe !== tf ||
                !/^\d+$/.test(String(r.period))) return false;

            try {
                return BigInt(String(r.period)).toString() === item.period;
            } catch (_) {
                return false;
            }
        });

        if (index >= 0) {
            const previous = rows[index];

            // Keep settlement outcomes immutable; fill only derived metadata
            // that older Worker versions omitted from otherwise valid rows.
            if (Number(previous.actualNumber) !== item.actualNumber ||
                Number(previous.number) !== item.number) {
                console.warn(
                    "Conflicting performance result preserved; overwrite skipped:",
                    tf,
                    item.period
                );
                continue;
            }
            if (!previous.market && item.market) {
                previous.market = item.market;
                changed = true;
            }
            if (previous.signalAllowed === undefined) {
                previous.signalAllowed = item.signalAllowed;
                previous.signalFilterReason = item.signalFilterReason;
                changed = true;
            }
            if (!String(previous.actualSize || "").trim() && item.actualSize) {
                previous.actualSize = item.actualSize;
                changed = true;
            }
            if (!String(previous.actualColour || "").trim() && item.actualColour) {
                previous.actualColour = item.actualColour;
                changed = true;
            }
            if (!String(previous.size || "").trim() && item.size) {
                previous.size = item.size;
                changed = true;
            }
            if (!String(previous.colour || "").trim() && item.colour) {
                previous.colour = item.colour;
                changed = true;
            }
            continue;
        }

        rows.push(item);
        changed = true;
    }

    let _cacheSaveSucceeded = true;

    if (changed) {
        // Keep an independent 2,000-row history for each timeframe.
        const otherTimeframes = rows.filter(
            r => !r || r.timeframe !== tf
        );
        const currentTimeframeRows = rows.filter(
            r => r && r.timeframe === tf
        );
        rows = [
            ...otherTimeframes,
            ...currentTimeframeRows.slice(-2000)
        ];
        const serialized = JSON.stringify(rows);

        try {
            localStorage.setItem(key, serialized);

            if (localStorage.getItem(key) !== serialized) {
                throw new Error("Performance history read-back verification failed");
            }
        } catch (error) {
            _cacheSaveSucceeded = false;

            // Restore the previous value if verification or saving fails.
            try {
                if (originalRaw === null) {
                    localStorage.removeItem(key);
                } else {
                    localStorage.setItem(key, originalRaw);
                }
            } catch (restoreError) {
                console.error(
                    "Performance history restoration failed:",
                    restoreError
                );
            }

            console.warn(
                "Wingo performance save failed; previous data restoration attempted:",
                error
            );
        }
    }

    // Cache only after a successful read and, when needed, verified save.
    if (!changed || _cacheSaveSucceeded) {
        window.__rwpCacheKey[tf] = _k;
    try { refreshQuickSignalSummary(); } catch (_) {}
    }
}

function refreshQuickSignalSummary() {
    try {
        const el = document.getElementById("simpleActionLine");
        if (!el) return;

        const tf = (typeof globalState !== "undefined" && (globalState.activeTimeframe || globalState.timeframe)) || "30s";
        const perModel = (window.__wingoPerModelNext && window.__wingoPerModelNext[tf]) || window.__wingoLastPerModelNext || {};
        const primary = perModel.ensemble || perModel.strategy84 || perModel.markov2 || perModel.ngram || perModel.recency || perModel.frequency;
        if (!primary) return;

        const num = Number(primary.number ?? primary.digit);
        const size = primary.size || (!Number.isNaN(num) ? (num >= 5 ? "BIG" : "SMALL") : "--");
        const colour = primary.colour || primary.color || (!Number.isNaN(num) ? ([0, 2, 4, 6, 8].includes(num) ? "RED" : "GREEN") : "--");

        let hitText = "";
        const perfStore = window.__wingoPerfByTf && window.__wingoPerfByTf[tf];
        const rows = Array.isArray(perfStore)
            ? perfStore
            : (Array.isArray(perfStore && perfStore.rows) ? perfStore.rows : []);

        const settled = rows
            .filter(r => r && (r.pass !== undefined || r.hit !== undefined || r.won !== undefined || r.result !== undefined))
            .slice(-20);

        if (settled.length > 0) {
            let wins = 0;
            for (const r of settled) {
                const ok = Boolean(
                    r.pass === true ||
                    r.hit === true ||
                    r.won === true ||
                    String(r.result || r.status || "").toUpperCase() === "PASS" ||
                    String(r.result || r.status || "").toUpperCase() === "WIN"
                );
                if (ok) wins++;
            }
            const pct = Math.round((wins / settled.length) * 100);
            hitText = ` · Last ${settled.length}: ${wins}/${settled.length} (${pct}%)`;
        }

        el.textContent = "Action: " + size + " · " + colour + hitText;
    } catch (_) {}
}

function summarizeWingoPerformanceRows(items) {
    const digitOf = value => {
        if (value === null || value === undefined || String(value).trim() === "") return null;
        const text = String(value).trim();
        return /^\d$/.test(text) ? Number(text) : null;
    };
    const byPeriod = new Map();
    const conflicts = new Set();
    for (const item of Array.isArray(items) ? items : []) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        if (item.market && String(item.market).toUpperCase() !== "NUMBER") continue;
        const rawPeriod = String(item.period ?? "");
        if (!/^\d+$/.test(rawPeriod)) continue;
        const predicted = digitOf(item.number);
        const actual = digitOf(item.actualNumber);
        const status = String(item.status || "").toUpperCase();
        if (predicted === null || actual === null || !["MATCH", "MISS"].includes(status)) continue;
        if ((actual === predicted ? "MATCH" : "MISS") !== status) continue;
        const period = BigInt(rawPeriod).toString();
        if (conflicts.has(period)) continue;
        const validated = item.market === "NUMBER" && item.signalAllowed === true;
        const top3 = Array.isArray(item.top3Numbers)
            ? item.top3Numbers.map(digitOf).filter(value => value !== null).slice(0, 3)
            : [];
        const row = { period, predicted, actual, status, validated, top3, model: String(item.model || "") };
        const previous = byPeriod.get(period);
        if (!previous) { byPeriod.set(period, row); continue; }
        const same = previous.predicted === row.predicted &&
            previous.actual === row.actual && previous.status === row.status &&
            previous.validated === row.validated && previous.model === row.model &&
            JSON.stringify(previous.top3) === JSON.stringify(row.top3);
        if (!same) { byPeriod.delete(period); conflicts.add(period); }
    }
    const rows = [...byPeriod.values()];
    const validated = rows.filter(row => row.validated);
    const research = rows.filter(row => !row.validated);
    const wins = list => list.filter(row => row.predicted === row.actual).length;
    const losses = list => list.filter(row => row.predicted !== row.actual).length;
    const validatedWins = wins(validated), validatedLosses = losses(validated);
    const researchWins = wins(research), researchLosses = losses(research);
    const settled = validatedWins + validatedLosses;
    const researchSettled = researchWins + researchLosses;
    const top3Items = validated.filter(row => row.top3.length > 0);
    const top3Pass = top3Items.filter(row => row.top3.includes(row.actual)).length;
    const rate = (n, d) => d ? (n / d * 100).toFixed(1) + "%" : "—";
    return [
        "VALIDATED NUMBER LEDGER WIN " + validatedWins + " · LOSS " + validatedLosses,
        "NUMBER LEDGER SETTLED (VALIDATED) " + settled + " · WIN RATE " + rate(validatedWins, settled),
        "Validated calls: " + validated.length,
        "NUMBER exact PASS " + validatedWins + " · FAIL " + validatedLosses + " · " + rate(validatedWins, settled),
        "Top-3 PASS " + top3Pass + " · FAIL " + (top3Items.length - top3Pass) + " · " +
            rate(top3Pass, top3Items.length) + " (" + top3Items.length + " checked)",
        "RESEARCH ONLY · NOT SIGNAL-APPROVED: " + researchSettled + " settled · WIN " +
            researchWins + " · LOSS " + researchLosses + " · " + rate(researchWins, researchSettled),
        "Conflicting duplicate periods excluded: " + conflicts.size
    ];
}

function renderWingoPerformanceDashboard() {
    const source = document.getElementById("detectedPattern");
    if (!source) return;

    let panel = document.getElementById("wingoPerformanceDashboard");
    if (!panel) {
        panel = document.createElement("section");
        panel.id = "wingoPerformanceDashboard";
        panel.style.cssText =
            "margin-top:14px;padding:16px;border:1px solid rgba(51,65,85,0.75);" +
            "border-radius:16px;background:linear-gradient(145deg,rgba(15,23,42,0.92),rgba(2,6,23,0.96));" +
            "color:#cbd5e1;font-size:12px;line-height:1.7;box-shadow:0 10px 30px -10px rgba(0,0,0,0.65);";
        source.insertAdjacentElement("afterend", panel);
    }

    let rows = [];
    try {
        rows = JSON.parse(localStorage.getItem("wingo_performance_history_v1") || "[]");
        if (!Array.isArray(rows)) rows = [];
    } catch (error) {
        panel.textContent =
            "Performance history could not be read. " +
            "Original saved data has been preserved. " +
            "Check the recovery backup before attempting any reset.";
        console.warn("Performance dashboard read failed:", error);
        return;
    }

    const summarize = items => summarizeWingoPerformanceRows(items);

    const lines = ["LIVE PREDICTION PERFORMANCE"];

    const activeTf = globalState.activeTimeframe === "1m" ? "1m" : "30s";
    for (const tf of [activeTf]) {
        const group = rows.filter(x => x && x.timeframe === tf);
        lines.push("");
        lines.push(tf.toUpperCase());
        lines.push(...summarize(group));

        const nextByModel = (window.__wingoPerModelNext && window.__wingoPerModelNext[tf]) || {};
        const models = [...new Set(["frequency", "recency", "ngram", "transition", ...Object.keys(nextByModel)])];
        const liveFeedReady = Boolean(
            window.__wingoLiveFeedOkByTimeframe &&
            window.__wingoLiveFeedOkByTimeframe[tf] === true &&
            Array.isArray(latestLiveWingoRecordsByTimeframe[tf]) &&
            latestLiveWingoRecordsByTimeframe[tf].length
        );
        for (const model of models) {
            const modelRows = group.filter(x => (x.model || "unknown") === model);
            // Empty model panels add noise and imply a measured result where none exists.
            if (!modelRows.length) continue;
            lines.push("");
            lines.push("MODEL · " + model.toUpperCase());
            lines.push(...summarize(modelRows));
            const np = liveFeedReady ? nextByModel[model] : null;
            if (np) {
                lines.push("Next Prediction: " + np.size + " · #" + np.number + " (" + np.colour + ") · Top-3: " + np.top3.join(", "));
            }
        }
    }

    lines.push("");
    lines.push("Saved actual evaluations: " + rows.length + " · Maximum 2,000 per timeframe");
    lines.push("Top-3 accuracy uses only records with saved Top-3 predictions.");
    lines.push("Historical performance is not a guarantee of future results.");

    // READ-ONLY STORAGE DIAGNOSTICS: never writes or modifies saved records.
    let lockedStore = {};
    let lockedReadStatus = "OK";
    try {
        const lockedRaw = localStorage.getItem(WINGO_LOCKED_PREDICTIONS_KEY);
        lockedStore = lockedRaw ? JSON.parse(lockedRaw) : {};
        if (!lockedStore || typeof lockedStore !== "object" ||
            Array.isArray(lockedStore)) {
            throw new Error("Invalid locked prediction storage shape");
        }
    } catch (error) {
        lockedReadStatus = "ERROR";
        console.warn("Read-only locked ledger diagnostic failed:", error);
    }

    lines.push("");
    lines.push("READ-ONLY STORAGE DIAGNOSTICS");
    lines.push("Locked ledger read: " + lockedReadStatus);

    for (const tf of ["30s", "1m"]) {
        const locked = Array.isArray(lockedStore[tf])
            ? lockedStore[tf] : [];
        const count = status => locked.filter(x =>
            x && String(x.status || "").toUpperCase() === status
        ).length;
        const evaluated = rows.filter(x => x && x.timeframe === tf).length;

        const cloud = window.__wingoPredictionCloudStatus &&
            window.__wingoPredictionCloudStatus[tf];
        let cloudSummary = "cloud sync pending";
        if (cloud && typeof cloud === "object") {
            cloudSummary = cloud.ok
                ? "authoritative · locked=" + String(cloud.locked ?? "—") +
                    " · performance=" + String(cloud.performance ?? "—") +
                    " · accepted=" + String(cloud.lockedWritten ?? "—")
                : "unavailable" + (cloud.error ? " · " + String(cloud.error) : "");
        }

        lines.push(
            tf.toUpperCase() +
            " · locked=" + locked.length +
            " · MATCH=" + count("MATCH") +
            " · MISS=" + count("MISS") +
            " · EXPIRED=" + count("EXPIRED")
        );
        lines.push(tf.toUpperCase() + " · performance rows=" + evaluated);
        lines.push(tf.toUpperCase() + " · cloud: " + cloudSummary);
    }

    panel.innerHTML = lines.map(line => {
        const safe = escapeHtml(line);
        if (!line) return '<div class="h-2"></div>';
        if (line === "LIVE PREDICTION PERFORMANCE" || line === "READ-ONLY STORAGE DIAGNOSTICS") {
            return `<div class="text-xs font-extrabold tracking-wide text-cyan-300 border-b border-slate-800 pb-1.5 mb-1">${safe}</div>`;
        }
        if (line === "30S" || line === "1M" || line.startsWith("MODEL · ")) {
            return `<div class="text-[11px] font-bold text-emerald-300 mt-1">${safe}</div>`;
        }
        if (line.startsWith("Next Prediction:")) {
            return `<div class="inline-block mt-1 mb-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-[11px] font-bold text-cyan-200">${safe}</div>`;
        }
        return `<div class="text-[11px] text-slate-300">${safe}</div>`;
    }).join("");
}


// WINGO_PREDICTION_FIREBASE_SYNC_V1
// Preserve local prediction history and merge it with Firebase per timeframe.
async function syncWingoPredictionCloudInternal(tf) {
    if (!["30s", "1m"].includes(tf)) {
        return { ok: false, error: "Invalid timeframe" };
    }

    const lockedKey = WINGO_LOCKED_PREDICTIONS_KEY;
    const performanceKey = "wingo_performance_history_v1";
    const root = FIREBASE_DATABASE_URL +
        "/universal-game-analyzer/predictions/";

    const readLocal = (key, fallback) => {
        try {
            const value = JSON.parse(localStorage.getItem(key) || "null");
            return value == null ? fallback : value;
        } catch (error) {
            console.warn("Prediction local read failed:", key, error);
            return fallback;
        }
    };

    const normalizeRows = data => {
        if (Array.isArray(data)) return data;
        if (data && typeof data === "object")
            return Object.values(data);
        return [];
    };

    const readCloudSnapshot = async () => {
        // All browser cloud traffic goes through the same-origin-locked Worker.
        // Firebase credentials/URLs stay server-side and the Worker retries reads.
        const response = await fetchWithRetry(
            WINGO_HISTORY_URL + "/predictions/snapshot?game=" + encodeURIComponent(tf),
            { cache: "no-store" }, 15000, 3
        );
        if (!response.ok)
            throw new Error("Cloud snapshot HTTP " + response.status);
        const snapshot = await response.json();
        if (!snapshot || snapshot.ok !== true)
            throw new Error(snapshot && snapshot.error || "Cloud snapshot unavailable");
        return [
            normalizeRows(snapshot.legacyLocked),
            normalizeRows(snapshot.indexedLocked),
            normalizeRows(snapshot.bigSmallLocked),
            normalizeRows(snapshot.legacyPerformance),
            normalizeRows(snapshot.indexedPerformance)
        ];
    };

    const mergeRows = (remote, local, performance = false) => {
        const map = new Map();

        for (const item of [...remote, ...local]) {
            if (!item || !/^\d+$/.test(String(item.period))) continue;

            const key = String(item.market || "NUMBER").toUpperCase() + "|" + String(item.period);
            const old = map.get(key);

            if (!old) {
                map.set(key, item);
                continue;
            }

            if (performance) {
                // Existing remote values remain authoritative;
                // local records may only supply missing metadata.
                map.set(key, { ...item, ...old });
                continue;
            }

            const isFinal = status =>
                ["MATCH", "MISS", "EXPIRED"].includes(status);

            const oldDone = isFinal(old.status);
            const newDone = isFinal(item.status);

            // A settled prediction is immutable. Never replace it with
            // another settled record or revert it to PENDING.
            if (oldDone) continue;

            // Only the legitimate PENDING -> final transition is allowed.
            if (newDone) {
                map.set(key, item);
                continue;
            }

            const oldTime = Date.parse(
                old.evaluatedAt || old.createdAt || ""
            ) || 0;
            const newTime = Date.parse(
                item.evaluatedAt || item.createdAt || ""
            ) || 0;

            if (newTime >= oldTime)
                map.set(key, { ...old, ...item });
        }

        const sorted = [...map.values()]
            .filter(item => item && /^\d+$/.test(String(item.period ?? "")))
            .sort((a, b) => {
                const x = BigInt(a.period);
                const y = BigInt(b.period);
                return x < y ? -1 : x > y ? 1 : 0;
            });

        if (performance) return sorted.slice(-2000);

        const pending = sorted.filter(
            item => item.status === "PENDING"
        );
        const evaluated = sorted.filter(
            item => ["MATCH", "MISS", "EXPIRED"].includes(item.status)
        ).slice(-500);

        return [...pending, ...evaluated].sort((a, b) => {
            const x = BigInt(a.period);
            const y = BigInt(b.period);
            return x < y ? -1 : x > y ? 1 : 0;
        });
    };

    try {
        const localLockedStore = readLocal(lockedKey, {});
        const localLocked = Array.isArray(localLockedStore[tf])
            ? localLockedStore[tf] : [];

        const allLocalPerformance = readLocal(performanceKey, []);
        const localPerformance = Array.isArray(allLocalPerformance)
            ? allLocalPerformance.filter(
                x => x && x.timeframe === tf
            )
            : [];

        const [
            legacyLocked, indexedLocked, remoteBsLocked,
            legacyPerformance, indexedPerformance
        ] = await readCloudSnapshot();

        const locked = mergeRows(
            [...legacyLocked, ...indexedLocked, ...remoteBsLocked],
            localLocked
        );

        // Recover evaluated performance from the authoritative locked ledger.
        // This repairs missing local performance entries without changing results.
        const lockedPerformance = locked
            .filter(item => {
                if (String(item && item.market || "NUMBER").toUpperCase() !== "NUMBER") return false;
                const number = Number(item && item.number);
                const actual = Number(
                    item && (item.actualNumber ??
                        (item.settlementRecord && item.settlementRecord.number))
                );
                return item &&
                    ["MATCH", "MISS"].includes(String(item.status).toUpperCase()) &&
                    /^\d+$/.test(String(item.period ?? "")) &&
                    item.number !== null && item.number !== "" &&
                    Number.isInteger(number) && number >= 0 && number <= 9 &&
                    Number.isInteger(actual) && actual >= 0 && actual <= 9;
            })
            .map(item => ({
                timeframe: tf,
                period: String(item.period),
                market: item.market || "NUMBER",
                signalAllowed: item.signalAllowed === true,
                signalFilterReason: String(item.signalFilterReason || ""),
                number: Number(item.number),
                actualNumber: Number(
                    item.actualNumber ??
                    (item.settlementRecord && item.settlementRecord.number)
                ),
                status: String(item.status).toUpperCase(),
                size: String(
                    item.size || (Number(item.number) >= 5 ? "BIG" : "SMALL")
                ).toUpperCase(),
                actualSize: String(
                    item.actualSize ||
                    (item.settlementRecord && item.settlementRecord.size) ||
                    wingoActualSize(item.actualNumber)
                ).trim().toUpperCase(),
                colour: String(item.colour || "").trim().toUpperCase(),
                actualColour: String(
                    item.actualColour ||
                    (item.settlementRecord && item.settlementRecord.colour) ||
                    wingoActualColour(item.actualNumber)
                ).trim().toUpperCase(),
                model: String(item.model || "unknown")
                    .replace(/history-v[78]-/g, ""),
                top3Numbers: Array.isArray(item.top3Numbers)
                    ? item.top3Numbers.map(Number)
                        .filter(n => Number.isInteger(n) && n >= 0 && n <= 9)
                        .slice(0, 3)
                    : []
            }));

        // Merge recovered locked evaluations first; existing cloud/local
        // performance entries take precedence and retain richer metadata.
        // Firebase timeframe paths are authoritative: older rows may not
        // contain their own timeframe field, which the dashboard requires.
        const normalizePerformanceRows = rows => rows
            .filter(item => item && typeof item === "object")
            .map(item => ({ ...item, timeframe: tf }));

        const performance = mergeRows(
            [
                ...lockedPerformance,
                ...normalizePerformanceRows(legacyPerformance),
                ...normalizePerformanceRows(indexedPerformance)
            ],
            localPerformance,
            true
        );

        // Worker validates candidates against authoritative cloud history and
        // performs ETag-protected Firebase writes. Browser never writes Firebase.
        const cloudKnownPeriods = new Set(
            [...legacyLocked, ...indexedLocked]
                .filter(item => item && /^\d+$/.test(String(item.period ?? "")))
                .map(item => BigInt(String(item.period)).toString())
        );
        const cloudKnownBsPeriods = new Set(remoteBsLocked
            .filter(item => item && /^\d+$/.test(String(item.period ?? "")))
            .map(item => BigInt(String(item.period)).toString()));
        const cloudCandidates = locked
            .filter(item => String(item.market || "NUMBER").toUpperCase() === "NUMBER")
            .filter(item => {
                if (!item || !/^\d+$/.test(String(item.period ?? ""))) return false;
                return !cloudKnownPeriods.has(BigInt(String(item.period)).toString());
            })
            .map(item => ({
                period: String(item.period),
                number: item.number,
                status: item.status,
                market: item.market || "NUMBER",
                signalAllowed: item.signalAllowed === true,
                experimental: item.experimental === true,
                model: String(item.model || ""),
                validationScore: item.validationScore,
                sampleSize: item.sampleSize,
                actualNumber: item.actualNumber,
                top3Numbers: Array.isArray(item.top3Numbers) ? item.top3Numbers.slice(0, 3) : [],
                createdAt: item.createdAt,
                evaluatedAt: item.evaluatedAt
            }));
        const cloudBsCandidates = locked
            .filter(item => String(item.market || "").toUpperCase() === "BIG_SMALL")
            .filter(item => item && /^\d+$/.test(String(item.period ?? "")) &&
                !cloudKnownBsPeriods.has(BigInt(String(item.period)).toString()))
            .map(item => ({
                period: String(item.period), number: item.number, size: item.size,
                status: item.status, market: "BIG_SMALL", experimental: item.experimental === true,
                model: String(item.model || ""), validationScore: item.validationScore,
                sampleSize: item.sampleSize, actualNumber: item.actualNumber,
                createdAt: item.createdAt, evaluatedAt: item.evaluatedAt
            }));
        let pushResult = {
            lockedAccepted: 0, bigSmallAccepted: 0, performanceVerified: 0,
            latestPeriod: null, nextPeriod: null
        };
        if (cloudCandidates.length || cloudBsCandidates.length) {
            const pushResponse = await fetchWithRetry(
                WINGO_HISTORY_URL + "/predictions/sync?game=" + encodeURIComponent(tf),
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ locked: cloudCandidates, lockedBS: cloudBsCandidates })
                },
                15000, 3
            );
            pushResult = await pushResponse.json().catch(() => ({}));
            if (!pushResponse.ok || pushResult.ok !== true)
                throw new Error(pushResult.error || "Cloud prediction sync HTTP " + pushResponse.status);
        }

        // Re-read after writes only. With no new candidates, reuse the fresh
        // no-store cloud snapshot already fetched above.
        const cloudSnapshot = (cloudCandidates.length || cloudBsCandidates.length)
            ? await readCloudSnapshot()
            : [legacyLocked, indexedLocked, remoteBsLocked, legacyPerformance, indexedPerformance];
        const [cloudLegacyLocked, cloudIndexedLocked, cloudBsLocked, cloudLegacyPerformance, cloudIndexedPerformance] =
            cloudSnapshot;
        const cloudLocked = mergeRows(
            [...cloudLegacyLocked, ...cloudIndexedLocked, ...cloudBsLocked], [], false
        );
        const cloudLockedPerformance = cloudLocked
            .filter(item => String(item.market || "NUMBER").toUpperCase() === "NUMBER" &&
                ["MATCH", "MISS"].includes(String(item.status || "").toUpperCase()))
            .map(item => ({
                timeframe: tf, period: String(item.period),
                market: item.market || "NUMBER",
                number: Number(item.number),
                actualNumber: Number(item.actualNumber ??
                    (item.settlementRecord && item.settlementRecord.number)),
                status: String(item.status).toUpperCase(),
                size: String(item.size || "").toUpperCase(),
                actualSize: String(item.actualSize || "").toUpperCase(),
                colour: String(item.colour || "").toUpperCase(),
                actualColour: String(item.actualColour || "").toUpperCase(),
                model: String(item.model || "unknown"),
                top3Numbers: Array.isArray(item.top3Numbers) ? item.top3Numbers : []
            }));
        const cloudPerformance = mergeRows([
            ...cloudLockedPerformance,
            ...cloudLegacyPerformance.map(item => ({ ...item, timeframe: tf })),
            ...cloudIndexedPerformance.map(item => ({ ...item, timeframe: tf }))
        ], [], true);
        // Keep local-only rows until the cloud has accepted them. A remote
        // snapshot must never erase a locally saved pending prediction.
        const retainedLocked = mergeRows(cloudLocked, locked, false);
        const retainedPerformance = mergeRows(cloudPerformance, performance, true);
        try {
            localLockedStore[tf] = retainedLocked;
            localStorage.setItem(lockedKey, JSON.stringify(localLockedStore));
            const otherTimeframes = Array.isArray(allLocalPerformance)
                ? allLocalPerformance.filter(x => x && x.timeframe !== tf) : [];
            localStorage.setItem(
                performanceKey,
                JSON.stringify([...otherTimeframes, ...retainedPerformance])
            );
        } catch (storageError) {
            console.warn("Local prediction cache write skipped:", storageError);
        }
        // Cloud rows are now merged into localStorage; import only verifiable
        // legacy model records into IndexedDB without relabelling them as strategies.
        if (window.WingoStrategyHistory &&
            typeof window.WingoStrategyHistory.migrateLegacyFromLocalStorage === "function") {
            try { await window.WingoStrategyHistory.migrateLegacyFromLocalStorage(); }
            catch (migrationError) { console.warn("Cloud history migration deferred:", migrationError); }
        }
        const result = {
            ok: true, local: false, timeframe: tf,
            locked: cloudLocked.length, performance: cloudPerformance.length,
            lockedWritten: Number(pushResult.lockedAccepted) || 0,
            bigSmallWritten: Number(pushResult.bigSmallAccepted) || 0,
            performanceWritten: Number(pushResult.performanceVerified) || 0,
            cloudLatestPeriod: pushResult.latestPeriod || null,
            cloudNextPeriod: pushResult.nextPeriod || null
        };

        window.__wingoPredictionCloudStatus =
            window.__wingoPredictionCloudStatus || {};
        window.__wingoPredictionCloudStatus[tf] = result;
        window.__wingoPredictionRetryCount = window.__wingoPredictionRetryCount || {};
        window.__wingoPredictionRetryCount[tf] = 0;
        window.__wingoPredictionRetryTimers = window.__wingoPredictionRetryTimers || {};
        if (window.__wingoPredictionRetryTimers[tf]) {
            clearTimeout(window.__wingoPredictionRetryTimers[tf]);
            delete window.__wingoPredictionRetryTimers[tf];
        }

        if (typeof setIntegrationStatus === "function" && globalState.activeTimeframe === tf) {
            setIntegrationStatus("firebaseStatus",
                "CLOUD AUTHORITATIVE · " + tf.toUpperCase() + " · " +
                result.locked + " locked · " + result.performance + " evaluated", true);
        }
        console.info("Prediction cloud sync verified:", result);
        return result;

    } catch (error) {
        if (typeof setIntegrationStatus === "function" && globalState.activeTimeframe === tf) {
            setIntegrationStatus("firebaseStatus",
                "Cloud sync issue · " + String(error && error.message || error).slice(0, 110), false);
        }
        const result = {
            ok: false,
            timeframe: tf,
            error: String(error && error.message || error)
        };

        window.__wingoPredictionCloudStatus =
            window.__wingoPredictionCloudStatus || {};
        window.__wingoPredictionCloudStatus[tf] = result;
        // Keep failed cloud writes queued in the local ledger and retry with
        // capped backoff; never discard a prediction on transient network errors.
        window.__wingoPredictionRetryCount = window.__wingoPredictionRetryCount || {};
        window.__wingoPredictionRetryTimers = window.__wingoPredictionRetryTimers || {};
        const retryCount = Math.min(6, (window.__wingoPredictionRetryCount[tf] || 0) + 1);
        window.__wingoPredictionRetryCount[tf] = retryCount;
        if (!window.__wingoPredictionRetryTimers[tf]) {
            const delay = Math.min(60000, 3000 * Math.pow(2, retryCount - 1));
            window.__wingoPredictionRetryTimers[tf] = setTimeout(() => {
                delete window.__wingoPredictionRetryTimers[tf];
                syncWingoPredictionCloud(tf);
            }, delay);
        }

        console.error("Prediction cloud sync failed:", result);
        return result;
    }
}


function syncWingoPredictionCloud(tf) {
    // Startup restore and live refresh can overlap; share one in-flight sync
    // per timeframe so ETag writes cannot race each other.
    window.__wingoPredictionSyncPromises = window.__wingoPredictionSyncPromises || {};
    if (window.__wingoPredictionSyncPromises[tf])
        return window.__wingoPredictionSyncPromises[tf];
    const pending = syncWingoPredictionCloudInternal(tf).finally(() => {
        if (window.__wingoPredictionSyncPromises[tf] === pending)
            delete window.__wingoPredictionSyncPromises[tf];
    });
    window.__wingoPredictionSyncPromises[tf] = pending;
    return pending;
}

function selectWingoSizePredictionModel(records) {
    // Independent binary BIG/SMALL model. It trains only on historical size
    // outcomes and never reads the exact-number model's predictions or scores.
    const byPeriod = new Map();
    const conflicts = new Set();
    for (const record of Array.isArray(records) ? records : []) {
        if (!record || !/^\d+$/.test(String(record.period ?? ""))) continue;
        const size = String(record.size || "").trim().toUpperCase();
        if (!["BIG", "SMALL"].includes(size)) continue;
        const period = BigInt(String(record.period)).toString();
        if (conflicts.has(period)) continue;
        const old = byPeriod.get(period);
        if (old && old !== size) {
            byPeriod.delete(period);
            conflicts.add(period);
        } else if (!old) byPeriod.set(period, size);
    }
    const series = [...byPeriod.entries()]
        .sort((a, b) => BigInt(a[0]) < BigInt(b[0]) ? -1 : 1)
        .map(([, size]) => size);
    const methods = ["frequency", "recency", "transition", "markov2"];
    const predict = (history, method) => {
        if (!history.length) return "BIG";
        const scores = { BIG: 0, SMALL: 0 };
        if (method === "frequency") {
            history.slice(-40).forEach(size => { scores[size]++; });
        } else if (method === "recency") {
            history.slice(-20).forEach((size, i, rows) => {
                scores[size] += Math.pow(0.82, rows.length - 1 - i);
            });
        } else if (method === "transition") {
            const last = history[history.length - 1];
            for (let i = 0; i < history.length - 1; i++) {
                if (history[i] === last) scores[history[i + 1]]++;
            }
            if (!scores.BIG && !scores.SMALL) {
                history.slice(-20).forEach(size => { scores[size]++; });
            }
        } else {
            const a = history[history.length - 1];
            const b = history.length > 1 ? history[history.length - 2] : null;
            for (let i = 0; i < history.length - 2; i++) {
                if (history[i] === b && history[i + 1] === a) scores[history[i + 2]]++;
            }
            if (!scores.BIG && !scores.SMALL) {
                history.slice(-20).forEach(size => { scores[size]++; });
            }
        }
        if (scores.BIG === scores.SMALL) return history[history.length - 1];
        return scores.BIG > scores.SMALL ? "BIG" : "SMALL";
    };
    const split = Math.max(30, Math.floor(series.length * 0.8));
    const training = {};
    const validation = {};
    for (const method of methods) {
        let trainWins = 0, trainTests = 0, validWins = 0, validTests = 0;
        for (let i = 30; i < split; i++) {
            trainTests++;
            if (predict(series.slice(0, i), method) === series[i]) trainWins++;
        }
        for (let i = split; i < series.length; i++) {
            validTests++;
            if (predict(series.slice(0, i), method) === series[i]) validWins++;
        }
        training[method] = { wins: trainWins, tested: trainTests,
            accuracy: trainTests ? trainWins / trainTests * 100 : 50 };
        validation[method] = { wins: validWins, tested: validTests,
            accuracy: validTests ? validWins / validTests * 100 : 50 };
    }
    const selected = methods.sort((a, b) =>
        training[b].accuracy - training[a].accuracy ||
        training[b].tested - training[a].tested
    )[0] || "frequency";
    const result = validation[selected];
    const score = result.accuracy;
    return {
        size: predict(series, selected),
        method: selected,
        tested: result.tested,
        validationScore: score,
        trainingAccuracy: training[selected].accuracy,
        signalAllowed: result.tested >= 50 && score >= 60,
        signalFilterReason: result.tested < 50
            ? "WAIT: fewer than 50 independent BIG/SMALL validation tests"
            : score < 60
                ? "WAIT: independent BIG/SMALL validation below threshold"
                : "Experimental historical estimate only; no proven predictive edge"
    };
}

function getLockedWingoPrediction(tf, records, liveRecords) {
    let store = {};
    let storedRaw = null;
    let storageReadFailed = false;

    try {
        storedRaw = localStorage.getItem(WINGO_LOCKED_PREDICTIONS_KEY);
        store = storedRaw ? JSON.parse(storedRaw) : {};

        if (!store || typeof store !== "object" || Array.isArray(store)) {
            throw new Error("Prediction storage root is invalid");
        }
    } catch (error) {
        storageReadFailed = true;

        try {
            const recoveryKey =
                WINGO_LOCKED_PREDICTIONS_KEY + "_recovery_backup";

            if (storedRaw !== null &&
                localStorage.getItem(recoveryKey) === null) {
                localStorage.setItem(recoveryKey, storedRaw);
            }
        } catch (backupError) {
            console.warn("Prediction recovery backup failed:", backupError);
        }

        console.warn(
            "Prediction storage read failed; original data preserved:",
            error
        );
    }

    if (storageReadFailed) {
        return {
            prediction: null,
            lastEvaluated: null,
            history: []
        };
    }

    // Recover safely from an invalid prediction storage root.
    if (!store || typeof store !== "object" || Array.isArray(store)) {
        store = {};
    }

    const rawList = Array.isArray(store[tf]) ? store[tf] : [];

    // Preserve the original store before removing malformed entries.
    const allowedStatuses = new Set([
        "PENDING", "MATCH", "MISS", "EXPIRED"
    ]);

    const list = rawList.filter(item =>
        item && typeof item === "object" &&
        /^\d+$/.test(String(item.period)) &&
        Number.isInteger(item.number) && item.number >= 0 && item.number <= 9 &&
        allowedStatuses.has(item.status) &&
        ["NUMBER", "BIG_SMALL"].includes(String(item.market || "NUMBER").toUpperCase())
    );

    let changed = list.length !== rawList.length;

    if (changed) {
        try {
            const recoveryKey =
                WINGO_LOCKED_PREDICTIONS_KEY + "_recovery_backup";

            if (storedRaw !== null &&
                localStorage.getItem(recoveryKey) === null) {
                localStorage.setItem(recoveryKey, storedRaw);
            }
        } catch (backupError) {
            console.warn("Malformed prediction backup failed:", backupError);
        }
    }

    // Flag malformed evaluated records without deleting audit evidence.
    for (const item of list) {
        if (item.status !== "MATCH" && item.status !== "MISS") continue;

        const recoveredActual = wingoActualNumber(
            item.actualNumber ??
            (item.settlementRecord && item.settlementRecord.number)
        );
        if (recoveredActual !== null) {
            if (item.actualNumber !== recoveredActual) {
                item.actualNumber = recoveredActual;
                changed = true;
            }
            if (!String(item.actualSize || "").trim()) {
                item.actualSize = wingoActualSize(recoveredActual);
                changed = true;
            }
            if (!String(item.actualColour || "").trim()) {
                item.actualColour = wingoActualColour(recoveredActual);
                changed = true;
            }
            if (!item.evaluatedAt && Number.isFinite(Date.parse(item.settlementVerifiedAt || ""))) {
                item.evaluatedAt = item.settlementVerifiedAt;
                changed = true;
            }
        }

        if (String(item.market || "NUMBER").toUpperCase() === "BIG_SMALL") continue;
        const expectedSize = wingoActualSize(item.actualNumber);
        const actualSize = String(item.actualSize || "").trim().toUpperCase();
        const actualColour = String(item.actualColour || "").trim().toUpperCase();
        const validColours = item.actualNumber === 0 || item.actualNumber === 5
            ? ["VIOLET", "RED/VIOLET", "GREEN/VIOLET"]
            : [item.actualNumber % 2 === 0 ? "RED" : "GREEN"];

        const expectedStatus = item.actualNumber === item.number ? "MATCH" : "MISS";
        const validAudit = Number.isInteger(item.actualNumber) &&
            item.actualNumber >= 0 && item.actualNumber <= 9 &&
            Number.isInteger(item.number) && item.number >= 0 && item.number <= 9 &&
            item.status === expectedStatus &&
            actualSize === expectedSize &&
            validColours.includes(actualColour) &&
            typeof item.evaluatedAt === "string" &&
            Number.isFinite(Date.parse(item.evaluatedAt));

        if (!validAudit && item.auditWarning !== "INCOMPLETE_SETTLEMENT_METADATA") {
            item.auditWarning = "INCOMPLETE_SETTLEMENT_METADATA";
            changed = true;
        }
    }

    // Deduplicate stored predictions by normalized period and status.
    // Keep the newest occurrence and preserve all distinct audit statuses.
    const seenPredictionKeys = new Set();
    const deduplicated = [];
    for (let i = list.length - 1; i >= 0; i--) {
        const item = list[i];
        let key;
        try {
            key = String(item.market || "NUMBER").toUpperCase() + "|" + BigInt(item.period).toString() + "|" + item.status;
        } catch (_) {
            key = String(item.period) + "|" + item.status;
        }

        if (seenPredictionKeys.has(key)) {
            changed = true;
            continue;
        }
        seenPredictionKeys.add(key);
        deduplicated.push(item);
    }
    deduplicated.reverse();
    list.splice(0, list.length, ...deduplicated);

    const freshLive = Array.isArray(liveRecords) ? liveRecords : [];
    // Only valid live results may settle a pending prediction.
    // Reject conflicting actual results for the same period.
    const actualCandidates = new Map();

    freshLive.forEach(record => {
        if (!record ||
            !/^\d+$/.test(String(record.period)) ||
            !Number.isInteger(record.number) ||
            record.number < 0 ||
            record.number > 9) {
            return;
        }

        // Normalize numeric period IDs so leading zeros cannot hide conflicts.
        let key;
        try {
            key = BigInt(record.period).toString();
        } catch (_) {
            return;
        }

        if (!actualCandidates.has(key)) {
            actualCandidates.set(key, new Map());
        }
        actualCandidates.get(key).set(record.number, record);
    });

    const actualByPeriod = new Map();
    actualCandidates.forEach((recordsByNumber, period) => {
        if (recordsByNumber.size === 1) {
            // Preserve the complete source record, including size and color.
            actualByPeriod.set(
                period,
                recordsByNumber.values().next().value
            );
        } else {
            console.warn(
                "Conflicting live results; prediction settlement skipped:",
                period
            );
        }
    });

    let latestActualBigInt = 0n;
    for (const pk of actualByPeriod.keys()) {
        try { const b = BigInt(pk); if (b > latestActualBigInt) latestActualBigInt = b; } catch (_) {}
    }

    for (const item of list) {
        if (item.status !== "PENDING") continue;
        if (!/^\d+$/.test(String(item.period))) continue;

        // Direct lookup using the same canonical period key as the live map.
        let actual = null;
        try {
            actual = actualByPeriod.get(BigInt(item.period).toString()) || null;
        } catch (_) {
            continue;
        }

        if (!actual) {
            try {
                if (latestActualBigInt > 0n && latestActualBigInt - BigInt(item.period) > 50n) {
                    item.status = "EXPIRED";
                    item.evaluatedAt = new Date().toISOString();
                    changed = true;
                }
            } catch (_) {}
            continue;
        }

        // Revalidate the selected source record immediately before settlement.
        if (!/^\d+$/.test(String(actual.period)) ||
            !Number.isInteger(actual.number) || actual.number < 0 || actual.number > 9) {
            console.warn("Invalid settlement source record:", item.period);
            continue;
        }
        let actualPeriodKey;
        try {
            actualPeriodKey = BigInt(actual.period).toString();
        } catch (_) {
            continue;
        }
        if (actualPeriodKey !== BigInt(item.period).toString()) continue;

        if (String(item.market || "NUMBER").toUpperCase() === "BIG_SMALL") {
            const actualSize = wingoActualSize(actual.number);
            const predictedSize = String(item.size || "").trim().toUpperCase();
            if (!["BIG", "SMALL"].includes(predictedSize) ||
                (actual.size && String(actual.size).trim().toUpperCase() !== actualSize)) continue;
            if (item.actualNumber !== undefined || item.evaluatedAt) continue;
            item.settlementSource = "LIVE_WORKER";
            item.settlementRecord = { period: String(actual.period), number: actual.number,
                size: actualSize, colour: wingoActualColour(actual.number) };
            item.settlementVerifiedAt = new Date().toISOString();
            item.actualNumber = actual.number;
            item.actualSize = actualSize;
            item.actualColour = wingoActualColour(actual.number);
            item.status = predictedSize === actualSize ? "MATCH" : "MISS";
            item.evaluatedAt = new Date().toISOString();
            changed = true;
            continue;
        }

        // Validate source metadata before recording a settlement.
        const expectedSize = actual.number >= 5 ? "BIG" : "SMALL";
        const expectedColour = actual.number === 0 ? "RED/VIOLET" :
            actual.number === 5 ? "GREEN/VIOLET" :
            actual.number % 2 === 0 ? "RED" : "GREEN";

        const actualSizeValue = actual.size === undefined ||
            actual.size === null
            ? ""
            : String(actual.size).trim().toUpperCase();

        if (actualSizeValue && actualSizeValue !== expectedSize) {
            console.warn("Invalid actual size; settlement skipped:", item.period);
            continue;
        }
        const actualColourValue = actual.color === undefined ||
            actual.color === null
            ? ""
            : String(actual.color).trim().toUpperCase();

        const allowedColours = actual.number === 0
            ? ["RED", "VIOLET", "RED/VIOLET"]
            : actual.number === 5
                ? ["GREEN", "VIOLET", "GREEN/VIOLET"]
                : [expectedColour];

        if (actualColourValue &&
            !allowedColours.includes(actualColourValue)) {
            console.warn("Invalid actual color; settlement skipped:", item.period);
            continue;
        }

        // Never overwrite an already recorded settlement.
        if (item.status !== "PENDING") continue;
        if (item.actualNumber !== undefined || item.evaluatedAt) {
            console.warn("Existing settlement preserved:", item.period);
            continue;
        }

        // Immutable audit evidence for the exact live settlement source.
        item.settlementSource = "LIVE_WORKER";
        item.settlementRecord = {
            period: String(actual.period),
            number: actual.number,
            size: actualSizeValue || expectedSize,
            colour: actualColourValue || expectedColour
        };
        item.settlementVerifiedAt = new Date().toISOString();

        item.actualNumber = actual.number;
        item.actualSize = actualSizeValue || expectedSize;
        item.actualColour = actualColourValue || expectedColour;
        item.status = actual.number === item.number ? "MATCH" : "MISS";
        item.evaluatedAt = new Date().toISOString();
        changed = true;
    }

    // Canonicalize history and live records by numeric period.
    // Identical duplicates collapse; conflicting results are excluded.
    function getTrustedPeriodRecords(source, label) {
        const byPeriod = new Map();
        const conflicts = new Set();

        for (const record of Array.isArray(source) ? source : []) {
            if (!record ||
                !/^\d+$/.test(String(record.period ?? "")) ||
                !Number.isInteger(record.number) ||
                record.number < 0 || record.number > 9) {
                continue;
            }

            let period;
            try {
                period = BigInt(record.period).toString();
            } catch (_) {
                continue;
            }

            if (conflicts.has(period)) continue;

            const existing = byPeriod.get(period);
            if (existing && existing.number !== record.number) {
                byPeriod.delete(period);
                conflicts.add(period);
                console.warn(
                    label + " conflicting period excluded:",
                    period
                );
                continue;
            }

            if (!existing) {
                const explicitSize = String(record.size || "").trim().toUpperCase();
                const size = explicitSize === "BIG" || explicitSize === "SMALL"
                    ? explicitSize : record.number >= 5 ? "BIG" : "SMALL";
                byPeriod.set(period, { ...record, size });
            }
        }

        return [...byPeriod.entries()]
            .sort((a, b) => {
                const x = BigInt(a[0]);
                const y = BigInt(b[0]);
                return x > y ? -1 : x < y ? 1 : 0;
            })
            .map(([, record]) => record);
    }

    const valid = getTrustedPeriodRecords(records, "Historical history");
    const freshValid = getTrustedPeriodRecords(freshLive, "Live history");

    let prediction = null;

    if (freshValid.length > 0 && valid.length >= 250) {
        const latestPeriod = String(freshValid[0].period);
        const nextPeriod = (BigInt(latestPeriod) + 1n)
            .toString().padStart(latestPeriod.length, "0");

        // Keep only one active prediction for each upcoming period.
        // Match periods numerically to avoid formatting or leading-zero mismatches.
        const activeForPeriod = list.filter(item => {
            if (!item || String(item.market || "NUMBER").toUpperCase() !== "NUMBER" ||
                item.status !== "PENDING" || typeof item.signalAllowed !== "boolean" ||
                !/^\d+$/.test(String(item.period))) {
                return false;
            }
            try {
                return BigInt(item.period) === BigInt(nextPeriod);
            } catch (_) {
                return false;
            }
        });

        if (activeForPeriod.length > 1) {
            // Keep the newest stored prediction and expire earlier collisions.
            const keepPrediction = activeForPeriod.reduce((latest, item) => {
                const itemIndex = list.indexOf(item);
                const latestIndex = list.indexOf(latest);
                return itemIndex > latestIndex ? item : latest;
            });

            activeForPeriod.forEach(item => {
                if (item === keepPrediction) return;
                item.status = "EXPIRED";
                item.expiredAt = new Date().toISOString();
                item.expiryReason = "Duplicate active prediction for same normalized period";
                changed = true;
            });

            prediction = keepPrediction;
        } else {
            prediction = activeForPeriod[0] || null;
        }

        // Refresh only legacy pending predictions missing validation metadata.
        const hasCurrentEvidence = prediction &&
            typeof prediction.signalAllowed === "boolean" &&
            Number.isFinite(prediction.validationScore) &&
            typeof prediction.signalFilterReason === "string";

        if (prediction &&
            prediction.status === "PENDING" &&
            (!String(prediction.model || "").startsWith("history-v8-") ||
             !hasCurrentEvidence)) {
            // Preserve the old prediction as an audit record.
            prediction.status = "EXPIRED";
            prediction.expiredAt = new Date().toISOString();
            prediction.expiryReason =
                "Replaced because current validation evidence was missing";
            prediction = null;
            changed = true;
        }

        if (!prediction) {
            const sample = valid;
            const modelResult = selectWingoPredictionModel(sample);
            if (Number.isInteger(modelResult.number) && modelResult.number >= 0 && modelResult.number <= 9) {
            const number = modelResult.number;

            const colour = number === 0 ? "RED/VIOLET" :
                number === 5 ? "GREEN/VIOLET" :
                number % 2 === 0 ? "RED" : "GREEN";

            const auditCreatedAt = new Date().toISOString();
            const sourceMeta = wingoSourceMetaByTimeframe[tf] || null;

            prediction = {
                period: nextPeriod,
                auditVersion: 1,
                auditId: tf + ":" + nextPeriod + ":" + Date.now(),
                targetPeriod: nextPeriod,
                sourceType: "LIVE_WORKER_HISTORY",
                sourceSnapshot: sample.slice(0, 20).map(record => ({
                    period: String(record.period),
                    number: Number(record.number)
                })),
                sourceMetaSnapshot: sourceMeta ? { ...sourceMeta } : null,
                experimental: true,
                confidenceType: "historical-validation-not-probability",
                riskMode: "FLAT_ONLY",
                moneyFlowAvailable: false,
                market: "NUMBER",
                number,
                top3Numbers: Array.isArray(modelResult.top3)
                    ? modelResult.top3.slice(0, 3) : [number],
                size: number >= 5 ? "BIG" : "SMALL",
                colour,
                status: "PENDING",
                sampleSize: sample.length,
                model: "history-v8-" + modelResult.method,
                signalAllowed: modelResult.signalAllowed,
                signalFilterReason: modelResult.signalFilterReason,
                historicalSizeAccuracy: modelResult.sizeAccuracy,
                historicalNumberAccuracy: modelResult.numberAccuracy,
                historicalTop3Accuracy: modelResult.top3Accuracy,
                backtestCount: modelResult.tested,
                modelStats: modelResult.modelStats,
                trainingSizeAccuracy: modelResult.trainingSizeAccuracy,
                trainingTestCount: modelResult.trainingTestCount,
                confidence: modelResult.confidence,
                confidenceReason: modelResult.confidenceReason,
                validationScore: modelResult.validationScore,
                createdAt: auditCreatedAt
            };

            list.push(prediction);
            changed = true;
        }
        }
    }

    // Separate BIG/SMALL market estimate; never count it as a NUMBER call.
    if (freshValid.length > 0 && valid.length >= 250) {
        const latestPeriod = String(freshValid[0].period);
        const nextPeriod = (BigInt(latestPeriod) + 1n).toString().padStart(latestPeriod.length, "0");
        const activeBs = list.find(item =>
            item && String(item.market || "").toUpperCase() === "BIG_SMALL" &&
            item.status === "PENDING" && /^\d+$/.test(String(item.period)) &&
            BigInt(item.period) === BigInt(nextPeriod)
        );
        if (!activeBs) {
            const bsResult = selectWingoSizePredictionModel(valid);
            if (["BIG", "SMALL"].includes(bsResult.size)) {
                // number is a schema-compatible placeholder only; market outcome
                // and settlement are determined exclusively by the independent size model.
                list.push({
                    period: nextPeriod, targetPeriod: nextPeriod,
                    auditVersion: 1, auditId: "bs:" + tf + ":" + nextPeriod + ":" + Date.now(),
                    sourceType: "LIVE_WORKER_HISTORY", experimental: true,
                    market: "BIG_SMALL", number: bsResult.size === "BIG" ? 5 : 4,
                    size: bsResult.size,
                    status: "PENDING", sampleSize: valid.length,
                    model: "size-v1-" + bsResult.method,
                    signalAllowed: bsResult.signalAllowed === true,
                    validationScore: bsResult.validationScore,
                    signalFilterReason: bsResult.signalFilterReason || "",
                    createdAt: new Date().toISOString()
                });
                changed = true;
            }
        }
    }

    let storageSaved = true;

    if (changed || !Array.isArray(store[tf])) {
        // Retain every active prediction and the latest 500 evaluated records.
        const pendingRecords = list.filter(item =>
            item && item.status === "PENDING"
        );
        const evaluatedRecords = list
            .filter(item =>
                item &&
                ["MATCH", "MISS", "EXPIRED"].includes(item.status) &&
                (item.status === "EXPIRED" ||
                    (Number.isFinite(Date.parse(item.evaluatedAt || "")) &&
                     Date.parse(item.evaluatedAt) <= Date.now()))
            )
            .slice(-500);

        const retained = new Set([
            ...pendingRecords,
            ...evaluatedRecords
        ]);

        store[tf] = list.filter(item => retained.has(item));
        try {
            const serializedStore = JSON.stringify(store);
            localStorage.setItem(
                WINGO_LOCKED_PREDICTIONS_KEY,
                serializedStore
            );

            const savedStore = localStorage.getItem(
                WINGO_LOCKED_PREDICTIONS_KEY
            );

            if (savedStore !== serializedStore) {
                storageSaved = false;
                console.warn("Prediction storage verification failed.");
            }
        } catch (error) {
            storageSaved = false;
            console.warn("Prediction storage save:", error);
        }
    }

    // Select the most recently settled prediction by its evaluation time.
    const lastEvaluated = list
        .filter(item => item.status === "MATCH" || item.status === "MISS")
        .reduce((latest, item) => {
            if (!latest) return item;

            const now = Date.now();
            const parsedItemTime = Date.parse(item.evaluatedAt || "");
            const parsedLatestTime = Date.parse(latest.evaluatedAt || "");

            const itemTime = Number.isFinite(parsedItemTime) &&
                parsedItemTime <= now ? parsedItemTime : -1;
            const latestTime = Number.isFinite(parsedLatestTime) &&
                parsedLatestTime <= now ? parsedLatestTime : -1;

            return itemTime >= latestTime ? item : latest;
        }, null);

    return {
        prediction,
        lastEvaluated,
        history: list.slice().reverse(),
        storageSaved
    };
}



window.__predHistoryFilter = window.__predHistoryFilter || "all";
function setPredHistoryFilter(mode) {
    window.__predHistoryFilter = mode;
    if (typeof renderDashboard === "function") renderDashboard();
}

function renderPredictionHistory(history, baseBet, strategy) {
    const host = document.getElementById("predictionHistory");
    if (!host) return;

    const allRows = (Array.isArray(history) ? history : [])
        .filter(item => String(item && item.market || "NUMBER").toUpperCase() === "NUMBER")
        .slice(0, 30);
    const filterMode = window.__predHistoryFilter || "all";
    const rows = allRows;

    // Historical 30-minute time-window comparison from the last 10 days, India time.
    // Only unique settled BIG/SMALL outcomes are included.
    const bestTimeCard = (() => {
        const now = Date.now();
        const cutoff = now - 10 * 24 * 60 * 60 * 1000;
        const unique = new Map();

        for (const item of (Array.isArray(history) ? history : [])) {
            if (!item || !["MATCH", "MISS"].includes(item.status)) continue;

            const actual = Number(item.actualNumber);
            const predicted = String(item.size || "").toUpperCase();
            const created = Date.parse(item.evaluatedAt || "");

            if (!Number.isInteger(actual) || actual < 0 || actual > 9) continue;
            if (!["BIG", "SMALL"].includes(predicted)) continue;
            if (!Number.isFinite(created) || created < cutoff || created > now) continue;

            const key = String(item.period || item.auditId || created);
            if (!unique.has(key)) unique.set(key, { created, predicted, actual });
        }

        const buckets = new Map();
        const timeFmt = new Intl.DateTimeFormat("en-GB", {
            timeZone: "Asia/Kolkata",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23"
        });

        for (const item of unique.values()) {
            const parts = timeFmt.formatToParts(new Date(item.created));
            const hour = Number(parts.find(x => x.type === "hour")?.value);
            const minute = Number(parts.find(x => x.type === "minute")?.value);
            if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue;

            const slot = Math.floor((hour * 60 + minute) / 30);
            if (!buckets.has(slot)) buckets.set(slot, { wins: 0, total: 0 });

            const bucket = buckets.get(slot);
            bucket.total++;
            if (item.predicted === (item.actual >= 5 ? "BIG" : "SMALL")) {
                bucket.wins++;
            }
        }

        const settledTotal = unique.size;
        const best = [...buckets.entries()]
            .filter(([, b]) => b.total >= 5)
            .map(([slot, b]) => ({
                slot, ...b, losses: b.total - b.wins, rate: b.wins / b.total
            }))
            .sort((a, b) => b.rate - a.rate || b.total - a.total || a.slot - b.slot)[0];

        const formatTime = totalMinutes => {
            const hour = Math.floor((totalMinutes % 1440) / 60);
            const minute = totalMinutes % 60;
            return new Date(Date.UTC(2020, 0, 1, hour, minute))
                .toLocaleTimeString("en-IN", {
                    timeZone: "UTC", hour: "numeric", minute: "2-digit", hour12: true
                });
        };

        if (!best || best.rate <= 0.52) {
            return `<div class="mb-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3">
                <div class="text-xs font-extrabold text-amber-300">HISTORICAL TIME WINDOW · IST</div>
                <div class="mt-1 text-sm font-bold text-slate-200">12:00 PM – 12:30 PM · 50.0% PRIOR ESTIMATE</div>
                <p class="mt-1 text-[9px] text-slate-400">Last 10 days: ${settledTotal} unique settled BIG/SMALL records. No validated time-slot edge; neutral baseline only, not a measured win rate.</p>
            </div>`;
        }

        const from = formatTime(best.slot * 30);
        const to = formatTime((best.slot + 1) * 30);
        const accuracy = (best.rate * 100).toFixed(1);

        return `<div class="mb-3 rounded-xl border border-cyan-500/30 bg-cyan-500/5 p-3">
            <div class="text-xs font-extrabold tracking-wide text-cyan-300">HISTORICAL TIME WINDOW · INDIA (IST)</div>
            <div class="mt-1 text-lg font-extrabold text-white">${from} – ${to}</div>
            <div class="mt-1 flex flex-wrap gap-2 text-[10px]">
                <span class="rounded-lg bg-emerald-500/15 px-2 py-1 font-bold text-emerald-300">PASS ${best.wins}</span>
                <span class="rounded-lg bg-rose-500/15 px-2 py-1 font-bold text-rose-300">FAIL ${best.losses}</span>
                <span class="rounded-lg bg-slate-800 px-2 py-1 text-slate-300">Accuracy ${accuracy}% · ${best.total} total</span>
            </div>
            <p class="mt-2 text-[9px] text-slate-400">Based on the last 10 days of settlement-processing times in IST. Historical results do not guarantee future outcomes.</p>
        </div>`;
    })();
    if (!rows.length) {
        host.innerHTML = bestTimeCard + '<p class="text-xs text-slate-400 mt-2">No settled prediction records yet · 50.0% neutral baseline</p>';
        return;
    }

    const top3Numbers = item => Array.isArray(item.top3Numbers)
        ? item.top3Numbers.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 9).slice(0, 3)
        : [Number(item.number)];
    let numPass = 0, numTotal = 0, t3Pass = 0, t3Total = 0;

    const body = rows.map(item => {
        const pNum = Number(item.number);
        const top3 = top3Numbers(item);
        const hasActual = ["MATCH", "MISS"].includes(String(item.status || "").toUpperCase()) &&
            Number.isInteger(item.actualNumber) && item.actualNumber >= 0 && item.actualNumber <= 9;

        let actualHtml = '<span class="text-slate-500">—</span>';
        let resultHtml = item.status === "EXPIRED"
            ? '<span class="inline-block px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-bold">EXPIRED · NO RESULT</span>'
            : '<span class="inline-block px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold">PENDING</span>';

        if (hasActual) {
            const actual = Number(item.actualNumber);
            const numberPassed = actual === pNum;
            const top3Passed = top3.includes(actual);
            numTotal++; if (numberPassed) numPass++;
            t3Total++; if (top3Passed) t3Pass++;
            const pill = (label, ok) =>
                `<span class="inline-block px-1.5 py-1 rounded text-[9px] font-extrabold ${
                    ok
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                        : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                }">${label} · ${ok ? "PASS" : "FAIL"}</span>`;
            actualHtml = `<b class="text-white">${escapeHtml(actual)}</b>`;
            resultHtml = `<div class="flex flex-wrap gap-1">${pill("NUMBER", numberPassed)}${pill("TOP-3", top3Passed)}</div>`;
        }

        if (hasActual) {
            const actual = Number(item.actualNumber);
            if (filterMode === "num" && actual === pNum) return "";
            if (filterMode === "num-pass" && actual !== pNum) return "";
            if (filterMode === "num-fail" && actual === pNum) return "";
            if (filterMode === "top3" && !top3.includes(actual)) return "";
        } else if (filterMode !== "all") {
            return "";
        }
        return `<tr class="border-t border-slate-800/80 hover:bg-slate-900/50">
            <td class="px-1.5 py-2 font-mono text-[9px] text-slate-300" title="${escapeHtml(item.period)}">${escapeHtml(String(item.period).slice(-6))}</td>
            <td class="px-2 py-2 text-[10px]"><b class="text-cyan-300">#${escapeHtml(pNum)}</b> · TOP-3 ${escapeHtml(top3.join(" / ") || "—")}</td>
            <td class="px-2 py-2 text-[10px]">${actualHtml}</td>
            <td class="px-2 py-2 text-[10px]">${resultHtml}</td>
        </tr>`;
    }).join("");

    const pending = rows.filter(x => x.status === "PENDING").length;
    const expired = rows.filter(x => x.status === "EXPIRED").length;
    const numFail = numTotal - numPass;
    const t3Fail = t3Total - t3Pass;
    const pct = (w, t) => t ? (w / t * 100).toFixed(1) + "%" : "—";

    host.innerHTML = `${bestTimeCard}
        <div class="flex flex-wrap gap-1.5 text-[10px] mb-2.5">
            <span class="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold">NUMBER PASS ${numPass} · FAIL ${numFail} · ${pct(numPass, numTotal)}</span>
            <span class="px-2 py-1 rounded-lg bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-bold">TOP-3 PASS ${t3Pass} · FAIL ${t3Fail} · ${pct(t3Pass, t3Total)}</span>
            <span class="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold">PENDING ${pending}</span>${expired ? `<span class="px-2 py-1 rounded-lg bg-slate-800 text-slate-400 font-bold">EXPIRED ${expired}</span>` : ""}
        </div>
        <div class="flex flex-wrap gap-1 mb-2 text-[9px]">
            ${[["all","All"],["num-pass","NUMBER PASS"],["num-fail","NUMBER FAIL"],["top3","TOP-3 PASS"]].map(([k, lbl]) =>
                `<button onclick="setPredHistoryFilter('${k}')" class="px-2 py-1 rounded-lg font-bold cursor-pointer transition-all ${
                    filterMode === k
                        ? "bg-cyan-500 text-slate-950"
                        : "bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                }" style="min-height:26px">${lbl}</button>`
            ).join("")}
        </div>
        <div class="overflow-x-auto">
            <table class="w-full min-w-[420px] text-left text-[10px]">
                <thead class="text-slate-400 border-b border-slate-800"><tr>
                    <th class="px-1.5 py-2">Period</th><th class="px-1.5 py-2">NUMBER / TOP-3 PREDICTION</th>
                    <th class="px-1.5 py-2">ACTUAL</th><th class="px-1.5 py-2">PASS / FAIL RESULT</th>
                </tr></thead><tbody>${body}</tbody>
            </table>
        </div>
        <p class="text-[9px] text-amber-300 mt-2">Historical estimate ledger only. PASS/FAIL is counted only after the exact period's trusted result arrives. No betting or guaranteed outcomes.</p>`;
}



function escapeHtml(value) {
    if (value === undefined || value === null) value = "—";
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function estimateWingoHistoricalPicks(records) {
    const cache = estimateWingoHistoricalPicks._cache ||
        (estimateWingoHistoricalPicks._cache = new WeakMap());
    if (Array.isArray(records)) {
        const cached = cache.get(records);
        if (cached) return cached;
    }
    // Full retained archive; all rows contribute, recent rows weigh more.
    const rows = (Array.isArray(records) ? records : [])
        .filter(r => r && /^\d+$/.test(String(r.period ?? "")) &&
            Number.isInteger(Number(r.number)) && Number(r.number) >= 0 && Number(r.number) <= 9)
        .map(r => ({ ...r, size: ["BIG", "SMALL"].includes(String(r.size || "").toUpperCase())
            ? String(r.size).toUpperCase() : Number(r.number) >= 5 ? "BIG" : "SMALL" }))
        .slice()
.sort((a, b) => {
            const x = BigInt(a.period), y = BigInt(b.period);
            return x > y ? -1 : x < y ? 1 : 0;
        });
    const digitScores = Array(10).fill(1);
    const chronological = rows.slice().reverse();
    chronological.forEach((row, index) => {
        const age = chronological.length - 1 - index;
        digitScores[Number(row.number)] += 0.25 + 0.75 * Math.pow(0.996, age);
    });
    const total = digitScores.reduce((a, b) => a + b, 0);
    const digitPct = digitScores.map(score => score / total * 100);
    const digits = digitPct.map((pct, number) => ({ number, pct }))
        .sort((a, b) => b.pct - a.pct || a.number - b.number);
    // BIG/SMALL is scored from its own binary outcome series, not the NUMBER
    // model's digit probabilities. The digit is used only at ingestion to label
    // legacy rows when an explicit size field is unavailable.
    const sizeScores = { BIG: 0, SMALL: 0 };
    chronological.forEach((row, index) => {
        const side = String(row.size || (Number(row.number) >= 5 ? "BIG" : "SMALL")).toUpperCase();
        if (side !== "BIG" && side !== "SMALL") return;
        const age = chronological.length - 1 - index;
        sizeScores[side] += 0.25 + 0.75 * Math.pow(0.996, age);
    });
    const sizeTotal = sizeScores.BIG + sizeScores.SMALL;
    const bigPct = sizeTotal ? sizeScores.BIG / sizeTotal * 100 : 50;
    const smallPct = 100 - bigPct;
    const size = bigPct >= smallPct ? "BIG" : "SMALL";
    const sizePct = Math.max(bigPct, smallPct);
    const colourDigits = { RED:[0,2,4,6,8], GREEN:[1,3,5,7,9], VIOLET:[0,5] };
    const colours = Object.entries(colourDigits).map(([colour, ds]) => ({
        colour, count: rows.filter(row => ds.includes(Number(row.number))).length,
        pct: ds.reduce((sum, digit) => sum + digitPct[digit], 0)
    })).sort((a,b) => b.pct-a.pct || a.colour.localeCompare(b.colour));
    const colourPairEstimates = ["RED/VIOLET","GREEN/VIOLET"].map(colour => ({
        colour,
        count: rows.filter(row => colourSignalMatchesNumber(colour, Number(row.number))).length,
        pct: getWingoColourEventPct(colour, digitPct)
    })).sort((a,b) => b.pct-a.pct || a.colour.localeCompare(b.colour));
    const streakSize = rows.length ? rows[0].size : size;
    let streak=0;
    for(const row of rows){if(row.size!==streakSize)break;streak++;}
    const recentSizes=rows.slice(0,30).map(row=>row.size);
    const recentBig=recentSizes.filter(x=>x==="BIG").length;
    const recentSmall=recentSizes.length-recentBig;
    const result = {
        sampleSize:rows.length, number:digits[0].number, numberPct:digits[0].pct,
        digitPct, topDigits:digits.slice(0,3), size, sizePct, bigPct, smallPct,
        recentSide:recentBig===recentSmall?size:recentBig>recentSmall?"BIG":"SMALL",
        recentBigPct:recentSizes.length?recentBig/recentSizes.length*100:50,
        recentSmallPct:recentSizes.length?recentSmall/recentSizes.length*100:50,
        colour:getWingoColourForNumber(digits[0].number),
        colourPct:getWingoColourEventPct(getWingoColourForNumber(digits[0].number),digitPct),
        colourPairEstimates,colours,streakSize,streak,
        source:rows.length?"FULL HISTORY · RECENCY WEIGHTED":"NEUTRAL PRIOR · NO HISTORY"
    };
    if (Array.isArray(records)) cache.set(records, result);
    return result;
}

function formatWingoPct(value, fallback = 50) {
    const missing = value === null || value === undefined || String(value).trim() === "";
    const number = missing ? NaN : Number(value);
    const safe = Number.isFinite(number) ? number : fallback;
    return Math.min(100, Math.max(0, safe)).toFixed(1) + "%";
}

function getWingoColourForNumber(number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n < 0 || n > 9) return "RED/VIOLET";
    if (n === 0) return "RED/VIOLET";
    if (n === 5) return "GREEN/VIOLET";
    return n % 2 === 0 ? "RED" : "GREEN";
}

function colourSignalMatchesNumber(signal, number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n < 0 || n > 9) return false;
    const memberships = n === 0 ? ["RED", "VIOLET"] :
        n === 5 ? ["GREEN", "VIOLET"] :
        n % 2 === 0 ? ["RED"] : ["GREEN"];
    const selected = String(signal || "").toUpperCase().split("/").map(x => x.trim());
    return selected.some(value => memberships.includes(value));
}

function getWingoColourEventPct(colour, digitPct) {
    const digits = { RED: [0, 2, 4, 6, 8], GREEN: [1, 3, 5, 7, 9], VIOLET: [0, 5] };
    const parts = String(colour || "RED").toUpperCase().split("/").map(x => x.trim());
    const union = new Set(parts.flatMap(part => digits[part] || []));
    if (!union.size) return 33.3;
    return [...union].reduce((sum, digit) => sum + (Number(digitPct[digit]) || 0), 0);
}

function calculateWingoConsensusWeightage(cards, records) {
    const validRows = (Array.isArray(records) ? records : [])
        .filter(row => row && /^\d+$/.test(String(row.period ?? row.issueNumber ?? "")) &&
            Number.isInteger(Number(row.number)) && Number(row.number) >= 0 && Number(row.number) <= 9)
        .slice().sort((a, b) => {
            const x = BigInt(a.period ?? a.issueNumber), y = BigInt(b.period ?? b.issueNumber);
            return x > y ? -1 : x < y ? 1 : 0;
        }).slice(0, 10);
    const strategyCards = (Array.isArray(cards) ? cards : []).filter(card => card && card.estimateOnly !== true);
    const votesFor = (label, valid) => strategyCards.filter(card => card.label === label && valid(String(card.next ?? "").toUpperCase())).map(card => String(card.next).toUpperCase());
    const summarize = (votes, categories, sampleMatch, prior) => {
        const counts = Object.fromEntries(categories.map(category => [category, 0]));
        if (votes.length) {
            votes.forEach(value => categories.forEach(category => { if (value.split("/").includes(category)) counts[category]++; }));
            return { source: "STRATEGY SHARE", total: votes.length, counts, pct: Object.fromEntries(categories.map(category => [category, counts[category] / votes.length * 100])) };
        }
        if (validRows.length) {
            validRows.forEach(row => categories.forEach(category => { if (sampleMatch(category, Number(row.number))) counts[category]++; }));
            return { source: "HISTORICAL SAMPLE SHARE", total: validRows.length, counts, pct: Object.fromEntries(categories.map(category => [category, counts[category] / validRows.length * 100])) };
        }
        return { source: "PRIOR EST.", total: 0, counts, pct: Object.fromEntries(categories.map(category => [category, prior[category]])) };
    };
    const bs = summarize(votesFor("BIG / SMALL", value => value === "BIG" || value === "SMALL"), ["BIG", "SMALL"],
        (category, n) => category === "BIG" ? n >= 5 : n < 5, { BIG: 50, SMALL: 50 });
    const colour = summarize(votesFor("COLOUR", value => /^(RED|GREEN|VIOLET)(\/(RED|GREEN|VIOLET))*$/.test(value)), ["RED", "GREEN", "VIOLET"],
        (category, n) => category === "RED" ? [0, 2, 4, 6, 8].includes(n) : category === "GREEN" ? [1, 3, 5, 7, 9].includes(n) : [0, 5].includes(n),
        { RED: 33.3, GREEN: 33.3, VIOLET: 33.4 });
    const numberVotes = votesFor("NUMBER (0–9)", value => /^[0-9]$/.test(value));
    const digitCounts = Array(10).fill(0);
    let digitTotal = 0;
    if (numberVotes.length) { numberVotes.forEach(value => digitCounts[Number(value)]++); digitTotal = numberVotes.length; }
    else if (validRows.length) { validRows.forEach(row => digitCounts[Number(row.number)]++); digitTotal = validRows.length; }
    const digits = digitCounts.map((count, number) => ({ number, count, pct: digitTotal ? count / digitTotal * 100 : 10 }))
        .sort((a, b) => b.count - a.count || a.number - b.number);
    return { bs, colour, digits, digitSource: numberVotes.length ? "STRATEGY SHARE" : validRows.length ? "HISTORICAL SAMPLE SHARE" : "PRIOR EST.", digitTotal };
}

function renderWingoConsensusPanel(cards, records, live = false) {
    const panel = document.getElementById("crowdConsensusPanel");
    if (!panel) return;
    const result = calculateWingoConsensusWeightage(cards, records);
    const pairEstimate = estimateWingoHistoricalPicks(records);
    const pairLine = pairEstimate.colourPairEstimates.map(item =>
        item.colour + ": " + formatWingoPct(item.pct) + " (" + item.count + "/" + pairEstimate.sampleSize + ")"
    ).join(" · ");
    const line = (market, categories) => categories.map(category => category + ": " + formatWingoPct(market.pct[category]) + " (" + market.counts[category] + "/" + market.total + ")").join(" · ");
    const leader = (market, categories) => {
        const best = categories.slice().sort((a, b) => market.pct[b] - market.pct[a])[0];
        return best + " " + formatWingoPct(market.pct[best]) + " (" + market.counts[best] + "/" + market.total + ")";
    };
    const digitLine = result.digits.map(item => item.number + ": " + formatWingoPct(item.pct) + " (" + item.count + "/" + result.digitTotal + ")").join(" · ");
    const tiltLine = "Majority tilt: " + leader(result.bs, ["BIG", "SMALL"]) +
        " · Colour: " + leader(result.colour, ["RED", "GREEN", "VIOLET"]) +
        " · Digit: " + result.digits[0].number + " " + formatWingoPct(result.digits[0].pct) +
        " (" + result.digits[0].count + "/" + result.digitTotal + ")";
    const sources = [result.bs.source, result.colour.source, result.digitSource].filter((value, index, all) => all.indexOf(value) === index).join(" · ");
    panel.innerHTML = '<div class="rounded-xl border border-cyan-500/30 bg-slate-950/90 p-3 text-left">' +
        '<div class="flex flex-wrap items-center justify-between gap-2"><strong class="text-xs font-extrabold text-cyan-300">MAJORITY / CROWD TILT · CONSENSUS WEIGHTAGE</strong><span class="text-[9px] font-bold ' + (live ? "text-emerald-300" : "text-amber-300") + '">' + (live ? "LIVE FEED" : "CACHED / PRIOR EST.") + '</span></div>' +
        '<p class="mt-1 text-[9px] text-slate-500">Strategy / historical sample share · real-money bet counts and order-book data are not supplied by this API.</p>' +
        '<p class="mt-2 rounded-lg bg-cyan-500/10 p-2 text-[10px] font-bold text-cyan-200">' + tiltLine + '</p>' +
        '<div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px]"><div class="rounded-lg bg-slate-900 p-2"><strong class="text-slate-300">BIG / SMALL</strong><p class="mt-1 text-emerald-300">' + line(result.bs, ["BIG", "SMALL"]) + '</p><p class="text-[9px] text-slate-500">' + result.bs.source + '</p></div>' +
        '<div class="rounded-lg bg-slate-900 p-2"><strong class="text-slate-300">RED / GREEN / VIOLET</strong><p class="mt-1 text-cyan-300">' + line(result.colour, ["RED", "GREEN", "VIOLET"]) + '</p><p class="text-[9px] text-slate-500">' + result.colour.source + ' · colour shares overlap on 0 and 5</p></div></div>' +
        '<div class="rounded-lg bg-slate-900 p-2 mt-2"><strong class="text-slate-300 text-[10px]">RED/VIOLET vs GREEN/VIOLET · HISTORICAL EVENT ESTIMATE</strong><p class="mt-1 text-purple-300 text-[10px] leading-5">' + pairLine + '</p><p class="text-[9px] text-slate-500">' + pairEstimate.source + ' · 0 belongs to RED/VIOLET; 5 belongs to GREEN/VIOLET. The two event probabilities overlap.</p></div>' +
        '<div class="rounded-lg bg-slate-900 p-2 mt-2"><strong class="text-slate-300 text-[10px]">DIGIT CONSENSUS · 0–9</strong><p class="mt-1 text-violet-300 text-[10px] leading-5">' + digitLine + '</p><p class="text-[9px] text-slate-500">' + result.digitSource + '</p></div>' +
        '<p class="mt-2 text-[9px] text-slate-500">Weightage source: ' + sources + '. Shares describe model votes or observed sample frequency, not how much money players wagered.</p></div>';
}

function __sanitizeCardMetrics(card) {
    const source = card && typeof card === "object" ? card : {};
    const cleanText = (value, fallback) => {
        const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
        return text || fallback;
    };
    const integer = value => {
        const number = Number(value);
        return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
    };
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const label = cleanText(source.label, "Analysis");
    const fallbackPick = /NUMBER/i.test(label)
        ? (/^[0-9]$/.test(String(source.estimatedNumber ?? "")) ? String(source.estimatedNumber) : "0")
        : /COLOUR/i.test(label)
            ? cleanText(source.estimatedColour, "RED").toUpperCase()
            : cleanText(source.estimatedSize, "BIG").toUpperCase();
    const normalizeSignal = (value, fallback = fallbackPick) => {
        const text = cleanText(value, "").toUpperCase();
        return /^(BIG|SMALL|RED|GREEN|VIOLET|RED\/VIOLET|GREEN\/VIOLET|[0-9])$/.test(text) ? text : fallback;
    };
    const sourcePick = cleanText(source.next, "").toUpperCase();
    const hasModelPick = /^(BIG|SMALL|RED|GREEN|VIOLET|RED\/VIOLET|GREEN\/VIOLET|[0-9])$/.test(sourcePick);
    const normalizeOutcome = value => {
        const text = cleanText(value, "").toUpperCase();
        return /^(BIG|SMALL|RED|GREEN|VIOLET|RED\/VIOLET|GREEN\/VIOLET|[0-9])$/.test(text) ? text : "—";
    };
    const sourceRows = Array.isArray(source.recent) ? source.recent : [];
    const seenPeriods = new Set();
    const newestFirst = [];
    for (let i = sourceRows.length - 1; i >= 0; i--) {
        const row = sourceRows[i];
        if (!row || typeof row !== "object") continue;
        const period = cleanText(row.period, "");
        if (!/^\d+$/.test(period) || seenPeriods.has(period)) continue;
        seenPeriods.add(period);
        const pred = normalizeSignal(row.pred != null ? row.pred : row.signal, "WAIT");
        const actual = normalizeOutcome(row.actual);
        const pass = typeof row.pass === "boolean" ? row.pass :
            pred !== "WAIT" && actual !== "—" && pred === actual;
        newestFirst.push({ ...row, period,
            pred: pred === "WAIT" ? "—" : pred,
            signal: pred === "WAIT" ? "—" : pred,
            actual, pass });
    }
    const recent = newestFirst.reverse();
    const wins = integer(source.wins), losses = integer(source.losses);
    const settled = wins + losses;
    const tested = Math.min(integer(source.tested), recent.length, settled);
    const priorRate = /NUMBER/i.test(String(source.label || "")) ? 10 :
        /COLOUR/i.test(String(source.label || "")) ? 33.3 : 50;
    const parsedRate = integer(source.tested) > 0 && source.rate !== null && source.rate !== "" && Number.isFinite(Number(source.rate))
        ? Number(source.rate) : (settled ? wins / settled * 100 : priorRate);
    const rate = Math.round(clamp(parsedRate, 0, 100) * 100) / 100;
    const parsedEdge = source.edge !== null && source.edge !== "" && Number.isFinite(Number(source.edge))
        ? Number(source.edge) : rate - 50;
    const edge = Math.round(clamp(parsedEdge, -100, 100) * 100) / 100;
    return { ...source,
        name: cleanText(source.name, "Unnamed strategy"),
        label,
        wins, losses, tested,
        recentWins: recent.slice(-10).filter(row => row.pass === true).length,
        rate, edge, next: normalizeSignal(source.next),
        rawNext: normalizeSignal(source.rawNext, normalizeSignal(source.next)), recent,
        estimatePct: source.estimatePct !== null && source.estimatePct !== "" &&
            Number.isFinite(Number(source.estimatePct)) ? clamp(Number(source.estimatePct), 0, 100) : rate,
        estimateSource: cleanText(source.estimateSource, ""),
        hasModelPick: typeof source.hasModelPick === "boolean" ? source.hasModelPick : hasModelPick };
}

let martingaleSimulationCache = null;

function renderMartingaleStrategyCard() {
    if (!martingaleSimulationCache) {
        const simulations = 2000;
        const rounds = 500;
        const startingBalance = 1000;
        const baseBet = 10;

        let totalBalance = 0;
        let profitable = 0;
        let below100 = 0;

        for (let simulation = 0; simulation < simulations; simulation++) {
            let balance = startingBalance;
            let bet = baseBet;

            for (let round = 0; round < rounds; round++) {
                if (bet > balance) break;

                balance -= bet;
                const result = Math.floor(Math.random() * 10);

                if ([1, 3, 7, 9].includes(result)) {
                    balance += bet * 2;
                    bet = baseBet;
                } else if (result === 5) {
                    balance += bet * 1.5;
                    bet = baseBet;
                } else {
                    bet *= 2;
                }
            }

            totalBalance += balance;
            if (balance > startingBalance) profitable++;
            if (balance < 100) below100++;
        }

        martingaleSimulationCache = {
            average: totalBalance / simulations,
            profitRate: profitable / simulations * 100,
            below100Rate: below100 / simulations * 100
        };
    }

    const result = martingaleSimulationCache;
    const money = value => "₹" + value.toFixed(1);
    const percent = value => value.toFixed(1) + "%";

    return `
        <div class="col-span-1 sm:col-span-2 rounded-lg border border-amber-800 bg-slate-950 p-3">
            <div class="flex items-center justify-between gap-2 flex-wrap">
                <strong class="text-sm text-amber-300">25TH STRATEGY · MARTINGALE</strong>
                <span class="text-[10px] text-slate-400">BANKROLL SIMULATOR</span>
            </div>
            <p class="text-[10px] text-slate-400 mt-1">
                10,000 simulations · 500 rounds · Starting ₹1,000 · Base bet ₹10
            </p>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-3">
                <div class="rounded-lg bg-slate-900 p-3">
                    <div class="text-[10px] text-slate-400">AVERAGE FINAL BALANCE</div>
                    <strong class="text-lg text-white">${money(result.average)}</strong>
                </div>
                <div class="rounded-lg bg-slate-900 p-3">
                    <div class="text-[10px] text-slate-400">BALANCE ABOVE ₹1,000</div>
                    <strong class="text-lg text-white">${percent(result.profitRate)}</strong>
                </div>
                <div class="rounded-lg bg-slate-900 p-3">
                    <div class="text-[10px] text-slate-400">BALANCE BELOW ₹100</div>
                    <strong class="text-lg text-white">${percent(result.below100Rate)}</strong>
                </div>
            </div>
            <p class="text-[9px] text-slate-500 mt-3">
                Wins reset bet to ₹10; losses double the next bet. Simulation stops when
                the next bet exceeds available balance. Random simulation, not a future prediction.
            </p>
        </div>`;
}

window.__strategyHtmlCache = window.__strategyHtmlCache || {};
window.__strategyMetaCache = window.__strategyMetaCache || {};
window.__strategyCardsCache = window.__strategyCardsCache || {};

function makeStrategyHistoryCacheKey(records, timeframe) {
    const rows = Array.isArray(records) ? records : [];
    let hashA = 2166136261;
    let hashB = 5381;
    const add = value => {
        const part = String(value ?? "") + "\\u001f";
        for (let i = 0; i < part.length; i++) {
            const code = part.charCodeAt(i);
            hashA = Math.imul(hashA ^ code, 16777619);
            hashB = (Math.imul(hashB, 33) ^ code) >>> 0;
        }
    };

    for (const row of rows) {
        add(row?.period);
        add(row?.number);
        add(row?.color);
        add(row?.colour);
    }

    return "strategy-cards-v3:" + String(timeframe || "30s") + ":" + rows.length + ":" +
        (hashA >>> 0).toString(36) + ":" + hashB.toString(36);
}



function computeMasterCompressed(bsAll, colAll, numAll, sequence) {
    if (!sequence || sequence.length < 30 || !bsAll || !bsAll.length) return null;

    const last = sequence[sequence.length - 1];
    let curStreak = 0;
    for (let i = sequence.length - 1; i >= 0 && sequence[i] === last; i--) curStreak++;

    const getStreakBucket = (seq, endIndex) => {
        if (!seq || endIndex < 0 || endIndex >= seq.length) return 0;
        const value = seq[endIndex];
        let streak = 0;
        for (let i = endIndex; i >= 0 && seq[i] === value; i--) streak++;
        return streak === 1 ? "1" : streak <= 3 ? "2-3" : "4+";
    };

    const currentRegime = curStreak === 1 ? "1" :
        curStreak <= 3 ? "2-3" : "4+";

    const scoreModels = (list, baseline, regimeSequence = null) => {
        const scores = Object.create(null);
        const counts = Object.create(null);
        let eligibleModels = 0;

        for (const c of (list || [])) {
            if (c.next == null || c.next === "WAIT" || c.next === "—") continue;

            const pSeq = Array.isArray(c.passSeq) ? c.passSeq : [];
            const offset = regimeSequence ? regimeSequence.length - pSeq.length : 0;
            const from = Math.max(0, pSeq.length - 120);
            let wins = 0, tested = 0, regimeWins = 0, regimeTested = 0;

            for (let k = from; k < pSeq.length; k++) {
                if (typeof pSeq[k] !== "boolean") continue;
                const weight = Math.pow(0.985, pSeq.length - 1 - k);
                tested += weight;
                if (pSeq[k]) wins += weight;

                if (regimeSequence) {
                    const idx = offset + k;
                    if (idx >= 2 && idx < regimeSequence.length) {
                        const historicalRegime = getStreakBucket(
                            regimeSequence, idx - 1
                        );
                        if (historicalRegime === currentRegime) {
                            regimeTested += weight;
                            if (pSeq[k]) regimeWins += weight;
                        }
                    }
                }
            }

            // Never borrow overall results when the current regime
            // does not have enough independent historical evidence.
            if (regimeSequence) {
                if (regimeTested < 12) continue;
                tested = regimeTested;
                wins = regimeWins;
            }

            // Conservative minimum evidence and Bayesian shrinkage.
            if (tested < 15) continue;

            const posterior = (wins + baseline * 20) / (tested + 20);
            if (posterior <= baseline + 0.01) continue;

            eligibleModels++;
            const edgeWeight = (posterior - baseline) * 100;
            scores[c.next] = (scores[c.next] || 0) + edgeWeight;
            counts[c.next] = (counts[c.next] || 0) + 1;
        }

        const keys = Object.keys(scores).sort((a, b) => scores[b] - scores[a]);
        if (!keys.length || eligibleModels < 2) return null;

        const totalWeight = keys.reduce((sum, key) => sum + scores[key], 0);
        if (!totalWeight) return null;

        const pick = keys[0];
        return {
            pick,
            pct: ((scores[pick] / totalWeight) * 100).toFixed(1),
            votes: (counts[pick] || 0) + "/" + eligibleModels,
            regime: regimeSequence
                ? (currentRegime === "1" ? "CHOPPY" :
                   currentRegime === "2-3" ? "TREND" : "EXTREME")
                : "ALL"
        };
    };

    const bsMaster = scoreModels(bsAll, 0.5, sequence);
    const colMaster = scoreModels(colAll, 0.48);
    if (!bsMaster) return null;

    const wantBig = bsMaster.pick === "BIG";
    const wantCol = colMaster ? colMaster.pick : null;

    const allowedDigits = [0,1,2,3,4,5,6,7,8,9].filter(d => {
        if ((d >= 5) !== wantBig) return false;
        if (!wantCol) return true;
        if (wantCol === "VIOLET") return d === 0 || d === 5;
        if (wantCol === "RED") return d % 2 === 0;
        return d % 2 === 1;
    });

    const numVotes = Object.create(null);
    const numSupport = Object.create(null);

    for (const c of (numAll || [])) {
        const d = Number(c.next);
        if (!Number.isInteger(d) || !allowedDigits.includes(d)) continue;

        const pSeq = Array.isArray(c.passSeq) ? c.passSeq : [];
        const from = Math.max(0, pSeq.length - 120);
        let wins = 0, tested = 0;

        for (let k = from; k < pSeq.length; k++) {
            if (typeof pSeq[k] !== "boolean") continue;
            const weight = Math.pow(0.985, pSeq.length - 1 - k);
            tested += weight;
            if (pSeq[k]) wins += weight;
        }

        if (tested < 15) continue;
        const posterior = (wins + 0.1 * 20) / (tested + 20);
        if (posterior <= 0.11) continue;

        numVotes[d] = (numVotes[d] || 0) + (posterior - 0.1) * 100;
        numSupport[d] = (numSupport[d] || 0) + 1;
    }

    const matchedNum = Object.keys(numVotes)
        .filter(d => numSupport[d] >= 2)
        .sort((a, b) => numVotes[b] - numVotes[a])[0] ?? "—";

    return {
        bs: bsMaster.pick,
        bsPct: bsMaster.pct,
        bsVotes: bsMaster.votes,
        regime: bsMaster.regime,
        col: colMaster ? colMaster.pick : "—",
        colPct: colMaster ? colMaster.pct : "—",
        colVotes: colMaster ? colMaster.votes : "0/0",
        num: matchedNum
    };
}
function renderAiSignalBanner(aiLine, aiStrong) {
    const patEl = document.getElementById("detectedPattern");
    if (!patEl || !aiLine) return;
    let box = document.getElementById("aiSignalBanner");
    if (!box) {
        box = document.createElement("div");
        box.id = "aiSignalBanner";
        patEl.insertAdjacentElement("beforebegin", box);
    }
    box.className = aiStrong
        ? "mt-3 px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 text-xs font-bold"
        : "mt-3 px-3 py-2 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-xs font-semibold";
    box.textContent = aiLine;
}

function applyStrategyMeta(meta) {
    if (!meta) return;
    const tf = globalState.activeTimeframe || "30s";
    const liveReady = Boolean(
        window.__wingoLiveFeedOkByTimeframe &&
        window.__wingoLiveFeedOkByTimeframe[tf] === true &&
        Array.isArray(latestLiveWingoRecordsByTimeframe[tf]) &&
        latestLiveWingoRecordsByTimeframe[tf].length
    );
    // Strategy metadata is calculated from saved history; it must never overwrite
    // the live call while the current Worker feed is stale or unavailable.
    if (!liveReady) {
        // Preserve the separately labeled cached estimate already rendered by
        // the dashboard; metadata must not replace it with a dead-end WAIT.
        window.__wingoSignalStrength = "UNVERIFIED";
        window.__wingoActionHint = "ESTIMATE ONLY · LIVE ACTION DISABLED";
        return;
    }
    const sigEl = document.getElementById("signalBox");
    if (sigEl && meta.topBS) {
        sigEl.textContent = `${meta.topBS.next} · TOP (${(parseFloat(meta.topBS.rate) || 0).toFixed(1)}%)`;
        sigEl.className = "text-2xl font-black " + (meta.topBS.next === "BIG" ? "text-emerald-400" : "text-rose-400");
    }
    const patEl = document.getElementById("detectedPattern");
    if (patEl && meta.extra && !patEl.textContent.includes("Auto Top B/S:")) {
        patEl.textContent = meta.extra + "\n" + patEl.textContent;
    }
    if (meta.masterLine) {
        const patEl = document.getElementById("detectedPattern");
        let mBox = document.getElementById("masterCompressedBanner");
        if (!mBox && patEl) {
            mBox = document.createElement("div");
            mBox.id = "masterCompressedBanner";
            patEl.insertAdjacentElement("beforebegin", mBox);
        }
        if (mBox) {
            mBox.className = "mt-3 px-3 py-2.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-200 text-xs font-extrabold shadow-md";
            mBox.textContent = meta.masterLine;
        }
    }
    if (meta.aiLine) renderAiSignalBanner(meta.aiLine, meta.aiStrong);
    window.__wingoSignalStrength = meta.strength;
    window.__wingoActionHint = meta.actionHint;
    if (typeof updateWingoTimers === "function") updateWingoTimers();
}


window.__stratTableData = window.__stratTableData || {};
window.__stratTablePage = window.__stratTablePage || {};
function renderStratPageHtml(rows, page) {
    const safeRows = __sanitizeCardMetrics({ recent: rows }).recent;
    const pageSize = 50;
    const requestedPage = Number.isFinite(Number(page)) ? Math.floor(Number(page)) : 0;
    const totalPages = Math.max(1, Math.ceil(safeRows.length / pageSize));
    const cur = Math.max(0, Math.min(requestedPage, totalPages - 1));
    const slice = safeRows.slice(cur * pageSize, (cur + 1) * pageSize);
    const body = slice.map(r => `
        <tr class="border-t border-slate-800">
            <td class="px-2 py-1 font-mono">${escapeHtml(r.period || "—")}</td>
            <td class="px-2 py-1">${escapeHtml(r.signal || r.pred || "—")}</td>
            <td class="px-2 py-1">${escapeHtml(r.actual || "—")}</td>
            <td class="px-2 py-1 font-bold ${r.pass === true ? "text-emerald-400" : "text-rose-400"}">${r.pass === true ? "PASS" : "FAIL"}</td>
        </tr>`).join("");
    return { body, cur, totalPages,
        start: safeRows.length ? cur * pageSize + 1 : 0,
        end: Math.min(safeRows.length, (cur + 1) * pageSize) };
}
function turnStratPage(uid, delta) {
    const rows = window.__stratTableData[uid];
    if (!rows) return;
    const nextP = (window.__stratTablePage[uid] || 0) + delta;
    const info = renderStratPageHtml(rows, nextP);
    window.__stratTablePage[uid] = info.cur;
    const tb = document.getElementById("tb_" + uid);
    const lbl = document.getElementById("pg_" + uid);
    if (tb) tb.innerHTML = info.body || '<tr><td colspan="4">No history</td></tr>';
    if (lbl) lbl.textContent = `Page ${info.cur + 1}/${info.totalPages} (${info.start}-${info.end})`;
}

function renderWingoTimeAnalysis(records, timeframe) {
    const host = document.getElementById("strategyHistory");
    if (!host || !host.parentNode) return;
    let panel = document.getElementById("wingoTimeAnalysisPanel");
    if (!panel) {
        panel = document.createElement("section");
        panel.id = "wingoTimeAnalysisPanel";
        panel.className = "rounded-xl border border-cyan-900/60 bg-slate-950/80 p-3 mb-3 text-left";
        host.parentNode.insertBefore(panel, host);
    }
    const rows = (Array.isArray(records) ? records : []).filter(row =>
        row && Number.isFinite(Number(row.timestamp)) && Number(row.timestamp) > 0 &&
        Number.isInteger(Number(row.number)) && Number(row.number) >= 0 && Number(row.number) <= 9);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "device local time";
    const days = new Set();
    const buckets = Array.from({ length: 24 }, () => ({ n: 0, big: 0, small: 0 }));
    for (const row of rows) {
        const date = new Date(Number(row.timestamp));
        if (!Number.isFinite(date.getTime())) continue;
        days.add(date.getFullYear() + "-" + String(date.getMonth()+1).padStart(2,"0") + "-" + String(date.getDate()).padStart(2,"0"));
        const bucket = buckets[date.getHours()];
        bucket.n++;
        if (Number(row.number) >= 5) bucket.big++; else bucket.small++;
    }
    const eligible = buckets.map((bucket, hour) => {
        if (bucket.n < 30) return null;
        const bigRate = bucket.big / bucket.n;
        const side = bigRate >= 0.5 ? "BIG" : "SMALL";
        const wins = side === "BIG" ? bucket.big : bucket.small;
        const p = wins / bucket.n, z = 3.29, den = 1 + z*z/bucket.n;
        const centre = p + z*z/(2*bucket.n);
        const margin = z*Math.sqrt((p*(1-p)+z*z/(4*bucket.n))/bucket.n);
        return { hour, ...bucket, side, wins, rate: p*100, lower: (centre-margin)/den*100 };
    }).filter(Boolean).filter(item => item.lower > 50).sort((x,y) => y.lower-x.lower);
    const fmtHour = hour => String(hour).padStart(2,"0") + ":00–" + String((hour+1)%24).padStart(2,"0") + ":00";
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate()+1);
    const tomorrowLabel = tomorrow.toLocaleDateString(undefined,{weekday:"short",day:"numeric",month:"short"});
    if (days.size < 3 || rows.length < 300) {
        panel.innerHTML = '<strong class="text-xs text-cyan-300">HISTORICAL TIME-OF-DAY CHECK</strong><p class="text-[10px] text-amber-300 mt-2">Tomorrow (' + tomorrowLabel + '): insufficient timestamp data. Timestamped results: ' + rows.length + ' · Dates: ' + days.size + ' · ' + timezone + ' · ' + timeframe + '.</p><p class="text-[9px] text-slate-500 mt-1">Only genuine draw timestamps count; issue IDs and countdown text are not timestamps. No best-play hour will be invented.</p>';
        return;
    }
    if (!eligible.length) {
        panel.innerHTML = '<strong class="text-xs text-cyan-300">HISTORICAL TIME-OF-DAY CHECK</strong><p class="text-[10px] text-amber-300 mt-2">Tomorrow (' + tomorrowLabel + '): no hour passed the Bonferroni-adjusted 99.90% Wilson lower-bound check above 50% for either BIG or SMALL. No statistically supported best-play time.</p><p class="text-[9px] text-slate-500 mt-1">' + rows.length + ' timestamped results · ' + days.size + ' dates · ' + timezone + ' · descriptive history only.</p>';
        return;
    }
    const best = eligible[0];
    panel.innerHTML = '<strong class="text-xs text-cyan-300">HISTORICAL TIME-OF-DAY CHECK</strong><p class="text-[11px] text-slate-200 mt-2">Tomorrow (' + tomorrowLabel + ') strongest historical comparison: <b>' + fmtHour(best.hour) + '</b> · ' + best.side + ' ' + best.rate.toFixed(1) + '% (' + best.wins + '/' + best.n + ').</p><p class="text-[9px] text-slate-500 mt-1">Bonferroni-adjusted 99.90% Wilson lower bound ' + best.lower.toFixed(1) + '% · ' + rows.length + ' timestamped results · ' + days.size + ' dates · ' + timezone + '. Past variation can be noise; this is not a future guarantee or bet signal.</p>';
}

function renderStrategyHistory(records, baseBet) {
    const host = document.getElementById("strategyHistory");
    if (!host) return;
    window.__wingoLastCards = [];
    const tfKey = globalState?.activeTimeframe || "30s";
    const cacheKey = makeStrategyHistoryCacheKey(records, tfKey);
    if (window.__strategyHtmlCache[cacheKey]) {
        if (host.__akKey !== cacheKey || host.__akCnt !== host.childElementCount) {
            host.innerHTML = window.__strategyHtmlCache[cacheKey];
            host.__akKey = cacheKey; host.__akCnt = host.childElementCount;
        }
        window.__wingoLastCards = (window.__strategyCardsCache[cacheKey] || [])
            .map(__sanitizeCardMetrics);
        window.__wingoStrategyPredictionCandidates = window.__wingoLastCards.slice();
        renderWingoConsensusPanel(window.__wingoLastCards, records,
            Boolean(window.__wingoLiveFeedOkByTimeframe &&
                window.__wingoLiveFeedOkByTimeframe[tfKey] === true));
        applyStrategyMeta(window.__strategyMetaCache[cacheKey]);
        return;
    }

    // Expensive descriptive panels only run when the underlying history changes.
    renderWingoTimeAnalysis(records, tfKey);
    const patternHistory = (Array.isArray(records) ? records : [])
        .filter(row => row && /^\\d+$/.test(String(row.period)) &&
            Number.isInteger(Number(row.number)) && Number(row.number) >= 0 && Number(row.number) <= 9);
    if (window.WingoPatternMatch) window.WingoPatternMatch.render(patternHistory, tfKey);

    const valid = (Array.isArray(records) ? records : [])
        .filter(r =>
            r && /^\d+$/.test(String(r.period)) &&
            Number.isInteger(Number(r.number)) &&
            Number(r.number) >= 0 && Number(r.number) <= 9
        )
        .slice()
        .sort((a, b) => {
            const x = BigInt(a.period), y = BigInt(b.period);
            return x > y ? -1 : x < y ? 1 : 0;
        })
        .reverse();
    // Analyze the entire append-only archived history; do not silently cap
    // strategy training/evaluation at the latest 1,440/2,880 rounds.

    const estimatedPicks = estimateWingoHistoricalPicks(valid);
    const strategyLiveReady = Boolean(window.__wingoLiveFeedOkByTimeframe &&
        window.__wingoLiveFeedOkByTimeframe[tfKey] === true);

    // Derive colour from the digit so upstream single-colour fields cannot
    // erase the 0/5 violet overlap.
    const colourOf = r => getWingoColourForNumber(r.number);

    const configs = [
        ["Frequency 10", a => majority(a.slice(-10))],
        ["Frequency 20", a => majority(a.slice(-20))],
        ["Frequency 50", a => majority(a.slice(-50))],
        ["Weighted Recency", a => weighted(a.slice(-15))],
        ["Streak Following", a => streak(a, false)],
        ["Streak Reversal", a => streak(a, true)],
        ["Transition Matrix", a => transition(a)],
        ["N-Gram Pattern", a => ngram(a)],
        ["Momentum", a => momentum(a)],
        ["Mean Reversion", a => opposite(majority(a.slice(-10)))],
        ["Bayesian Estimate", a => bayesian(a.slice(-15), a)],
        ["Alternating Pattern", a => alternating(a)],
        ["3-Gram Pattern", a => ngramK(a, 3)],
        ["4-Gram Pattern", a => ngramK(a, 4)],
        ["2-Step Lag", a => lag2(a)],
        ["Triple Streak Break", a => streakN(a, 3)],
        ["Mean Reversion 20", a => opposite(majority(a.slice(-20)))],
        ["EMA Decay 30", a => emaDecay(a.slice(-30))],
        ["Mirror Symmetry", a => mirror(a)],
        ["5-Model Consensus", a => consensus(a)],
        ["Contrarian Vote", a => contrarian(a)],
        ["Volatility Switch", a => volatilitySwitch(a)],
        ["Streak 4+ Reversal", a => streakStrict(a, 4)],
        ["Unanimous 5-Vote", a => unanimousVote(a)],
        ["Trend 7/10 Filter", a => extremeFilter(a, 7)],
        ["Trend 8/10 Filter", a => extremeFilter(a, 8)],
        ["Trend 9/10 Filter", a => extremeFilter(a, 9)],
        ["Markov 2-Step", a => markov2Step(a)],
        ["CDM Dirichlet", a => cdmModel(a)],
        ["Overdue Cold Gap", a => overdueGap(a)],
        ["Z-Score Reversion", a => zScoreRevert(a)],
        ["SMA 5/20 Crossover", a => smaCrossover(a)],
        ["RSI(14) Reversal", a => rsiReversal(a)],
        ["Sliding Bandit 2026", a => slidingBandit(a)],
        ["Kalman Filter 2026", a => kalmanFilter(a)],
        ["Quant Council 80%", a => quantCouncil(a)],
        ["Entropy Regime 2026", a => entropyRegime(a)],
        ["Markov Regime 2026", a => markovRegime(a)],
        ["Fibonacci 8/13/21", a => fibBlend(a)],
        ["DEMA 5/15", a => demaCross(a)],
        ["3-Step Lag Echo", a => lag3(a)],
        ["Streak 5+ Exhaustion", a => streakStrict(a, 5)],
        ["Chi-Square Revert", a => chiSquareRevert(a)],
        ["Multi-Scale 5/10/20", a => multiScale(a)],
        ["Echo 100-Window", a => echo100(a)],
        ["Momentum Divergence", a => momDiverge(a)],
        ["Median Balance 30", a => opposite(majority(a.slice(-30)))],
        ["Meta-2026 Ensemble", a => meta2026(a)],
        ["Exact Pattern Echo", a => exactPatternEcho(a)],
        ["Cosine Vector Match", a => cosinePatternMatch(a)],
        ["Strong Signal 75%+", a => strongSignal75(a)],
        ["Triple-Lock Single", a => tripleLockSingle(a)],
        ["Ashk-1 · 3-Seq Exact", a => ashkSeq(a, 3)],
        ["Ashk-2 · 4-Seq Exact", a => ashkSeq(a, 4)],
        ["Ashk-3 · 5-Seq Exact", a => ashkSeq(a, 5)],
        ["Ashk-4 · 6-Seq Exact", a => ashkSeq(a, 6)],
        ["Ashk-5 · 7-Seq Deep", a => ashkSeq(a, 7)],
        ["Ashk-6 · 3-Seq Weighted", a => ashkWeighted(a, 3)],
        ["Ashk-7 · 4-Seq Latest", a => ashkLatest(a, 4)],
        ["Ashk-8 · 3-Seq Symmetry", a => ashkSymmetry(a, 3)],
        ["Ashk-9 · 4-Seq Skip-1", a => ashkSkipOne(a)],
        ["Ashk-10 · Multi-Seq Vote", a => ashkMultiVote(a)],
        ["Period-2Digit Cycle", (a, idx) => period2DigitCycle(a, idx)],
        ["Run-Length Echo", a => runLengthEcho(a)],
        ["Skip-2 Gap Pattern", a => skip2Pattern(a)],
        ["Even-Step Echo", a => step2Echo(a)],
        ["Staircase 1-2-3", a => staircasePattern(a)],
        ["Sandwich Block", a => sandwichBlock(a)],
        ["8-Seq Ultra-Deep", a => ashkSeq(a, 8)],
        ["Period-Mod10 Rhythm", (a, idx) => periodMod10(a, idx)],
        ["LZ78 Complexity Switch", a => lz78Switch(a)],
        ["Wald-Wolfowitz Runs", a => waldWolfowitz(a)],
        ["Mann-Kendall Trend", a => mannKendall(a)],
        ["CUSUM Change-Point", a => cusumRegime(a)],
        ["Shapelet 6-Match", a => shapeletMatch(a)],
        // 50 New Pattern-Matching Strategies
        ...[2, 9, 10, 11, 12, 13, 14, 15, 16].map(k => [`Pattern-Echo L${k}`, a => ashkSeq(a, k)]),
        ...[4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(lag => [`Lag-Echo ${lag}`, a => lagN(a, lag)]),
        ...[[1,3],[1,4],[1,5],[2,4],[2,5],[2,6],[3,5],[3,6],[1,6],[2,7]].map(([g1, g2]) => [`SkipMask (${g1},${g2})`, a => skipMask2(a, g1, g2)]),
        ...[3, 4, 5, 6, 7, 8, 9, 11, 12, 15, 20].map(m => [`Period-Mod ${m}`, (a, idx) => periodModN(a, idx, m)]),
        ["Pattern-Vote Alpha", a => majority([ashkSeq(a, 3), lagN(a, 5), skipMask2(a, 1, 3)].filter(Boolean))],
        ["Pattern-Vote Beta", a => majority([ashkSeq(a, 4), lagN(a, 7), skipMask2(a, 2, 5)].filter(Boolean))],
        ["Pattern-Vote Gamma", a => majority([ashkSeq(a, 6), runLengthEcho(a), shapeletMatch(a)].filter(Boolean))],
        ["Pattern-Vote Delta", a => majority([ashkLatest(a, 5), ashkWeighted(a, 4), step2Echo(a)].filter(Boolean))],
        ["Pattern-Vote Omega", a => majority([ashkSeq(a, 3), ashkSeq(a, 5), ashkSeq(a, 8), runLengthEcho(a), skip2Pattern(a)].filter(Boolean))],
        ["Pattern Weighted K4", a => ashkWeighted(a, 4)],
        ["Pattern Flip Opposite", a => opposite(ashkSeq(a, 4))],
        ["Pattern +1 Shift", a => patternShift(a, 1)],
        ["Pattern -1 Shift", a => patternShift(a, -1)],
        ["Pattern Offset ±1", a => patternOffsetPm1(a)],
        ["Pattern ±1 Hybrid Vote", a => majority([ashkSeq(a, 4), patternShift(a, 1), patternShift(a, -1), patternOffsetPm1(a)].filter(Boolean))],
        // 20 Ultra-Strict 90%-Threshold / Rare-Fire Strategies
        ["Strict-01 · Consensus 90%", a => strictConsensus(a, 0.90)],
        ["Strict-02 · Consensus 95%", a => strictConsensus(a, 0.95)],
        ["Strict-03 · 10/10 Trend Lock", a => strictSkew(a, 10, 10, true)],
        ["Strict-04 · 9/10 Fade Extreme", a => strictSkew(a, 10, 9, false)],
        ["Strict-05 · Streak 6+ Reversal", a => streakStrict(a, 6)],
        ["Strict-06 · Streak 7+ Reversal", a => streakStrict(a, 7)],
        ["Strict-07 · Echo 90% (K3)", a => strictEcho(a, 3, 4, 0.90)],
        ["Strict-08 · Echo 90% (K4)", a => strictEcho(a, 4, 3, 0.90)],
        ["Strict-09 · Echo 100% (K5)", a => strictEcho(a, 5, 2, 1.00)],
        ["Strict-10 · Z-Score 2.2+", a => strictZ(a, 20, 2.2)],
        ["Strict-11 · Z-Score 2.5+", a => strictZ(a, 25, 2.5)],
        ["Strict-12 · RSI(14) 85%+", a => strictRsi(a, 14, 0.85)],
        ["Strict-13 · Chi-Square 5.0+", a => strictChi(a, 30, 5.0)],
        ["Strict-14 · Cosine 90% Match", a => strictCosine(a, 0.90)],
        ["Strict-15 · Unanimous Ashk-5", a => strictUnanimousAshk(a)],
        ["Strict-16 · Unanimous Quant-5", a => strictUnanimousQuant(a)],
        ["Strict-17 · Streak4 + Echo90", a => strictDual(a)],
        ["Strict-18 · 10/12 Skew Fade", a => strictSkew(a, 12, 10, false)],
        ["Strict-19 · 13/15 Skew Fade", a => strictSkew(a, 15, 13, false)],
        ["Strict-20 · Mega-Lock 90%", a => strictMegaLock(a)],
        ["Scribd 5/10 Pivot", a => dragonRule(a, 5, true)],
        ["Period-Digit Cycle", (a, idx) => periodDigitCycle(a, idx)],
        // 20 Custom Adaptive Strategies
        ...[6, 7, 9, 11, 14, 16, 18, 22, 25, 35, 40, 60].map(w => [`Custom Window ${w}`, a => majority(a.slice(-w))]),
        ["Custom Cross 3/12", a => crossWin(a, 3, 12)],
        ["Custom Cross 4/16", a => crossWin(a, 4, 16)],
        ["Custom Cross 6/24", a => crossWin(a, 6, 24)],
        ["Custom Cross 8/32", a => crossWin(a, 8, 32)],
        ...[0.70, 0.80, 0.90, 0.95].map(d => [`Custom Decay ${Math.round(d*100)}`, a => decayRate(a.slice(-20), d)]),
        // 20 World Quant & Statistical Tricks
        ["Quant Hurst Persist", a => hurstFollow(a, true)],
        ["Quant Hurst Revert", a => hurstFollow(a, false)],
        ["Quant Z-Score 1.0", a => zThresh(a, 1.0)],
        ["Quant Z-Score 1.2", a => zThresh(a, 1.2)],
        ["Quant Z-Score 1.8", a => zThresh(a, 1.8)],
        ["Quant RSI(7) Fade", a => rsiN(a, 7)],
        ["Quant RSI(10) Fade", a => rsiN(a, 10)],
        ["Quant RSI(21) Fade", a => rsiN(a, 21)],
        ["Quant Bollinger 15", a => zThresh(a.slice(-15), 1.3)],
        ["Quant Bollinger 20", a => zThresh(a.slice(-20), 1.4)],
        ["Quant Median 12", a => opposite(majority(a.slice(-12)))],
        ["Quant Median 16", a => opposite(majority(a.slice(-16)))],
        ["Quant Median 24", a => opposite(majority(a.slice(-24)))],
        ["Quant Median 32", a => opposite(majority(a.slice(-32)))],
        ["Quant Gini Imbalance", a => giniRevert(a)],
        ["Quant Variance Ratio", a => varRatio(a)],
        ["Quant Laplace K1", a => laplaceMarkov(a, 1)],
        ["Quant Laplace K2", a => laplaceMarkov(a, 2)],
        ["Quant Laplace K3", a => laplaceMarkov(a, 3)],
        ["Quant Mom Accel", a => momAccel(a)],
        // 20 YouTube / Classic Wingo Pattern Tricks
        ["YT Dragon Follow 3+", a => dragonRule(a, 3, false)],
        ["YT Dragon Break 4+", a => dragonRule(a, 4, true)],
        ["YT ABAB Ping-Pong", a => ababRule(a)],
        ["YT AABB Twin-Pair", a => aabbRule(a)],
        ["YT AAB Mirror", a => aabRule(a)],
        ["YT ABB Mirror", a => abbRule(a)],
        ["YT 2-1-2 Rhythm", a => rhythm212(a)],
        ["YT 3-1-3 Rhythm", a => rhythm313(a)],
        ["YT Odd-Pos Majority", a => majority(a.filter((_, idx) => idx % 2 === 1).slice(-15))],
        ["YT Even-Pos Majority", a => majority(a.filter((_, idx) => idx % 2 === 0).slice(-15))],
        ["YT Last-3 Majority", a => majority(a.slice(-3))],
        ["YT Cluster Break 3", a => dragonRule(a, 3, true)],
        ["YT Gap-2 Snap", a => gapSnap(a, 2)],
        ["YT Gap-3 Snap", a => gapSnap(a, 3)],
        ["YT Hot-5 Follow", a => majority(a.slice(-5))],
        ["YT Cold-5 Rebound", a => opposite(majority(a.slice(-5)))],
        ["YT Mid-15 Balance", a => opposite(majority(a.slice(-15)))],
        ["YT Tri-Vote 3/7/15", a => majority([majority(a.slice(-3)), majority(a.slice(-7)), majority(a.slice(-15))].filter(Boolean))],
        ["YT Quad-Vote 4-32", a => majority([majority(a.slice(-4)), majority(a.slice(-8)), majority(a.slice(-16)), majority(a.slice(-32))].filter(Boolean))],
        ["YT 4-Step Weighted", a => decayRate([a[a.length-4], a[a.length-8], a[a.length-12]].filter(Boolean), 0.7) || lagN(a, 4)],
        // Missing methods added only after checking the existing registry:
        ["Markov 5-Step", a => window.WingoStrategyAlgorithms.markovOrder(a, 5)],
        ["Variable-Order Markov", a => window.WingoStrategyAlgorithms.variableOrderMarkov(a, 5)],
        ["PPM Context Model", a => window.WingoStrategyAlgorithms.ppmContext(a, 5)],
        ["DTW Sequence Match", a => window.WingoStrategyAlgorithms.dtwMatch(a, 8)],
        ["MACD 12/26", a => window.WingoStrategyAlgorithms.macdSignal(a, 12, 26, 9)],
        ["Autocorrelation Lag-1", a => window.WingoStrategyAlgorithms.autocorrelationLag(a, 1)],
        ["Period Digit-Sum Cycle", (a, idx) => {
            const target = idx < valid.length ? valid[idx].period :
                String(BigInt(valid[valid.length - 1].period) + 1n);
            return window.WingoStrategyAlgorithms.periodCycle(a, valid.slice(0, idx).map(r => r.period), target, "digitSum") || majority(a.slice(-10));
        }],
        ["Period Last-Digit Cycle", (a, idx) => {
            const target = idx < valid.length ? valid[idx].period :
                String(BigInt(valid[valid.length - 1].period) + 1n);
            return window.WingoStrategyAlgorithms.periodCycle(a, valid.slice(0, idx).map(r => r.period), target, "lastDigit") || majority(a.slice(-10));
        }],
        ["Period Odd/Even Cycle", (a, idx) => {
            const target = idx < valid.length ? valid[idx].period :
                String(BigInt(valid[valid.length - 1].period) + 1n);
            return window.WingoStrategyAlgorithms.periodCycle(a, valid.slice(0, idx).map(r => r.period), target, "parity") || majority(a.slice(-10));
        }]
    ];

    function strategySlug(name) {
        const text = String(name || "").trim().toLowerCase();
        const base = text.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "strategy";
        let hash = 2166136261;
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return base + "-" + (hash >>> 0).toString(36);
    }

    function crossWin(a, sW, lW) {
        if (a.length < lW) return majority(a);
        const sArr = a.slice(-sW), lArr = a.slice(-lW), cats = [...new Set(lArr)];
        return cats.sort((x, y) => (sArr.filter(v => v === y).length / sW - lArr.filter(v => v === y).length / lW) - (sArr.filter(v => v === x).length / sW - lArr.filter(v => v === x).length / lW))[0] || majority(sArr);
    }
    function decayRate(a, d) {
        const sc = {};
        a.forEach((x, i) => sc[x] = (sc[x] || 0) + Math.pow(d, a.length - 1 - i));
        return Object.keys(sc).sort((x, y) => sc[y] - sc[x])[0] || null;
    }
    function hurstFollow(a, persist) {
        const w = a.slice(-16);
        if (w.length < 8) return majority(w);
        let runs = 1;
        for (let i = 1; i < w.length; i++) if (w[i] !== w[i - 1]) runs++;
        const trending = runs < w.length * 0.45;
        return (persist ? trending : !trending) ? w[w.length - 1] : opposite(w[w.length - 1]);
    }
    function zThresh(a, zMin) {
        const w = a.slice(-20);
        if (w.length < 10) return majority(w);
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const c0 = w.filter(x => x === cats[0]).length;
        const z = (c0 - w.length / 2) / Math.sqrt(w.length * 0.25);
        if (z >= zMin) return cats[1];
        if (z <= -zMin) return cats[0];
        return majority(w);
    }
    function rsiN(a, n) {
        const w = a.slice(-n);
        if (w.length < 5) return majority(w);
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const r = w.filter(x => x === cats[0]).length / w.length;
        return r >= 0.7 ? cats[1] : r <= 0.3 ? cats[0] : majority(w);
    }
    function giniRevert(a) {
        const w = a.slice(-18);
        if (w.length < 6) return majority(w);
        const top = majority(w);
        return (w.filter(x => x === top).length / w.length) >= 0.66 ? opposite(top) : top;
    }
    function varRatio(a) {
        const w = a.slice(-12);
        if (w.length < 6) return majority(w);
        let same = 0;
        for (let i = 1; i < w.length; i++) if (w[i] === w[i - 1]) same++;
        return same >= (w.length - 1) * 0.55 ? w[w.length - 1] : opposite(w[w.length - 1]);
    }
    function laplaceMarkov(a, k) {
        if (a.length <= k) return majority(a);
        const pat = a.slice(-k).join("|"), f = [];
        for (let i = 0; i < a.length - k; i++) if (a.slice(i, i + k).join("|") === pat) f.push(a[i + k]);
        return f.length ? majority(f) : majority(a.slice(-12));
    }
    function momAccel(a) {
        if (a.length < 9) return majority(a);
        const m3 = majority(a.slice(-3)), m9 = majority(a.slice(-9));
        return m3 === m9 ? m3 : opposite(m9);
    }
    function dragonRule(a, minLen, rev) {
        if (!a.length) return null;
        const last = a[a.length - 1];
        let c = 0;
        for (let i = a.length - 1; i >= 0 && a[i] === last; i--) c++;
        return c >= minLen ? (rev ? opposite(last) : last) : majority(a.slice(-7));
    }
    function ababRule(a) {
        if (a.length >= 4 && a[a.length-1] === a[a.length-3] && a[a.length-2] === a[a.length-4] && a[a.length-1] !== a[a.length-2]) return a[a.length-2];
        return majority(a.slice(-6));
    }
    function aabbRule(a) {
        if (a.length >= 4 && a[a.length-1] === a[a.length-2] && a[a.length-3] === a[a.length-4] && a[a.length-1] !== a[a.length-3]) return opposite(a[a.length-1]);
        return majority(a.slice(-8));
    }
    function aabRule(a) {
        if (a.length >= 3 && a[a.length-2] === a[a.length-3] && a[a.length-1] !== a[a.length-2]) return a[a.length-1];
        return majority(a.slice(-7));
    }
    function abbRule(a) {
        if (a.length >= 3 && a[a.length-1] === a[a.length-2] && a[a.length-3] !== a[a.length-1]) return opposite(a[a.length-1]);
        return majority(a.slice(-7));
    }
    function rhythm212(a) {
        if (a.length >= 5 && a[a.length-1] === a[a.length-2] && a[a.length-4] === a[a.length-5] && a[a.length-3] !== a[a.length-1]) return opposite(a[a.length-1]);
        return transition(a);
    }
    function rhythm313(a) {
        if (a.length >= 4 && a[a.length-1] === a[a.length-2] && a[a.length-2] === a[a.length-3]) return opposite(a[a.length-1]);
        return majority(a.slice(-9));
    }
    function lagN(a, n) {
        if (a.length <= n) return majority(a);
        const t = a[a.length - n], f = [];
        for (let i = 0; i < a.length - n; i++) if (a[i] === t) f.push(a[i + n]);
        return f.length ? majority(f) : majority(a.slice(-10));
    }
    function gapSnap(a, g) {
        if (a.length < g + 2) return majority(a);
        const last = a[a.length - 1];
        return a.slice(-g).every(x => x === last) ? opposite(last) : last;
    }

    function tripleLockSingle(a) {
        if (a.length < 50) return null;
        const t1 = majority(a.slice(-50));
        const t2 = markov2Step(a);
        const q1 = kalmanFilter(a);
        const q2 = cdmModel(a);
        const p1 = exactPatternEcho(a) || cosinePatternMatch(a);
        if (!t1 || !t2 || !q1 || !q2 || !p1) return null;
        return (t1 === t2 && t1 === q1 && t1 === q2 && t1 === p1) ? t1 : null;
    }

    function exactPatternEcho(a) {
        for (const k of [5, 4, 3]) {
            if (a.length < k + 10) continue;
            const tail = a.slice(-k).join("|");
            const nextVals = [];
            for (let i = 0; i < a.length - k; i++) {
                if (a.slice(i, i + k).join("|") === tail) nextVals.push(a[i + k]);
            }
            if (nextVals.length >= 2) {
                const top = majority(nextVals);
                const agree = nextVals.filter(v => v === top).length / nextVals.length;
                if (agree >= 0.75) return top;
            }
        }
        return null;
    }

    function cosinePatternMatch(a) {
        const w = 8;
        if (a.length < w + 15) return null;
        const cats = [...new Set(a.slice(-30))];
        if (cats.length < 2) return cats[0] || null;
        const ref = cats[0];
        const vec = arr => arr.map(x => (x === ref ? 1 : -1));
        const cur = vec(a.slice(-w));
        const scores = {};
        for (let i = 0; i < a.length - w; i++) {
            const win = vec(a.slice(i, i + w));
            let dot = 0;
            for (let j = 0; j < w; j++) dot += cur[j] * win[j];
            const sim = dot / w;
            if (sim >= 0.75) {
                const nxt = a[i + w];
                scores[nxt] = (scores[nxt] || 0) + sim;
            }
        }
        const keys = Object.keys(scores);
        if (!keys.length) return null;
        return keys.sort((x, y) => scores[y] - scores[x])[0];
    }

    function strongSignal75(a) {
        const votes = [
            markov2Step(a),
            cdmModel(a),
            kalmanFilter(a),
            slidingBandit(a),
            exactPatternEcho(a),
            cosinePatternMatch(a)
        ].filter(Boolean);
        if (votes.length < 4) return null;
        const top = majority(votes);
        return (votes.filter(v => v === top).length / votes.length) >= 0.75 ? top : null;
    }

    function fibBlend(a) {
        const votes = [majority(a.slice(-8)), majority(a.slice(-13)), majority(a.slice(-21))].filter(Boolean);
        return majority(votes);
    }

    function demaCross(a) {
        if (a.length < 15) return majority(a);
        const ema = (arr, k) => {
            const scores = {};
            arr.forEach((x, i) => scores[x] = (scores[x] || 0) + Math.pow(1 - 2 / (k + 1), arr.length - 1 - i));
            return scores;
        };
        const fast = ema(a.slice(-5), 5), slow = ema(a.slice(-15), 15);
        const cats = [...new Set(a.slice(-15))];
        return cats.sort((x, y) => ((fast[y] || 0) - (slow[y] || 0)) - ((fast[x] || 0) - (slow[x] || 0)))[0] || majority(a);
    }

    function lag3(a) {
        if (a.length < 4) return majority(a);
        const t = a[a.length - 3], f = [];
        for (let i = 0; i < a.length - 3; i++) if (a[i] === t) f.push(a[i + 3]);
        return majority(f) || majority(a.slice(-10));
    }

    function chiSquareRevert(a) {
        const w = a.slice(-30);
        if (w.length < 30) return null;
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const c0 = w.filter(x => x === cats[0]).length;
        const c1 = w.length - c0;
        const exp = w.length / 2;
        const chi2 = ((c0 - exp) ** 2) / exp + ((c1 - exp) ** 2) / exp;
        if (chi2 < 2.5) return null;
        return c0 > c1 ? cats[1] : cats[0];
    }

    function multiScale(a) {
        return majority([majority(a.slice(-5)), majority(a.slice(-10)), majority(a.slice(-20))].filter(Boolean));
    }

    function echo100(a) {
        const w = a;
        if (w.length < 10) return majority(w);
        const pat = w.slice(-3).join("|"), f = [];
        for (let i = 0; i < w.length - 3; i++) {
            if (w.slice(i, i + 3).join("|") === pat) f.push(w[i + 3]);
        }
        return f.length ? majority(f) : null;
    }

    function momDiverge(a) {
        if (a.length < 12) return majority(a);
        const m5 = majority(a.slice(-5)), m12 = majority(a.slice(-12));
        return m5 === m12 ? m5 : opposite(m5);
    }

    function meta2026(a) {
        return majority([slidingBandit(a), kalmanFilter(a), markov2Step(a)].filter(Boolean));
    }

    function slidingBandit(a) {
        if (a.length < 15) return majority(a);
        const arms = [
            x => majority(x.slice(-10)),
            x => weighted(x.slice(-15)),
            x => transition(x),
            x => ngram(x),
            x => emaDecay(x.slice(-20))
        ];
        const w = 12;
        const start = Math.max(5, a.length - w);
        let bestArm = arms[0], bestScore = -1;
        for (const arm of arms) {
            let hits = 0, tot = 0;
            for (let i = start; i < a.length; i++) {
                const pred = arm(a.slice(0, i));
                if (pred != null) { tot++; if (pred === a[i]) hits++; }
            }
            const score = (hits + 1) / (tot + 2);
            if (score > bestScore) { bestScore = score; bestArm = arm; }
        }
        return bestArm(a);
    }

    function kalmanFilter(a) {
        const w = a.slice(-25);
        if (w.length < 6) return majority(w);
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return cats[0];
        let x = 0, pVar = 1, q = 0.08, r = 0.35;
        for (const v of w) {
            const z = v === cats[0] ? 1 : -1;
            pVar += q;
            const k = pVar / (pVar + r);
            x = x + k * (z - x);
            pVar = (1 - k) * pVar;
        }
        return x >= 0 ? cats[0] : cats[1];
    }

    function quantCouncil(a) {
        const votes = [
            majority(a.slice(-10)),
            weighted(a.slice(-15)),
            transition(a),
            ngram(a),
            momentum(a),
            emaDecay(a.slice(-20)),
            markov2Step(a),
            smaCrossover(a)
        ].filter(Boolean);
        if (votes.length < 6) return null;
        const top = majority(votes);
        const agree = votes.filter(v => v === top).length;
        return agree / votes.length >= 0.75 ? top : null;
    }

    function entropyRegime(a) {
        const w = a.slice(-12);
        if (w.length < 6) return majority(a);
        const counts = {};
        w.forEach(x => counts[x] = (counts[x] || 0) + 1);
        let h = 0;
        for (const c of Object.values(counts)) {
            const prob = c / w.length;
            h -= prob * Math.log2(prob);
        }
        return h >= 0.95 ? opposite(w[w.length - 1]) : majority(w);
    }

    function markovRegime(a) {
        const w = a.slice(-10);
        if (w.length < 6) return majority(a);
        let flips = 0;
        for (let i = 1; i < w.length; i++) if (w[i] !== w[i - 1]) flips++;
        const flipRate = flips / (w.length - 1);
        if (flipRate <= 0.35) return w[w.length - 1];
        if (flipRate >= 0.65) return opposite(w[w.length - 1]);
        return markov2Step(a);
    }

    function markov2Step(a) {
        if (a.length < 4) return majority(a);
        const last1 = a[a.length - 1];
        const last2 = a[a.length - 2];
        const scores = {};
        for (let i = 0; i < a.length - 1; i++) {
            if (a[i] === last1) scores[a[i + 1]] = (scores[a[i + 1]] || 0) + 1;
        }
        for (let i = 0; i < a.length - 2; i++) {
            if (a[i] === last2) scores[a[i + 2]] = (scores[a[i + 2]] || 0) + 0.8;
        }
        return Object.keys(scores).sort((x, y) => scores[y] - scores[x] || String(x).localeCompare(String(y)))[0] || majority(a.slice(-10));
    }

    function cdmModel(a) {
        if (!a.length) return null;
        const cats = [...new Set(a)];
        const alpha = 2;
        const recent = a.slice(-25);
        const scores = {};
        cats.forEach(c => {
            const fullC = a.filter(x => x === c).length;
            const recC = recent.filter(x => x === c).length;
            scores[c] = (recC + alpha * ((fullC + 1) / (a.length + cats.length))) / (recent.length + alpha);
        });
        return cats.sort((x, y) => scores[y] - scores[x] || String(x).localeCompare(String(y)))[0] || null;
    }

    function overdueGap(a) {
        if (a.length < 5) return majority(a);
        const cats = [...new Set(a.slice(-30))];
        let best = null, maxGap = -1;
        for (const c of cats) {
            const idx = a.lastIndexOf(c);
            const gap = idx === -1 ? a.length : (a.length - 1 - idx);
            if (gap > maxGap) { maxGap = gap; best = c; }
        }
        return maxGap >= 2 ? best : opposite(a[a.length - 1]);
    }

    function zScoreRevert(a) {
        const w = a.slice(-20);
        if (w.length < 20) return null;
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const c0 = w.filter(x => x === cats[0]).length;
        const mean = 10;
        const std = Math.sqrt(20 * 0.5 * 0.5);
        const z = (c0 - mean) / std;
        if (z >= 1.5) return cats[1];
        if (z <= -1.5) return cats[0];
        return null;
    }

    function smaCrossover(a) {
        if (a.length < 20) return majority(a);
        const s5 = a.slice(-5);
        const s20 = a.slice(-20);
        const cats = [...new Set(s20)];
        let best = cats[0], bestDiff = -999;
        for (const c of cats) {
            const r5 = s5.filter(x => x === c).length / 5;
            const r20 = s20.filter(x => x === c).length / 20;
            if (r5 - r20 > bestDiff) { bestDiff = r5 - r20; best = c; }
        }
        return best || majority(s5);
    }

    function rsiReversal(a) {
        const w = a.slice(-14);
        if (w.length < 14) return null;
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const ratio = w.filter(x => x === cats[0]).length / 14;
        if (ratio >= 0.71) return cats[1];
        if (ratio <= 0.29) return cats[0];
        return null;
    }

    function streakStrict(a, minStreak) {
        if (!a.length) return null;
        const last = a[a.length - 1];
        let count = 0;
        for (let i = a.length - 1; i >= 0 && a[i] === last; i--) count++;
        return count >= minStreak ? opposite(last) : null;
    }

    function unanimousVote(a) {
        const votes = [
            majority(a.slice(-10)),
            weighted(a.slice(-15)),
            transition(a),
            ngram(a),
            momentum(a)
        ].filter(Boolean);
        if (votes.length < 5) return null;
        return votes.every(v => v === votes[0]) ? votes[0] : null;
    }

    function extremeFilter(a, minCount) {
        const w = a.slice(-10);
        if (w.length < 10) return null;
        const counts = {};
        w.forEach(x => counts[x] = (counts[x] || 0) + 1);
        const top = Object.keys(counts).sort((x, y) => counts[y] - counts[x])[0];
        return counts[top] >= minCount ? top : null;
    }

    function ngramK(a, k) {
        if (a.length < k + 2) return ngram(a);
        const pat = a.slice(-k).join("|");
        const following = [];
        for (let i = 0; i < a.length - k; i++) {
            if (a.slice(i, i + k).join("|") === pat) following.push(a[i + k]);
        }
        return following.length >= (k >= 4 ? 1 : 2) ? majority(following) : ngram(a);
    }

    function lag2(a) {
        if (a.length < 3) return majority(a);
        const target = a[a.length - 2];
        const following = [];
        for (let i = 0; i < a.length - 2; i++) {
            if (a[i] === target) following.push(a[i + 2]);
        }
        return majority(following) || majority(a.slice(-10));
    }

    function streakN(a, limit) {
        if (!a.length) return null;
        const last = a[a.length - 1];
        let count = 0;
        for (let i = a.length - 1; i >= 0 && a[i] === last; i--) count++;
        return count >= limit ? opposite(last) : last;
    }

    function emaDecay(a) {
        const scores = {};
        a.forEach((x, i) => {
            scores[x] = (scores[x] || 0) + Math.pow(0.85, a.length - 1 - i);
        });
        return Object.keys(scores).sort((x, y) =>
            scores[y] - scores[x] || String(x).localeCompare(String(y))
        )[0] || null;
    }

    function mirror(a) {
        if (a.length >= 3 && a[a.length - 2] === a[a.length - 3] && a[a.length - 1] !== a[a.length - 2]) {
            return a[a.length - 1];
        }
        if (a.length >= 3 && a[a.length - 1] === a[a.length - 2] && a[a.length - 3] !== a[a.length - 1]) {
            return a[a.length - 3];
        }
        return transition(a);
    }

    function consensus(a) {
        const votes = [
            majority(a.slice(-10)),
            weighted(a.slice(-15)),
            transition(a),
            ngram(a),
            momentum(a)
        ].filter(Boolean);
        return majority(votes);
    }

    function contrarian(a) {
        const votes = [
            majority(a.slice(-10)),
            weighted(a.slice(-15)),
            transition(a),
            ngram(a),
            momentum(a)
        ].filter(Boolean);
        const top = majority(votes);
        const topCount = votes.filter(v => v === top).length;
        return topCount >= 4 ? opposite(top) : top;
    }

    function volatilitySwitch(a) {
        const w = a.slice(-10);
        if (w.length < 4) return majority(a);
        let flips = 0;
        for (let i = 1; i < w.length; i++) {
            if (w[i] !== w[i - 1]) flips++;
        }
        const last = w[w.length - 1];
        return flips / (w.length - 1) >= 0.6 ? opposite(last) : last;
    }


    function periodDigitCycle(a, idx) {
        if (!valid || !valid.length || idx == null) return majority(a.slice(-10));
        const targetDigit = idx < valid.length
            ? String(valid[idx].period).slice(-1)
            : String((BigInt(valid[valid.length - 1].period) + 1n)).slice(-1);
        const matches = [];
        for (let j = 0; j < a.length && j < valid.length; j++) {
            if (String(valid[j].period).slice(-1) === targetDigit) matches.push(a[j]);
        }
        return matches.length >= 3 ? majority(matches) : majority(a.slice(-10));
    }

    function ashkSeq(a, maxK) {
        for (let k = maxK; k >= 2; k--) {
            if (a.length <= k + 1) continue;
            const pat = a.slice(-k).join("|"), hits = [];
            for (let i = 0; i < a.length - k; i++) {
                if (a.slice(i, i + k).join("|") === pat) hits.push(a[i + k]);
            }
            if (hits.length) return majority(hits);
        }
        return transition(a);
    }
    function ashkWeighted(a, k) {
        if (a.length <= k + 1) return transition(a);
        const pat = a.slice(-k).join("|"), sc = {};
        for (let i = 0; i < a.length - k; i++) {
            if (a.slice(i, i + k).join("|") === pat) {
                const v = a[i + k];
                sc[v] = (sc[v] || 0) + (1 + i / a.length);
            }
        }
        const keys = Object.keys(sc);
        return keys.length ? keys.sort((x, y) => sc[y] - sc[x])[0] : ashkSeq(a, k - 1);
    }
    function ashkLatest(a, maxK) {
        for (let k = maxK; k >= 2; k--) {
            if (a.length <= k + 1) continue;
            const pat = a.slice(-k).join("|");
            for (let i = a.length - k - 1; i >= 0; i--) {
                if (a.slice(i, i + k).join("|") === pat) return a[i + k];
            }
        }
        return transition(a);
    }
    function ashkSymmetry(a, k) {
        if (a.length <= k + 1) return transition(a);
        const invPat = a.slice(-k).map(opposite).join("|"), hits = [];
        for (let i = 0; i < a.length - k; i++) {
            if (a.slice(i, i + k).join("|") === invPat) hits.push(opposite(a[i + k]));
        }
        return hits.length ? majority(hits) : ashkSeq(a, k);
    }
    function ashkSkipOne(a) {
        if (a.length < 6) return ashkSeq(a, 3);
        const t0 = a[a.length - 4], t2 = a[a.length - 2], t3 = a[a.length - 1], hits = [];
        for (let i = 0; i < a.length - 4; i++) {
            if (a[i] === t0 && a[i + 2] === t2 && a[i + 3] === t3) hits.push(a[i + 4]);
        }
        return hits.length ? majority(hits) : ashkSeq(a, 3);
    }
    function ashkMultiVote(a) {
        return majority([
            ashkSeq(a, 3),
            ashkSeq(a, 4),
            ashkSeq(a, 5),
            ashkWeighted(a, 3),
            ashkLatest(a, 4)
        ].filter(Boolean));
    }

    function period2DigitCycle(a, idx) {
        if (!valid || !valid.length || idx == null) return majority(a.slice(-10));
        const target = idx < valid.length
            ? String(valid[idx].period).slice(-2)
            : String((BigInt(valid[valid.length - 1].period) + 1n)).slice(-2);
        const hits = [];
        for (let j = 0; j < a.length && j < valid.length; j++) {
            if (String(valid[j].period).slice(-2) === target) hits.push(a[j]);
        }
        return hits.length >= 2 ? majority(hits) : periodDigitCycle(a, idx);
    }
    function runLengthEcho(a) {
        if (a.length < 10) return transition(a);
        const cur = a[a.length - 1];
        let curRun = 0;
        for (let i = a.length - 1; i >= 0 && a[i] === cur; i--) curRun++;
        const hits = [];
        let run = 1;
        for (let i = 1; i < a.length - 1; i++) {
            if (a[i] === a[i - 1]) run++;
            else run = 1;
            if (a[i] === cur && run === curRun) hits.push(a[i + 1]);
        }
        return hits.length ? majority(hits) : transition(a);
    }
    function skip2Pattern(a) {
        if (a.length < 7) return ashkSeq(a, 3);
        const t0 = a[a.length - 4], t3 = a[a.length - 1], hits = [];
        for (let i = 0; i < a.length - 4; i++) {
            if (a[i] === t0 && a[i + 3] === t3) hits.push(a[i + 4]);
        }
        return hits.length ? majority(hits) : ashkSeq(a, 3);
    }
    function step2Echo(a) {
        if (a.length < 8) return majority(a);
        const p1 = a[a.length - 2], p2 = a[a.length - 4], p3 = a[a.length - 6], hits = [];
        for (let i = 6; i < a.length - 2; i++) {
            if (a[i - 2] === p1 && a[i - 4] === p2 && a[i - 6] === p3) hits.push(a[i]);
        }
        return hits.length ? majority(hits) : lag2(a);
    }
    function staircasePattern(a) {
        if (a.length < 6) return transition(a);
        const last = a[a.length - 1];
        let r1 = 0;
        for (let i = a.length - 1; i >= 0 && a[i] === last; i--) r1++;
        if (r1 >= 3) return opposite(last);
        return r1 === 2 ? last : transition(a);
    }
    function sandwichBlock(a) {
        if (a.length < 6) return transition(a);
        const cur = a[a.length - 1];
        if (a[a.length - 2] === cur && a[a.length - 3] !== cur && a[a.length - 4] === a[a.length - 3]) {
            return opposite(cur);
        }
        return ashkSeq(a, 4);
    }
    function periodMod10(a, idx) {
        if (!a.length) return null;
        const mod = (idx != null ? idx : a.length) % 10;
        const hits = [];
        for (let j = mod; j < a.length; j += 10) hits.push(a[j]);
        return hits.length >= 3 ? majority(hits) : majority(a.slice(-10));
    }

    function lz78Switch(a) {
        const w = a.slice(-24);
        if (w.length < 8) return majority(w);
        const dict = new Set();
        let cur = "";
        for (const ch of w) {
            cur += ch + "|";
            if (!dict.has(cur)) { dict.add(cur); cur = ""; }
        }
        const norm = (dict.size * Math.log2(w.length)) / w.length;
        return norm < 0.85 ? ashkSeq(a, 4) : opposite(majority(w.slice(-10)));
    }
    function waldWolfowitz(a) {
        const w = a.slice(-20);
        if (w.length < 8) return majority(w);
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const n1 = w.filter(x => x === cats[0]).length, n2 = w.length - n1;
        if (!n1 || !n2) return opposite(w[0]);
        let runs = 1;
        for (let i = 1; i < w.length; i++) if (w[i] !== w[i - 1]) runs++;
        const exp = (2 * n1 * n2) / (n1 + n2) + 1;
        return runs < exp ? w[w.length - 1] : opposite(w[w.length - 1]);
    }
    function mannKendall(a) {
        const w = a.slice(-15);
        if (w.length < 6) return majority(w);
        const ref = w[w.length - 1];
        const vals = w.map(x => (x === ref ? 1 : 0));
        let S = 0;
        for (let i = 0; i < vals.length - 1; i++) {
            for (let j = i + 1; j < vals.length; j++) S += Math.sign(vals[j] - vals[i]);
        }
        return S >= 0 ? ref : opposite(ref);
    }
    function cusumRegime(a) {
        const w = a.slice(-20);
        if (w.length < 6) return majority(w);
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return cats[0];
        let sPos = 0, sNeg = 0;
        for (const x of w) {
            const v = x === cats[0] ? 0.5 : -0.5;
            sPos = Math.max(0, sPos + v - 0.1);
            sNeg = Math.max(0, sNeg - v - 0.1);
        }
        return sPos >= sNeg ? cats[0] : cats[1];
    }
    function shapeletMatch(a) {
        const k = 6;
        if (a.length < k + 10) return ashkSeq(a, 3);
        const tail = a.slice(-k), hits = [];
        for (let i = 0; i < a.length - k; i++) {
            let diff = 0;
            for (let j = 0; j < k && diff <= 1; j++) if (a[i + j] !== tail[j]) diff++;
            if (diff <= 1) hits.push(a[i + k]);
        }
        return hits.length ? majority(hits) : ashkSeq(a, 3);
    }

    function skipMask2(a, g1, g2) {
        if (a.length <= g2 + 1) return transition(a);
        const v1 = a[a.length - g1], v2 = a[a.length - g2], hits = [];
        for (let i = g2; i < a.length; i++) {
            if (a[i - g1] === v1 && a[i - g2] === v2) hits.push(a[i]);
        }
        return hits.length ? majority(hits) : ashkSeq(a, 3);
    }
    function periodModN(a, idx, m) {
        if (!a.length) return null;
        const mod = (idx != null ? idx : a.length) % m, hits = [];
        for (let j = mod; j < a.length; j += m) hits.push(a[j]);
        return hits.length >= 3 ? majority(hits) : majority(a.slice(-10));
    }

    function patternShift(a, delta) {
        const base = ashkSeq(a, 3);
        if (base == null) return null;
        if (/^[0-9]$/.test(String(base))) {
            return String((Number(base) + delta + 10) % 10);
        }
        return delta < 0 ? opposite(base) : base;
    }
    function patternOffsetPm1(a) {
        const k = 3;
        if (a.length <= k + 2) return ashkSeq(a, 3);
        const pat = a.slice(-k).join("|"), hits = [];
        for (let i = 1; i < a.length - k - 1; i++) {
            if (a.slice(i, i + k).join("|") === pat) {
                hits.push(a[i + k - 1], a[i + k], a[i + k + 1]);
            }
        }
        return hits.length ? majority(hits) : ashkSeq(a, 3);
    }

    function strictConsensus(a, minPct) {
        const votes = [
            majority(a.slice(-10)), majority(a.slice(-20)), majority(a.slice(-50)),
            weighted(a.slice(-15)), transition(a), ngram(a), markov2Step(a),
            cdmModel(a), kalmanFilter(a), slidingBandit(a)
        ].filter(Boolean);
        if (votes.length < 8) return null;
        const top = majority(votes);
        return (votes.filter(v => v === top).length / votes.length) >= minPct ? top : null;
    }
    function strictSkew(a, win, minC, follow) {
        const w = a.slice(-win);
        if (w.length < win) return null;
        const top = majority(w);
        if (w.filter(x => x === top).length < minC) return null;
        return follow ? top : opposite(top);
    }
    function strictEcho(a, k, minHits, minAgree) {
        if (a.length < k + 15) return null;
        const pat = a.slice(-k).join("|"), hits = [];
        for (let i = 0; i < a.length - k; i++) {
            if (a.slice(i, i + k).join("|") === pat) hits.push(a[i + k]);
        }
        if (hits.length < minHits) return null;
        const top = majority(hits);
        return (hits.filter(v => v === top).length / hits.length) >= minAgree ? top : null;
    }
    function strictZ(a, win, zMin) {
        const w = a.slice(-win);
        if (w.length < win) return null;
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const c0 = w.filter(x => x === cats[0]).length;
        const z = (c0 - win / 2) / Math.sqrt(win * 0.25);
        if (z >= zMin) return cats[1];
        if (z <= -zMin) return cats[0];
        return null;
    }
    function strictRsi(a, n, thresh) {
        const w = a.slice(-n);
        if (w.length < n) return null;
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const r = w.filter(x => x === cats[0]).length / n;
        if (r >= thresh) return cats[1];
        if (r <= 1 - thresh) return cats[0];
        return null;
    }
    function strictChi(a, win, minChi) {
        const w = a.slice(-win);
        if (w.length < win) return null;
        const cats = [...new Set(w)].slice(0, 2);
        if (cats.length < 2) return opposite(w[0]);
        const c0 = w.filter(x => x === cats[0]).length, c1 = win - c0, exp = win / 2;
        const chi = ((c0 - exp) ** 2) / exp + ((c1 - exp) ** 2) / exp;
        return chi >= minChi ? (c0 > c1 ? cats[1] : cats[0]) : null;
    }
    function strictCosine(a, minSim) {
        const w = 8;
        if (a.length < w + 20) return null;
        const cats = [...new Set(a.slice(-30))];
        if (cats.length < 2) return null;
        const ref = cats[0], vec = arr => arr.map(x => (x === ref ? 1 : -1)), cur = vec(a.slice(-w));
        const hits = [];
        for (let i = 0; i < a.length - w; i++) {
            const win = vec(a.slice(i, i + w));
            let dot = 0;
            for (let j = 0; j < w; j++) dot += cur[j] * win[j];
            if (dot / w >= minSim) hits.push(a[i + w]);
        }
        if (hits.length < 3) return null;
        const top = majority(hits);
        return (hits.filter(v => v === top).length / hits.length) >= 0.90 ? top : null;
    }
    function strictUnanimousAshk(a) {
        const v = [ashkSeq(a, 3), ashkSeq(a, 4), ashkSeq(a, 5), ashkWeighted(a, 3), ashkLatest(a, 4)].filter(Boolean);
        return v.length === 5 && v.every(x => x === v[0]) ? v[0] : null;
    }
    function strictUnanimousQuant(a) {
        const v = [markov2Step(a), cdmModel(a), kalmanFilter(a), slidingBandit(a), waldWolfowitz(a)].filter(Boolean);
        return v.length === 5 && v.every(x => x === v[0]) ? v[0] : null;
    }
    function strictDual(a) {
        const s = streakStrict(a, 4), e = strictEcho(a, 3, 3, 0.85);
        return s && e && s === e ? s : null;
    }
    function strictMegaLock(a) {
        const c1 = strictConsensus(a, 0.90), c2 = strictUnanimousAshk(a), c3 = strictUnanimousQuant(a);
        return c1 && c2 && c3 && c1 === c2 && c1 === c3 ? c1 : null;
    }
    function majority(a) {
        if (!a.length) return null;
        const counts = {};
        a.forEach(x => counts[x] = (counts[x] || 0) + 1);
        return Object.keys(counts).sort((x, y) =>
            counts[y] - counts[x] || String(x).localeCompare(String(y))
        )[0];
    }

    function opposite(x) {
        if (x === "BIG") return "SMALL";
        if (x === "SMALL") return "BIG";
        if (x === "RED") return "GREEN";
        if (x === "GREEN") return "RED";
        if (/^[0-9]$/.test(String(x))) return String(9 - Number(x));
        return x;
    }

    function weighted(a) {
        let scores = {};
        a.forEach((x, i) => {
            scores[x] = (scores[x] || 0) + i + 1;
        });
        return Object.keys(scores).sort((x, y) =>
            scores[y] - scores[x] || String(x).localeCompare(String(y))
        )[0] || null;
    }

    function streak(a, reverse) {
        if (!a.length) return null;
        const last = a[a.length - 1];
        let count = 0;
        for (let i = a.length - 1; i >= 0 && a[i] === last; i--) count++;
        return reverse && count >= 2 ? opposite(last) : last;
    }

    function transition(a) {
        if (a.length < 2) return majority(a);
        const last = a[a.length - 1];
        const following = [];
        for (let i = 0; i < a.length - 1; i++) {
            if (a[i] === last) following.push(a[i + 1]);
        }
        return majority(following) || majority(a.slice(-10));
    }

    function ngram(a) {
        if (a.length < 3) return majority(a);
        const pattern = a.slice(-2).join("|");
        const following = [];
        for (let i = 0; i < a.length - 2; i++) {
            if (a[i] + "|" + a[i + 1] === pattern)
                following.push(a[i + 2]);
        }
        return following.length >= 2
            ? majority(following) : majority(a.slice(-10));
    }

    function momentum(a) {
        if (a.length < 10) return majority(a);
        const recent = a.slice(-5);
        const previous = a.slice(-10, -5);
        const r = recent.filter(x => x === a[a.length - 1]).length;
        const p = previous.filter(x => x === a[a.length - 1]).length;
        return r >= p ? majority(recent) : majority(previous);
    }

    function bayesian(a, priorSeq) {
        if (!a.length) return null;
        const priorCounts = {};
        const full = Array.isArray(priorSeq) && priorSeq.length ? priorSeq : a;
        full.forEach(x => priorCounts[x] = (priorCounts[x] || 0) + 1);
        const recentCounts = {};
        a.forEach(x => recentCounts[x] = (recentCounts[x] || 0) + 1);
        const categories = [...new Set([...full, ...a])];
        const scores = {};
        categories.forEach(c => {
            const priorRate = ((priorCounts[c] || 0) + 1) / (full.length + categories.length);
            const recentRate = ((recentCounts[c] || 0) + 1) / (a.length + categories.length);
            scores[c] = priorRate * 0.4 + recentRate * 0.6;
        });
        categories.sort((x, y) => scores[y] - scores[x] || String(x).localeCompare(String(y)));
        return categories[0] || null;
    }

    function alternating(a) {
        if (a.length >= 4) {
            const last = a.slice(-4);
            if (last[0] === last[2] && last[1] === last[3] &&
                last[0] !== last[1]) return opposite(last[3]);
        }
        return majority(a.slice(-10));
    }

    function makeCards(label, sequence, customConfigs = configs) {
        if (sequence.length < 21) return [];

        const marketKey = label.indexOf("NUMBER") >= 0 ? "NUMBER" : label === "COLOUR" ? "COLOUR" : "BIG_SMALL";
        const marketRegistry = new Map((window.WingoStrategyRegistry || [])
            .filter(entry => entry.market === marketKey)
            .map(entry => [entry.name, entry]));
        const selectedRegistry = customConfigs.map(([name, fallbackPredictor]) =>
            marketRegistry.get(name) || {
                id: marketKey.toLowerCase() + ":" + strategySlug(name),
                name, predict: fallbackPredictor
            }
        );
        return selectedRegistry.map(entry => {
            const name = entry.name;
            const predictor = entry.predict;
            const strategyId = entry.id;
            let tested = 0;
            let wins = 0;
            const recent = [];
            const passSeq = [];
            const signalSeq = [];

            const startI = Math.max(20, sequence.length - 300);
            for (let i = startI; i < sequence.length; i++) {
                const past = sequence.slice(Math.max(0, i - 120), i);
                const signal = predictor(past, i);
                const actual = sequence[i];
                signalSeq.push(signal == null ? null : String(signal));
                if (signal == null) { passSeq.push(null); continue; }

                tested++;
                const actualNum = Number(valid[i].number);
                const pass = label === "COLOUR"
                    ? colourSignalMatchesNumber(signal, actualNum)
                    : signal === actual;
                if (pass) wins++;
                passSeq.push(pass);

                if (i >= sequence.length - 300) {
                    const dispActual = label === "COLOUR"
                        ? (actualNum === 0 ? "RED/VIOLET" : actualNum === 5 ? "GREEN/VIOLET" : actual)
                        : actual;
                    recent.push({
                        period: String(valid[i].period),
                        signal,
                        actual: dispActual,
                        pass
                    });
                }
            }

            const rawNext = predictor(sequence, sequence.length);
            const last10Recent = recent.slice(-10);
            const recentWins = last10Recent.filter(r => r.pass).length;
            // Never reverse a prediction using the same recent results
            // that are used to evaluate its historical performance.
            const reverseNeeded = false;
            const reversed = false;
            const next = rawNext;
            const rate = tested ? wins / tested * 100 : null;
            const recentRate = last10Recent.length
                ? recentWins / last10Recent.length * 100 : null;

            return {
                label,
                name,
                strategyId,
                next,
                rawNext,
                reverseNeeded,
                reversed,
                recentWins,
                recentRate,
                tested,
                wins,
                losses: tested - wins,
                rate,
                recent,
                passSeq,
                signalSeq
            };
        });
    }

    const sizeSequence = valid.map(r =>
        Number(r.number) >= 5 ? "BIG" : "SMALL"
    );

    const colourSequence = valid.map(colourOf);
    const numberSequence = valid.map(r => String(r.number));

    const numNgram = (a, k) => {
        if (a.length < k + 2) return null;
        const pat = a.slice(-k).join("|"), f = [];
        for (let i = 0; i < a.length - k; i++) {
            if (a.slice(i, i + k).join("|") === pat) f.push(a[i + k]);
        }
        return f.length ? majority(f) : majority(a.slice(-20));
    };
    const numLag = (a, lag) => {
        if (a.length <= lag) return majority(a);
        const t = a[a.length - lag], f = [];
        for (let i = 0; i < a.length - lag; i++) if (a[i] === t) f.push(a[i + lag]);
        return f.length ? majority(f) : majority(a.slice(-20));
    };
    const numOverdue = a => {
        let best = "0", maxGap = -1;
        for (let d = 0; d <= 9; d++) {
            const ds = String(d);
            const idx = a.lastIndexOf(ds);
            const gap = idx === -1 ? a.length : (a.length - 1 - idx);
            if (gap > maxGap) { maxGap = gap; best = ds; }
        }
        return best;
    };
    const numDouble = a => {
        if (a.length < 4) return majority(a);
        if (a[a.length - 1] === a[a.length - 2]) return numNgram(a, 2);
        return numLag(a, 1);
    };
    const numMirror = a => {
        if (a.length >= 3 && a[a.length - 1] === a[a.length - 3]) return a[a.length - 2];
        return numLag(a, 2);
    };

    const numberConfigs = [
        ["3-Digit Repeat", a => numNgram(a, 3)],
        ["2-Digit Repeat", a => numNgram(a, 2)],
        ["1-Step Digit Echo", a => numLag(a, 1)],
        ["2-Step Digit Echo", a => numLag(a, 2)],
        ["3-Step Digit Echo", a => numLag(a, 3)],
        ["Hot Digit 20", a => majority(a.slice(-20))],
        ["Hot Digit 50", a => majority(a.slice(-50))],
        ["Overdue Cold Digit", a => numOverdue(a)],
        ["Double-Repeat Trigger", a => numDouble(a)],
        ["Mirror Digit A-B-A", a => numMirror(a)],
        ["Modulus Sum-2 %10", a => a.length >= 2 ? String((Number(a[a.length-1]) + Number(a[a.length-2])) % 10) : "0"],
        ["Modulus Sum-3 %10", a => a.length >= 3 ? String((Number(a[a.length-1]) + Number(a[a.length-2]) + Number(a[a.length-3])) % 10) : "0"]
    ];

    const bsAll = makeCards("BIG / SMALL", sizeSequence).map(__sanitizeCardMetrics);
    const colAll = makeCards("COLOUR", colourSequence).map(__sanitizeCardMetrics);
    const numCapableConfigs = configs.filter(([name]) =>
        name.startsWith("Ashk-") ||
        name.startsWith("Pattern-Echo") ||
        name.startsWith("Lag-Echo") ||
        name.startsWith("Period-") ||
        name.includes("Pattern") ||
        name.includes("Frequency") ||
        name.includes("Transition") ||
        name.includes("N-Gram") ||
        name.includes("Markov") ||
        name.includes("CDM") ||
        name.includes("DTW") ||
        name.includes("MACD") ||
        name.includes("Autocorrelation")
    );
    const numAll = makeCards("NUMBER (0–9)", numberSequence, numCapableConfigs).map(__sanitizeCardMetrics);
    const numExtra = makeCards("NUMBER (0–9)", numberSequence, numberConfigs).map(__sanitizeCardMetrics);

    // Single inspectable registry for the dashboard's card strategies and the
    // binary walk-forward ensemble models. IDs are stable and market-scoped.
    const familyForStrategy = name => {
        const n = String(name || "").toLowerCase();
        if (/frequency|hot digit|cold digit|overdue/.test(n)) return "frequency-gap";
        if (/bayesian|laplace|dirichlet/.test(n)) return "bayesian-smoothing";
        if (/markov|n-gram|transition|ppm|cdm/.test(n)) return "markov-context";
        if (/pattern|echo|mirror|shapelet|cosine|dtw|abab|aabb|rhythm|skipmask/.test(n)) return "pattern-match";
        if (/streak|run-length|dragon|cluster|alternat/.test(n)) return "streak-transition";
        if (/rsi|ema|sma|dema|macd|bollinger|fibonacci|momentum|median|cross/.test(n)) return "technical-indicator";
        if (/hurst|kalman|entropy|volatility|cusum|chi-square|z-score|mann|wald|gini|variance|autocorrelation/.test(n)) return "statistical-regime";
        if (/period|digit|modulus/.test(n)) return "period-digit";
        if (/consensus|vote|ensemble|council|meta|strict|triple-lock|stacking/.test(n)) return "ensemble-consensus";
        return "heuristic";
    };
    const registryRows = [];
    const registryIds = new Set();
    const addRegistryRows = (market, rows) => rows.forEach(([name, predict]) => {
        const id = market.toLowerCase() + ":" + strategySlug(name);
        if (registryIds.has(id)) return;
        registryIds.add(id);
        registryRows.push({
            id, name, market, family: familyForStrategy(name),
            parameters: { numericParameters: (String(name).match(/\\d+(?:\\.\\d+)?/g) || []).map(Number) },
            predict, source: "existing-card-strategy"
        });
    });
    addRegistryRows("BIG_SMALL", configs);
    addRegistryRows("COLOUR", configs);
    addRegistryRows("NUMBER", numCapableConfigs);
    addRegistryRows("NUMBER", numberConfigs);
    (Array.isArray(window.STRATEGY_REGISTRY) ? window.STRATEGY_REGISTRY : []).forEach(model => {
        const id = "BIG_SMALL:binary-" + String(model.id || strategySlug(model.name));
        if (registryIds.has(id)) return;
        registryIds.add(id);
        registryRows.push({
            id, name: model.name, market: "BIG_SMALL",
            family: /logistic|naive|perceptron|stump|stacking/i.test(model.name) ? "machine-learning" : "binary-model",
            parameters: {}, predict: model.predict, source: "walk-forward-binary-model"
        });
    });
    window.WingoStrategyRegistry = registryRows;

    const bsByName = Object.fromEntries(bsAll.map(c => [c.name, c]));
    const colByName = Object.fromEntries(colAll.map(c => [c.name, c]));
    const numByName = Object.fromEntries([...numAll, ...numExtra].map(c => [c.name, c]));

    const allCards = [
        ...bsAll,
        ...colAll,
        ...numAll,
        ...numExtra
    ].map(c => {
        const base = c.label === "NUMBER (0–9)" ? 10 : c.label === "COLOUR" ? 48 : 50;
        const edge = (parseFloat(c.rate) || 0) - base;
        return __sanitizeCardMetrics({ ...c, edge });
    }).sort((a, b) =>
        b.edge - a.edge ||
        (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0) ||
        (b.recentWins || 0) - (a.recentWins || 0)
    );
    if (!allCards.length) {
        allCards.push(
            { name: "Historical B/S Estimate", label: "BIG / SMALL", next: estimatedPicks.size,
                estimatedSize: estimatedPicks.size, wins: 0, losses: 0, tested: 0, rate: 50,
                estimatePct: estimatedPicks.sizePct, estimateSource: estimatedPicks.source, estimateOnly: true, recent: [] },
            { name: "Historical Colour Estimate", label: "COLOUR", next: estimatedPicks.colour,
                estimatedColour: estimatedPicks.colour, wins: 0, losses: 0, tested: 0, rate: 33.3,
                estimatePct: estimatedPicks.colourPct, estimateSource: estimatedPicks.source, estimateOnly: true, recent: [] },
            { name: "Historical Number Estimate", label: "NUMBER (0–9)", next: String(estimatedPicks.number),
                estimatedNumber: estimatedPicks.number, wins: 0, losses: 0, tested: 0, rate: 10,
                estimatePct: estimatedPicks.numberPct, estimateSource: estimatedPicks.source, estimateOnly: true, recent: [] }
        );
    }
    // Deduplicate by the full walk-forward signal stream, not coincidental totals.
    const seenSig = new Set();
    const uniqueCards = allCards.filter(c => {
        const predictions = Array.isArray(c.signalSeq)
            ? c.signalSeq.map(v => v == null ? "-" : String(v)).join(",") : "";
        const sig = [c.label, c.next, predictions].join("|");
        if (seenSig.has(sig)) return false;
        seenSig.add(sig);
        return true;
    });
    const MIN_RATE = { "BIG / SMALL": 50, "COLOUR": 50, "NUMBER (0–9)": 50 };
    // Record every eligible strategy (not only the limited cards shown in the UI).
    // This pool is used only for verified live next-period predictions.
    window.__wingoStrategyPredictionCandidates = allCards.filter(card =>
        ["BIG / SMALL", "COLOUR", "NUMBER (0–9)"].includes(card.label) &&
        card.hasModelPick === true && card.estimateOnly !== true &&
        card.next !== null && card.next !== undefined &&
        String(card.next).trim() !== "" && String(card.next).toUpperCase() !== "WAIT"
    ).map(__sanitizeCardMetrics);
    const filteredCards = uniqueCards.filter(c =>
        (c.tested || 0) >= 50 &&
        Number.isFinite(Number(c.rate)) &&
        Number(c.rate) >= (MIN_RATE[c.label] ?? 52)
    ).sort((a, b) =>
        b.edge - a.edge ||
        (parseFloat(b.rate) || 0) - (parseFloat(a.rate) || 0)
    );
    const normalizedDisplayPool = allCards.map(__sanitizeCardMetrics).map(card => {
        const baseline = /NUMBER/i.test(card.label) ? estimatedPicks.numberPct :
            /COLOUR/i.test(card.label) ? estimatedPicks.colourPct : estimatedPicks.sizePct;
        const next = card.hasModelPick && card.next && card.next !== "WAIT" ? card.next :
            /NUMBER/i.test(card.label) ? String(estimatedPicks.number) :
            /COLOUR/i.test(card.label) ? estimatedPicks.colour : estimatedPicks.size;
        const estimatePct = card.hasModelPick && Number.isFinite(Number(card.estimatePct))
            ? card.estimatePct : baseline;
        return { ...card, next, estimatePct,
            estimateSource: card.estimateSource || (valid.length ? "CACHED EST." : "PRIOR EST."),
            estimateOnly: card.estimateOnly === true || card.hasModelPick !== true };
    });
    const takeLabel = (label, limit) => {
        const validated = normalizedDisplayPool.filter(card =>
            card.label === label &&
            (card.tested || 0) >= 50 &&
            Number.isFinite(Number(card.rate)) &&
            Number(card.rate) >= (MIN_RATE[label] ?? 50));
        return validated.slice(0, limit);
    };
    // Show every strategy/market analysis. Eligibility filters remain separate
    // and are used only for live consensus, never to hide historical strategy cards.
    const activeDisplayCards = [
        ...takeLabel("BIG / SMALL", 40),
        ...takeLabel("COLOUR", 10),
        ...takeLabel("NUMBER (0–9)", 10)
    ];
    const cards = normalizedDisplayPool;
    window.__wingoLastCards = cards.map(__sanitizeCardMetrics);
    renderWingoConsensusPanel(activeDisplayCards, valid, Boolean(window.__wingoLiveFeedOkByTimeframe &&
        window.__wingoLiveFeedOkByTimeframe[tfKey] === true));
    const hiddenWeakCount = 0;

    if (!cards.length) {
        host.innerHTML =
            '<p class="text-xs text-slate-400">No strategy analyses are available yet. Waiting for valid history.</p>';
        return;
    }

    const latestPeriod = valid.length ? String(valid[valid.length - 1].period) : "";
    const period = latestPeriod
        ? (BigInt(latestPeriod) + 1n)
            .toString().padStart(latestPeriod.length, "0")
        : "Waiting";


    // Restore the original 7/10, 8/10 and 9/10 BIG/SMALL analysis.
    // Walk-forward: each historical signal uses only its preceding 10 results.
    const thresholdRows = {};

    for (const threshold of [7, 8, 9]) {
        const rows = [];

        for (let i = 10; i < valid.length; i++) {
            const sample = valid.slice(i - 10, i);
            const big = sample.filter(r => Number(r.number) >= 5).length;
            const small = 10 - big;
            const signal = big >= threshold ? "BIG" :
                small >= threshold ? "SMALL" : "WAIT";

            if (signal === "WAIT") continue;

            const actual = Number(valid[i].number) >= 5 ? "BIG" : "SMALL";
            rows.push({
                period: String(valid[i].period),
                signal,
                actual,
                pass: signal === actual
            });
        }

        thresholdRows[threshold] = rows;
    }

    const latestTen = valid.slice(-10);
    const nextBig = latestTen.filter(r => Number(r.number) >= 5).length;
    const nextSmall = latestTen.length - nextBig;

    const fallbackSignal = nextBig === nextSmall
        ? (latestTen.length && Number(latestTen[latestTen.length - 1].number) >= 5 ? "BIG" : "SMALL")
        : nextBig > nextSmall ? "BIG" : "SMALL";

    const nextPeriod = valid.length
        ? (BigInt(valid[valid.length - 1].period) + 1n)
            .toString().padStart(String(valid[valid.length - 1].period).length, "0")
        : "Awaiting live period";

    const nextThresholdSignals = [7, 8, 9].map(threshold => {
        let signal = fallbackSignal;
        if (latestTen.length === 10) {
            if (nextBig >= threshold) signal = "BIG";
            else if (nextSmall >= threshold) signal = "SMALL";
        }
        return { threshold, signal };
    });

    const strategyAgreement = calculateWingoConsensusWeightage(activeDisplayCards, valid);
    const activeSignals = activeDisplayCards.filter(c => !c.estimateOnly && c.next && c.next !== "WAIT");
    const bestBS = activeSignals.find(c => c.label === "BIG / SMALL");
    const bestCol = activeSignals.find(c => c.label === "COLOUR");
    // Keep markets independent: digit predictions must never be converted
    // into or ranked as BIG/SMALL or colour recommendations.
    const pickedMarkets = [bestBS, bestCol].filter(Boolean);
    const topMarketSignals = [
        ...pickedMarkets,
        ...activeSignals.filter(c =>
            c.label !== "NUMBER (0–9)" && !pickedMarkets.includes(c)
        )
    ].slice(0, 2);
    const bsActive = activeDisplayCards.filter(c => c.label === "BIG / SMALL" && !c.estimateOnly && c.next && c.next !== "WAIT");
    const bigVotes = bsActive.filter(c => c.next === "BIG").length;
    const smallVotes = bsActive.filter(c => c.next === "SMALL").length;
    const bsConsensus = bsActive.length
        ? (bigVotes >= smallVotes
            ? `BIG ${bigVotes}/${bsActive.length} (${(bigVotes / bsActive.length * 100).toFixed(0)}%)`
            : `SMALL ${smallVotes}/${bsActive.length} (${(smallVotes / bsActive.length * 100).toFixed(0)}%)`)
        : estimatedPicks.size + " " + formatWingoPct(estimatedPicks.sizePct) + " · " + estimatedPicks.source;

    const thresholdPanel = `
        <div class="rounded-xl border border-cyan-800 bg-slate-900 p-3 mb-3">
            <strong class="text-sm text-cyan-300">TOP 2 MARKET ESTIMATES · NEXT ROUND</strong>
            <p class="text-[10px] text-slate-400 mt-1">
                Period ${nextPeriod} · B/S estimate: ${bsConsensus} · Top eligible B/S and Colour strategies
            </p>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
                ${topMarketSignals.map((item, idx) => {
                    const sigCol = item.next === "BIG" || item.next === "GREEN"
                        ? "text-emerald-400"
                        : item.next === "SMALL" || item.next === "RED"
                            ? "text-rose-400" : "text-violet-400";
                    return `
                    <div class="rounded-lg bg-slate-950 border border-slate-800 p-2.5 text-center">
                        <p class="text-[10px] text-cyan-300 font-bold">#${idx + 1} · ${escapeHtml(item.name)}</p>
                        <p class="text-[9px] text-slate-400">${escapeHtml(item.label)}</p>
                        <p class="font-black text-base ${sigCol} mt-1">${escapeHtml(item.next || "WAIT")}</p>
                        <p class="text-[10px] text-emerald-300 font-bold mt-0.5">${(parseFloat(item.rate) || 0).toFixed(1)}% win · <span class="text-cyan-300">${item.edge >= 0 ? "+" : ""}${(item.edge || 0).toFixed(1)}% edge</span></p>
                        <p class="text-[9px] text-slate-500">Last 10: ${item.recentWins}/10</p>
                    </div>`;
                }).join("")}
            </div>
            <p class="text-[9px] text-slate-500 mt-2">
                Historical win rate ranking only; no future outcome is guaranteed.
            </p>
        </div>
        <div class="mb-3">
            <strong class="text-sm text-slate-200">SEPARATE 7/10, 8/10 & 9/10 HISTORICAL ANALYSIS</strong>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 mt-2">
                ${[7, 8, 9].map(threshold => {
                    const rows = thresholdRows[threshold] || [];
                    const wins = rows.filter(r => r.pass).length;
                    const losses = rows.length - wins;
                    const rate = rows.length ? (wins / rows.length * 100).toFixed(1) : "50.0";
                    const recentRows = __sanitizeCardMetrics({ recent: rows }).recent;
                    const recent = recentRows.slice(-20).reverse().map(r => `
                        <tr class="border-t border-slate-800">
                            <td class="px-1 py-1.5 font-mono" title="${escapeHtml(r.period)}">${escapeHtml(String(r.period).slice(-6))}</td>
                            <td class="px-1 py-1.5">${escapeHtml(r.signal || r.pred || "—")}</td>
                            <td class="px-1 py-1.5">${escapeHtml(r.actual || "—")}</td>
                            <td class="px-1 py-1.5 font-bold ${r.pass === true ? "text-emerald-400" : "text-rose-400"}">${r.pass === true ? "PASS" : "FAIL"}</td>
                        </tr>
                    `).join("");

                    return `
                        <div class="rounded-lg border border-slate-700 bg-slate-950 p-3">
                            <div class="flex justify-between gap-2">
                                <strong class="text-xs text-slate-200">Trend ${threshold}/10</strong>
                                <strong class="text-xs text-cyan-300">${rate}% ${rows.length ? "hit rate" : "prior baseline"}</strong>
                            </div>
                            <p class="text-[10px] text-slate-400 mt-1">
                                PASS ${wins} · FAIL ${losses} · Signals ${rows.length}
                                · <span class="whitespace-nowrap">WAIT ${Math.max(0, valid.length - 10 - rows.length)}</span>
                            </p>
                            <div class="overflow-x-auto max-h-60 overflow-y-auto mt-2">
                                <table class="w-full text-left text-[9px]">
                                    <thead class="text-slate-500"><tr>
                                        <th class="px-1 py-1">Period</th>
                                        <th class="px-1 py-1">Signal</th>
                                        <th class="px-1 py-1">Actual</th>
                                        <th class="px-1 py-1">Result</th>
                                    </tr></thead>
                                    <tbody>${recent || '<tr><td colspan="4" class="p-2 text-slate-500">No historical rows yet · 50.0% prior baseline</td></tr>'}</tbody>
                                </table>
                            </div>
                        </div>`;
                }).join("")}
            </div>
        </div>`;

    const html = cards.map((c, index) => {
        const signalClass = c.next === "BIG" || c.next === "GREEN"
            ? "text-emerald-400"
            : c.next === "SMALL" || c.next === "RED"
                ? "text-rose-400" : "text-violet-400";

        const mainUid = "m_" + tfKey + "_" + index;
        const mainRevRows = c.recent.slice().reverse();
        window.__stratTableData[mainUid] = mainRevRows;
        window.__stratTablePage[mainUid] = 0;
        const mainPg = renderStratPageHtml(mainRevRows, 0);
        const recent = mainPg.body;
        const last50Wins = c.recent.slice(-50).filter(r => r.pass).length;
        const last50Len = Math.min(50, c.recent.length);

        return `
            <div class="rounded-lg border border-slate-700 bg-slate-900 p-3">
                <div class="flex justify-between gap-2">
                    <strong class="text-xs text-slate-200">#${index + 1} · ${escapeHtml(c.name || "Unnamed strategy")}</strong>
                    <span class="text-[10px] font-bold text-emerald-300 whitespace-nowrap shrink-0">${(parseFloat(c.rate) || 0).toFixed(1)}% (${c.edge >= 0 ? "+" : ""}${(c.edge || 0).toFixed(1)}%) · ${escapeHtml(c.label || "Analysis")}</span>
                </div>
                <p class="text-[10px] text-slate-500 mt-1">NEXT · ${period}</p>
                <p class="font-black text-lg ${signalClass} mt-1">${escapeHtml(c.next)} · ${formatWingoPct(c.estimatePct)} <span class="text-[9px] text-amber-300">${escapeHtml(c.estimateSource)}</span></p>
                <div class="mt-1.5 text-[9px] text-slate-400">ACTIVE MARKET · ${escapeHtml(c.label)} · ${escapeHtml(c.estimateSource)}</div>
                <p class="text-[9px] text-slate-400 mt-1">
                    RAW: ${escapeHtml(c.rawNext || "WAIT")} · LAST 50: ${last50Wins}/${last50Len} PASS (last 10)
                    · ${c.reversed ? "REVERSED" : c.reverseNeeded ? "NO VALID OPPOSITE" : "ORIGINAL"}
                </p>
                <div class="grid grid-cols-3 gap-1 mt-2 text-center">
                    <div><p class="text-[9px] text-slate-500">${c.tested > 0 ? "HIT RATE" : "PRIOR BASELINE"}</p>
                        <strong class="text-xs">${formatWingoPct(c.estimatePct)}</strong></div>
                    <div><p class="text-[9px] text-slate-500">PASS</p>
                        <strong class="text-xs text-emerald-400">${c.wins}</strong></div>
                    <div><p class="text-[9px] text-slate-500">FAIL</p>
                        <strong class="text-xs text-rose-400">${c.losses}</strong></div>
                </div>
                <details class="mt-2">
                    <summary class="cursor-pointer text-[10px] text-cyan-300">
                        Latest ${c.recent.length} history · ${c.recent.slice(-50).filter(r => r.pass).length}/${Math.min(50, c.recent.length)} PASS (last 50) · ${c.recentWins}/10 (last 10) · Max Streak: ${(() => { let mw=0,ml=0,cw=0,cl=0; for(const r of c.recent){if(r.pass){cw++;cl=0;if(cw>mw)mw=cw;}else{cl++;cw=0;if(cl>ml)ml=cl;}} return mw+'W/'+ml+'L'; })()}
                        · ${c.reversed ? "Next signal reversed" : "Original signal"}
                    </summary>
                    <div class="overflow-x-auto mt-2">
                        <table class="w-full text-left text-[9px]">
                            <thead class="text-slate-500"><tr>
                                <th class="px-2 py-1">Period</th>
                                <th class="px-2 py-1">Signal</th>
                                <th class="px-2 py-1">Actual</th>
                                <th class="px-2 py-1">Result</th>
                            </tr></thead>
                            <tbody>${recent || '<tr><td colspan="4">No history</td></tr>'}</tbody>
                        </table>
                    </div>
                </details>
                <p class="text-[9px] text-slate-500 mt-2">
                    Overall tested: ${c.tested} · Overall PASS: ${c.wins} · FAIL: ${c.losses}
                </p>
            </div>`;
    }).join("");

    let regimeMapHtml = "";
    if (bsAll.length && sizeSequence.length >= 40) {
        const curLast = sizeSequence[sizeSequence.length - 1];
        let curSt = 0;
        for (let i = sizeSequence.length - 1; i >= 0 && sizeSequence[i] === curLast; i--) curSt++;
        const curRegime = curSt >= 4 ? "Streak 4+" : curSt >= 2 ? "Streak 2-3" : "Choppy (1)";

        const regimeCards = filteredCards.filter(c =>
            c.label === "BIG / SMALL" &&
            c.next && c.next !== "WAIT" &&
            Array.isArray(c.passSeq) &&
            c.passSeq.length >= 30
        );

        const findBestFor = (condFn) => {
            let best = null;
            for (const c of regimeCards) {
                const offset = sizeSequence.length - c.passSeq.length;
                let w = 0, t = 0;
                for (let k = 4; k < c.passSeq.length; k++) {
                    if (c.passSeq[k] === null) continue;
                    const idx = offset + k;
                    if (idx < 4) continue;
                    const prev = sizeSequence[idx - 1];
                    let st = 0;
                    for (let j = idx - 1; j >= 0 && sizeSequence[j] === prev; j--) st++;
                    if (condFn(st, idx)) {
                        t++;
                        if (c.passSeq[k]) w++;
                    }
                }
                if (t >= 10) {
                    const rate = (w / t) * 100;
                    if (!best || rate > best.rate) best = { name: c.name, next: c.next, rate, w, t };
                }
            }
            return best;
        };

        const rChoppy = findBestFor((st) => st === 1);
        const rTrend = findBestFor((st) => st >= 2 && st <= 3);
        const rExtreme = findBestFor((st) => st >= 4);
        const curBest = curRegime === "Streak 4+" ? rExtreme : curRegime === "Streak 2-3" ? rTrend : rChoppy;

        if (curBest) {
            const mBox = document.getElementById("masterCompressedBanner");
            if (mBox && !mBox.textContent.includes("Auto Pick:")) {
                mBox.textContent += `  |  🎯 Auto Pick (${curRegime}): ${curBest.name} (${curBest.rate.toFixed(1)}% in ${curBest.t}r) → ${curBest.next}`;
            }
        }

        try {
            const mBox2 = document.getElementById("masterCompressedBanner");
            const aiBox2 = document.getElementById("aiSignalBanner");
            let pickBox = document.getElementById("bestHistoryPickBanner");
            if (!pickBox && mBox2) {
                pickBox = document.createElement("div");
                pickBox.id = "bestHistoryPickBanner";
                mBox2.insertAdjacentElement("afterend", pickBox);
            }
            if (pickBox) {
                const bsPool2 = filteredCards.filter(c =>
                    c.label === "BIG / SMALL" &&
                    c.next && c.next !== "WAIT"
                );
                const topHist = bsPool2
                    .map(c => ({
                        name: c.name,
                        next: c.next,
                        rate: Number(c.rate) || 0,
                        recentWins: c.recentWins || 0
                    }))
                    .filter(c => c.rate >= 53 && c.recentWins >= 6)
                    .sort((a, b) =>
                        (b.rate + b.recentWins * 1.5) -
                        (a.rate + a.recentWins * 1.5)
                    )[0];

                // Use the same eligible-strategy consensus shown in the agreement panel.
                const bsAgreement = strategyAgreement.bs;
                const bigV = bsAgreement.counts.BIG;
                const smallV = bsAgreement.counts.SMALL;
                const totalVotes = bsAgreement.total;
                const winSide = bigV === smallV ? null : bigV > smallV ? "BIG" : "SMALL";
                const winningVotes = Math.max(bigV, smallV);
                const winningPct = bsAgreement.pct[winSide || "BIG"];

                const _tf = (globalState && globalState.activeTimeframe) || "30s";
                const _sk = "wingo_sniper_log_" + _tf;
                let _slog = [];
                try { _slog = JSON.parse(localStorage.getItem(_sk) || "[]"); } catch (_) { _slog = []; }
                if (!Array.isArray(_slog)) _slog = [];

                // Keep only valid calls; discard malformed and duplicate periods.
                const _cleanLog = new Map();
                for (const item of _slog) {
                    if (!item || !/^\d+$/.test(String(item.period ?? ""))) continue;
                    if (item.call !== "BIG" && item.call !== "SMALL") continue;
                    const key = String(item.period);
                    _cleanLog.set(key, {
                        period: key,
                        call: item.call,
                        actual: null
                    });
                }
                _slog = Array.from(_cleanLog.values()).slice(-100);

                const _recMap = new Map(valid.slice(-60).map(r => [String(r.period), Number(r.number) >= 5 ? "BIG" : "SMALL"]));
                for (const item of _slog) {
                    if (item && item.actual == null && _recMap.has(String(item.period))) {
                        item.actual = _recMap.get(String(item.period));
                    }
                }
                const liveFeedReady = Boolean(
                    window.__wingoLiveFeedOkByTimeframe &&
                    window.__wingoLiveFeedOkByTimeframe[tfKey] === true &&
                    Array.isArray(latestLiveWingoRecordsByTimeframe?.[tfKey]) &&
                    latestLiveWingoRecordsByTimeframe[tfKey].length
                );
                const isActivePick = Boolean(
                    liveFeedReady &&
                    bsAgreement.source === "STRATEGY SHARE" &&
                    winSide && topHist && curBest &&
                    topHist.next === winSide && curBest.next === winSide
                );
                if (isActivePick && period) {
                    const _curP = String(period);
                    const _ex = _slog.find(x => x && String(x.period) === _curP);
                    if (!_ex) _slog.push({ period: _curP, call: winSide, actual: _recMap.get(_curP) || null });
                    // Keep actual result unset until it appears in verified history.
                }
                if (_slog.length > 100) _slog = _slog.slice(-100);
                try { localStorage.setItem(_sk, JSON.stringify(_slog)); } catch (_) {}

                const _settled = _slog.filter(x => x && x.actual != null);
                const _sPass = _settled.filter(x => x.call === x.actual).length;
                const _sFail = _settled.length - _sPass;
                const _sRate = _settled.length ? ((_sPass / _settled.length) * 100).toFixed(1) + "%" : "0/0";
                const _scoreTxt = `  |  Live Score: ${_sPass}P/${_sFail}F (${_sRate})`;

                if (isActivePick) {
                    pickBox.className = "mt-2 px-3 py-2.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 text-emerald-200 text-xs font-extrabold shadow-md";
                    pickBox.textContent = `🎯 BEST HISTORY PICK: ${winSide}  ·  ${winningVotes}/${totalVotes} (${formatWingoPct(winningPct)} · ${bsAgreement.source})  ·  Top: ${topHist.name} (${topHist.rate.toFixed(1)}% · ${topHist.recentWins}/10)${_scoreTxt}`;
                } else {
                    pickBox.className = "mt-2 px-3 py-2 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-xs font-bold";
                    pickBox.textContent = `🎯 BEST HISTORY PICK: ${winSide || estimatedPicks.size} · ${winningVotes}/${totalVotes} (${formatWingoPct(winningPct)} · ${bsAgreement.source}) · ${liveFeedReady ? "HISTORICAL EST." : "CACHED EST."} · ${estimatedPicks.sampleSize} history rows${_scoreTxt}`;
                }
            }
        } catch (e) { console.warn("bestHistoryPick:", e); }

        const row = (lbl, item, active) => item
            ? `<div class="flex justify-between items-center py-1 px-2 rounded ${active ? "bg-emerald-500/15 border border-emerald-500/30" : "bg-slate-900/60"}"><span class="font-bold ${active ? "text-emerald-300" : "text-slate-300"}">${active ? "👉 " : ""}${lbl}</span><span class="text-slate-200">${item.name} (<b class="text-cyan-300">${item.rate.toFixed(1)}%</b> · ${item.w}/${item.t}) → <b>${item.next}</b></span></div>`
            : "";

        regimeMapHtml = `<div class="mt-2.5 rounded-xl border border-cyan-500/30 bg-slate-950/90 p-3 text-[10px] space-y-1">
            <div class="font-extrabold text-cyan-300 mb-1">📊 AUTO SITUATION MAP · REGIME-SPECIFIC HISTORICAL HIT RATE (NOT VOTE SHARE)</div>
            ${row("Choppy (Streak 1)", rChoppy, curRegime === "Choppy (1)")}
            ${row("Short Trend (2-3)", rTrend, curRegime === "Streak 2-3")}
            ${row("Extreme Streak (4+)", rExtreme, curRegime === "Streak 4+")}
        </div>`;
    }
    host.innerHTML = thresholdPanel + regimeMapHtml + `
        <div class="rounded-lg border border-cyan-900 bg-slate-950 p-3 mb-3">
            <strong class="text-sm text-cyan-300">${cards.length} STRATEGY ANALYSES</strong>
            <p class="text-[10px] text-slate-400 mt-1">
                Period ${period} · Historical records ${valid.length} ·
                ${cards.length} shown · all strategy/market analyses visible · ${hiddenWeakCount} hidden; live consensus still uses eligible strategies only
            </p>
            <p class="text-[9px] text-slate-500 mt-2">
                Har strategy ka walk-forward historical test alag hai.
                Hit rate past results hai, future guarantee nahi.
                Colour mapping: 0/5 Violet, even numbers Red, odd numbers Green.
            </p>
        </div>
        <details open class="mt-2"><summary class="cursor-pointer text-xs font-bold text-cyan-300 mb-2">▼ Minimize / Expand Strategy Cards (${cards.length})</summary><div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">${html}</div></details>

        <div class="grid grid-cols-1 gap-2.5 mt-2.5">${(() => {
        const agreement = strategyAgreement;
        const bsLeader = ["BIG", "SMALL"].sort((a, b) => agreement.bs.pct[b] - agreement.bs.pct[a])[0];
        const colourLeader = ["RED", "GREEN", "VIOLET"].sort((a, b) => agreement.colour.pct[b] - agreement.colour.pct[a])[0];
        const topBSVote = bsLeader;
        const bsPct = agreement.bs.pct[bsLeader];
        const bsCount = agreement.bs.counts[bsLeader];
        const bsTotal = agreement.bs.total;
        const topColVote = colourLeader;
        const colPct = agreement.colour.pct[colourLeader];
        const colCount = agreement.colour.counts[colourLeader];
        const colTotal = agreement.colour.total;
        const top3N = agreement.digits.slice(0, 3).map(item =>
            item.number + " (" + formatWingoPct(item.pct) + " · " + item.count + "/" + agreement.digitTotal + ")"
        ).join(" · ");
        return `<div class="col-span-1 sm:col-span-2 lg:col-span-3 rounded-lg border border-cyan-800 bg-slate-950 p-3">
            <div class="flex items-center justify-between gap-2 flex-wrap">
                <strong class="text-sm text-cyan-300">STRATEGY / SAMPLE CONSENSUS SHARE</strong>
                <span class="text-[10px] text-amber-300 font-bold">${agreement.bs.source} / ${agreement.colour.source} · PERIOD ${period}</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2.5 text-center">
                <div class="rounded-lg bg-slate-900 p-2.5">
                    <div class="text-[10px] text-slate-400">B/S CONSENSUS</div>
                    <strong class="text-base text-emerald-400">${topBSVote} (${formatWingoPct(bsPct)} · ${bsCount}/${bsTotal} ${agreement.bs.source})</strong>
                </div>
                <div class="rounded-lg bg-slate-900 p-2.5">
                    <div class="text-[10px] text-slate-400">COLOUR CONSENSUS</div>
                    <strong class="text-base text-cyan-300">${topColVote} (${formatWingoPct(colPct)} · ${colCount}/${colTotal} ${agreement.colour.source})</strong>
                </div>
                <div class="rounded-lg bg-slate-900 p-2.5">
                    <div class="text-[10px] text-slate-400">TOP-3 HISTORY NUMBERS</div>
                    <strong class="text-base text-violet-300">${top3N}</strong>
                </div>
            </div>
        </div>`;
    })()}</div>`;

    const __bsElig = activeDisplayCards.filter(c => c.label === "BIG / SMALL" && !c.estimateOnly);
    const __bigV = __bsElig.filter(c => c.next === "BIG").length;
    const __smallV = __bsElig.filter(c => c.next === "SMALL").length;
    const topBS = (__bsElig.length && __bigV !== __smallV)
        ? { next: __bigV > __smallV ? "BIG" : "SMALL", rate: Math.max(__bigV, __smallV) / __bsElig.length * 100, name: "consensus " + Math.max(__bigV, __smallV) + "/" + __bsElig.length }
        : null;
    const topCol = activeDisplayCards.find(c => c.label === "COLOUR" && !c.estimateOnly) || null;
    const topNum = activeDisplayCards.find(c => c.label === "NUMBER (0–9)" && !c.estimateOnly) || null;
    const sigEl = document.getElementById("signalBox");
    if (sigEl && topBS && strategyLiveReady) {
        sigEl.textContent = `${topBS.next} · ${formatWingoPct(topBS.rate)} strategy share · LIVE`;
        sigEl.className = "text-2xl font-black " + (topBS.next === "BIG" ? "text-emerald-400" : "text-rose-400");
    }
    let _masterLine = "", _aiLine = "", _aiStrong = false;
    const patEl = document.getElementById("detectedPattern");
    if (patEl) {
        const extra = [
            topBS ? `🏆 Auto Top B/S: ${topBS.next} (${topBS.name} · ${(parseFloat(topBS.rate) || 0).toFixed(1)}%)` : "",
            topCol ? `Top Col: ${topCol.next} (${topCol.name} · ${(parseFloat(topCol.rate) || 0).toFixed(1)}%)` : "",
            topNum ? `Top #: ${topNum.next} (${topNum.name} · ${(parseFloat(topNum.rate) || 0).toFixed(1)}%)` : "",
            (() => {
                const ss = bsByName["Strong Signal 75%+"]?.next;
                const pe = bsByName["Exact Pattern Echo"]?.next;
                const tl = bsByName["Triple-Lock Single"]?.next;
                const hits = [tl && tl !== "WAIT" ? `🎯 TRIPLE-LOCK: ${tl}` : "", ss && ss !== "WAIT" ? `Strong75%: ${ss}` : "", pe && pe !== "WAIT" ? `PatternEcho: ${pe}` : ""].filter(Boolean);
                return hits.length ? "🔥 " + hits.join(" · ") : "";
            })()
        ].filter(Boolean).join("  ·  ");
        const aiRes = runOnDeviceWingoAI(valid);
        const aiMatchesTop = Boolean(topBS && topBS.next === aiRes?.bsLabel);
        const aiStrong = aiRes && aiRes.bsConfNum >= 56 && aiMatchesTop;
        _aiStrong = Boolean(aiStrong);
        _aiLine = aiRes
            ? (aiStrong
                ? `🤖 AI B/S SIGNAL: ${aiRes.bsLabel} (${aiRes.bsConf}% conf · 60r acc ${aiRes.bsAcc60}%) · ${aiRes.colLabel} ✅`
                : `🤖 AI FILTER: WAIT (Edge ${aiRes.bsConf}% ${!aiMatchesTop ? "≠ Top Strategy" : "< 56%"} · Skip weak round)`)
            : "";
        const masterRes = computeMasterCompressed(
            activeDisplayCards.filter(c => c.label === "BIG / SMALL" && !c.estimateOnly),
            activeDisplayCards.filter(c => c.label === "COLOUR" && !c.estimateOnly),
            activeDisplayCards.filter(c => c.label === "NUMBER (0–9)" && !c.estimateOnly),
            sizeSequence
        );
        _masterLine = masterRes
            ? `👑 MASTER COMPRESSED (${masterRes.regime}): ${masterRes.bs} (${masterRes.bsVotes} · ${masterRes.bsPct}%) · ${masterRes.col} (${masterRes.colVotes})`
            : "";
        if (_masterLine) {
            let mBox = document.getElementById("masterCompressedBanner");
            if (!mBox && patEl) {
                mBox = document.createElement("div");
                mBox.id = "masterCompressedBanner";
                patEl.insertAdjacentElement("beforebegin", mBox);
            }
            if (mBox) {
                mBox.className = "mt-3 px-3 py-2.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-200 text-xs font-extrabold shadow-md";
                mBox.textContent = _masterLine;
            }
        }
        if (_aiLine) renderAiSignalBanner(_aiLine, _aiStrong);
        if (!patEl.textContent.includes("Auto Top B/S:")) {
            patEl.textContent = extra + "\n" + patEl.textContent;
        }
    }
    const topBsPool = activeDisplayCards.filter(x => x.label === "BIG / SMALL");
    const bsVotesAll = topBsPool.map(x => x.next).filter(x => x && x !== "WAIT");
    const topV = majority(bsVotesAll);
    const agreePct = bsVotesAll.length ? (bsVotesAll.filter(v => v === topV).length / bsVotesAll.length) * 100 : 0;
    const ssHit = topBsPool.some(c => c.name === "Strong Signal 75%+");
    const peHit = topBsPool.some(c => c.name === "Exact Pattern Echo");
    const effectiveAgreement = bsVotesAll.length ? agreePct : estimatedPicks.sizePct;
    window.__wingoSignalStrength = bsVotesAll.length
        ? (agreePct >= 75 || (agreePct >= 65 && (ssHit || peHit))
            ? `STRONG · ${agreePct.toFixed(1)}% strategy share`
            : agreePct >= 60 ? `MODERATE · ${agreePct.toFixed(1)}% strategy share`
                : `MIXED · ${agreePct.toFixed(1)}% strategy share`)
        : `CACHED EST. · ${effectiveAgreement.toFixed(1)}% historical share`;
    window.__wingoActionHint = strategyLiveReady && bsVotesAll.length && agreePct >= 60
        ? "HISTORICAL AGREEMENT · FLAT STAKE POLICY"
        : "ESTIMATE ONLY · LIVE ACTION DISABLED";
    window.__strategyHtmlCache[cacheKey] = host.innerHTML;
    host.__akKey = cacheKey; host.__akCnt = host.childElementCount;
    window.__strategyCardsCache[cacheKey] = window.__wingoLastCards.map(__sanitizeCardMetrics);
    window.__strategyMetaCache[cacheKey] = {
        topBS,
        extra: [
            topBS ? `🏆 Auto Top B/S: ${topBS.next} (${topBS.name} · ${(parseFloat(topBS.rate) || 0).toFixed(1)}%)` : "",
            topCol ? `Top Col: ${topCol.next} (${topCol.name} · ${(parseFloat(topCol.rate) || 0).toFixed(1)}%)` : "",
            topNum ? `Top #: ${topNum.next} (${topNum.name} · ${(parseFloat(topNum.rate) || 0).toFixed(1)}%)` : ""
        ].filter(Boolean).join("  ·  "),
        masterLine: _masterLine,
        aiLine: _aiLine,
        aiStrong: _aiStrong,
        strength: window.__wingoSignalStrength,
        actionHint: window.__wingoActionHint
    };
    if (typeof updateWingoTimers === "function") updateWingoTimers();
}

let __rdPending = false;
function summarizeWingoHistoryDisplay(records) {
    const rows = (Array.isArray(records) ? records : []).filter(record =>
        record && Number.isInteger(Number(record.number)) &&
        Number(record.number) >= 0 && Number(record.number) <= 9 &&
        /^\d+$/.test(String(record.period ?? record.issueNumber ?? "")) &&
        (["BIG", "SMALL"].includes(String(record.size || "").toUpperCase()) ||
         Number(record.number) >= 0)
    ).map(record => ({ ...record, size: ["BIG", "SMALL"].includes(String(record.size || "").toUpperCase())
        ? String(record.size).toUpperCase() : Number(record.number) >= 5 ? "BIG" : "SMALL" }));
    const recentTen = rows.slice(0, 10);
    const big = recentTen.filter(record => record.size === "BIG").length;
    const small = recentTen.filter(record => record.size === "SMALL").length;
    const numberCounts = {};
    recentTen.forEach(record => {
        const number = Number(record.number);
        numberCounts[number] = (numberCounts[number] || 0) + 1;
    });
    const allNumberCounts = Array.from({ length: 10 }, (_, number) => ({
        number,
        count: numberCounts[number] || 0
    }));
    const highestFrequency = Math.max(0, ...allNumberCounts.map(item => item.count));
    const mostFrequentNumbers = highestFrequency
        ? allNumberCounts.filter(item => item.count === highestFrequency)
            .map(item => item.number).join(", ")
        : "None";
    const streakSize = rows.length ? rows[0].size : null;
    let streakCount = 0;
    if (streakSize) {
        for (const record of rows) {
            if (record.size !== streakSize) break;
            streakCount++;
        }
    }
    return {
        recentTen, big, small, numberCounts, allNumberCounts,
        highestFrequency, mostFrequentNumbers, streakSize, streakCount
    };
}

function renderDashboard() {
    window.__savedScrollY = window.scrollY || 0;
    if (__rdPending) return;
    __rdPending = true;
    setTimeout(() => {
        __rdPending = false;
        const __t0 = performance.now();
        try { renderDashboardNow(); } catch (e) { console.error("renderDashboard failed:", e); }
        clearTimeout(window.__subCardTimer);
        window.__subCardTimer = setTimeout(() => {
            if (document.hidden) return;
            try { renderLcgCard(); } catch (e) { console.warn("LCG card:", e); }
            try { renderHardcorePatternCard(); } catch (e) { console.warn("Hardcore card:", e); }
            clearTimeout(window.__ensembleTimer);
            window.__ensembleTimer = setTimeout(() => {
                if (document.hidden) return;
                try { renderStrategyEnsemblePanel(); } catch (e) { console.warn("Ensemble panel:", e); }
            }, 30);
        }, 50);
        try {
            let b = document.getElementById("__perf");
            if (!b) {
                b = document.createElement("div");
                b.id = "__perf";
                b.style.cssText = "display:none;";
                document.body.appendChild(b);
            }
            b.style.whiteSpace = "pre";
            const __pt = window.__pt || {};
            b.textContent = "render " + Math.round(performance.now() - __t0) + "ms\n" +
                Object.entries(__pt).map(([k, v]) => k + " " + Math.round(v)).join("\n");
            window.__pt = {};
        } catch (_) {}
    }, 50);
}

function isWingoLiveFeedReady(tf, records, sourceMeta, feedFlags) {
    if (!["30s", "1m"].includes(tf) || !Array.isArray(records) || records.length === 0 ||
        !sourceMeta || typeof sourceMeta !== "object" || !feedFlags || feedFlags[tf] !== true) return false;
    if (sourceMeta.ageMinutes === null || sourceMeta.ageMinutes === undefined ||
        String(sourceMeta.ageMinutes).trim() === "") return false;
    const maxAgeMs = tf === "30s" ? 90000 : 180000;
    const ageMinutes = Number(sourceMeta.ageMinutes);
    const receivedAt = Date.parse(sourceMeta.receivedAt || "");
    const browserAgeMs = Date.now() - receivedAt;
    // Worker freshness is a point-in-time check. Also age the response locally
    // so a suspended tab or stalled refresh cannot keep an old feed marked live.
    return Number.isFinite(receivedAt) && Number.isFinite(browserAgeMs) &&
        browserAgeMs >= 0 && browserAgeMs <= maxAgeMs &&
        sourceMeta.stale === false && sourceMeta.live === true && sourceMeta.signalAllowed === true &&
        sourceMeta.freshnessSource === "firebase-period-advance-monitor" &&
        sourceMeta.freshnessStatus === "rounds-advancing" && Number.isFinite(ageMinutes) &&
        ageMinutes >= 0 && ageMinutes * 60000 <= maxAgeMs;
}
function renderDashboardNow() {
    const tf = globalState.activeTimeframe || "30s";

    // Normalize Worker records: API sends issueNumber and number as strings.
    const rawLive = Array.isArray(latestLiveWingoRecordsByTimeframe[tf])
        ? latestLiveWingoRecordsByTimeframe[tf]
        : [];
    const savedFallback = Array.isArray(latestWingoRecordsByTimeframe[tf])
        ? latestWingoRecordsByTimeframe[tf].slice(0, 10)
        : [];
    // Historical archive drives descriptive analytics and backtests.
    // The trusted live page remains separate and alone controls live actions.
    const historySource = Array.isArray(latestWingoRecordsByTimeframe[tf]) &&
        latestWingoRecordsByTimeframe[tf].length
        ? latestWingoRecordsByTimeframe[tf] : rawLive;

    const normalizeRecords = source => {
        const cache = window.__wingoNormalizedRecordsCache ||
            (window.__wingoNormalizedRecordsCache = new WeakMap());
        if (Array.isArray(source)) {
            const cached = cache.get(source);
            if (cached) return cached;
        }
        const byPeriod = new Map();
        for (const record of Array.isArray(source) ? source : []) {
            if (!record || typeof record !== "object") continue;
            const period = String(
                record.period ?? record.issueNumber ?? record.issue ?? ""
            ).trim();
            const rawNumber = String(record.number ?? "").trim();
            if (!/^\d+$/.test(period) || !/^[0-9]$/.test(rawNumber)) continue;
            const number = Number(rawNumber);
            const normalized = {
                ...record,
                period: BigInt(period).toString(),
                number,
                color: record.color || record.colour ||
                    (number === 0 ? "RED/VIOLET" : number === 5 ? "GREEN/VIOLET" :
                        number % 2 === 0 ? "RED" : "GREEN"),
                size: ["BIG", "SMALL"].includes(String(record.size || "").trim().toUpperCase())
                    ? String(record.size).trim().toUpperCase()
                    : number >= 5 ? "BIG" : "SMALL"
            };
            byPeriod.set(normalized.period, normalized);
        }
        const normalizedRows = [...byPeriod.values()].sort((a, b) => {
            const x = BigInt(a.period), y = BigInt(b.period);
            return x > y ? -1 : x < y ? 1 : 0;
        });
        if (Array.isArray(source)) cache.set(source, normalizedRows);
        return normalizedRows;
    };

    const validHistory = normalizeRecords(historySource);
    const validLive = normalizeRecords(rawLive);
    latestLiveWingoRecordsByTimeframe[tf] = validLive;
    const liveFeedReady = isWingoLiveFeedReady(tf, validLive,
        wingoSourceMetaByTimeframe[tf], window.__wingoLiveFeedOkByTimeframe);

    const trend = classifyTrend(validHistory);
    const estimatedPicks = estimateWingoHistoricalPicks(validHistory);
    const displayStats = summarizeWingoHistoryDisplay(validHistory);
    const {
        big, small, numberCounts, recentTen, streakSize, streakCount,
        allNumberCounts, highestFrequency, mostFrequentNumbers
    } = displayStats;
    const frequency = Object.entries(numberCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([n, count]) => n + " (" + count + " · " +
            formatWingoPct(recentTen.length ? count / recentTen.length * 100 : (estimatedPicks.digitPct[Number(n)] || 10)) + ")")
        .join(", ");

    const streakEl = document.getElementById("streakStats");
    const numberFrequencyEl = document.getElementById("numberFrequency");
    const numberFrequencyTopEl = document.getElementById("numberFrequencyTop");

    if (streakEl) {
        streakEl.textContent = streakSize
            ? streakSize + " · " + streakCount + " consecutive · " + formatWingoPct(streakSize === "BIG" ? estimatedPicks.bigPct : estimatedPicks.smallPct)
            : estimatedPicks.streakSize + " · 0 consecutive · " + formatWingoPct(estimatedPicks.sizePct) + " PRIOR EST.";
        streakEl.className = streakSize === "BIG"
            ? "text-sm font-bold text-emerald-400"
            : "text-sm font-bold text-rose-400";
    }

    if (numberFrequencyEl) {
        numberFrequencyEl.innerHTML = allNumberCounts
            .map(item => `<span class="inline-block whitespace-nowrap">${item.number}: ${item.count} · ${formatWingoPct(estimatedPicks.digitPct[item.number])} est.</span>`)
            .join(' <span class="text-slate-600">·</span> ');
    }

    if (numberFrequencyTopEl) {
        numberFrequencyTopEl.textContent = highestFrequency
            ? "Most frequent: " + mostFrequentNumbers +
              " · " + highestFrequency + " times"
            : "PRIOR EST. · 10.0% per digit · no valid sample";
    }

    // One immutable experimental prediction for the next period.
    const predictionHistory = Array.isArray(latestWingoRecordsByTimeframe[tf])
        ? latestWingoRecordsByTimeframe[tf] : validHistory;
    const predictionState = liveFeedReady
        ? getLockedWingoPrediction(tf, predictionHistory, validLive)
        : { prediction: null, storageSaved: false, history: [], lastEvaluated: null };
    if (!liveFeedReady) {
        window.__wingoSignalStrength = "";
        window.__wingoActionHint = "";
        const masterEl = document.getElementById("masterCompressedBanner");
        const aiEl = document.getElementById("aiSignalBanner");
        const actionEl = document.getElementById("simpleActionLine");
        if (masterEl) masterEl.textContent = "LIVE ANALYSIS PAUSED · FEED STALE";
        if (aiEl) aiEl.textContent = "CACHED ESTIMATES · Fresh live results required before live betting.";
        if (actionEl) actionEl.textContent = "Action: ESTIMATE ONLY · Live feed stale/offline · NO LIVE BET";
    }
    const upcomingPrediction = predictionState.prediction;
    if (predictionState.storageSaved) {
        recordWingoPerformance(tf, predictionState.history);
    } else {
        console.warn(
            "Dashboard performance recording skipped: prediction storage unverified",
            tf
        );
    }
    const curLatestPeriod = validLive[0] ? String(validLive[0].period) : "";
    window.__wingoPerModelNext = window.__wingoPerModelNext || {};
    window.__wingoPerModelPeriod = window.__wingoPerModelPeriod || {};
    if (curLatestPeriod && window.__wingoPerModelPeriod[tf] !== curLatestPeriod) {
        const mergedSample = predictionHistory;
        if (mergedSample.length >= 30) {
            selectWingoPredictionModel(mergedSample);
            if (window.__wingoLastPerModelNext) {
                window.__wingoPerModelNext[tf] = window.__wingoLastPerModelNext;
                window.__wingoPerModelPeriod[tf] = curLatestPeriod;
            }
        }
    }
    renderWingoPerformanceDashboard();
    // Research estimate is available during stale/offline periods. It is
    // never written to the locked ledger or used for settlement.
    const displayPrediction = upcomingPrediction || {
        period: validHistory.length
            ? (BigInt(validHistory[0].period) + 1n).toString().padStart(String(validHistory[0].period).length, "0")
            : "ESTIMATE",
        number: estimatedPicks.number,
        size: estimatedPicks.size,
        colour: estimatedPicks.colour,
        top3Numbers: estimatedPicks.topDigits.map(x => x.number),
        model: "cached-frequency-pattern",
        confidence: "UNVERIFIED"
    };
    const rawPredictedNumber = Number(displayPrediction.number);
    const predictedNumber = Number.isInteger(rawPredictedNumber) && rawPredictedNumber >= 0 && rawPredictedNumber <= 9
        ? rawPredictedNumber : estimatedPicks.number;
    const bigSmallPrediction = Array.isArray(predictionState.history)
        ? predictionState.history.find(item =>
            item && String(item.market || "").toUpperCase() === "BIG_SMALL" &&
            item.status === "PENDING" &&
            String(item.period) === String(displayPrediction.period))
        : null;
    const rawPredictedSize = String(
        bigSmallPrediction?.size || displayPrediction.size || ""
    ).toUpperCase();
    const predictedSize = ["BIG", "SMALL"].includes(rawPredictedSize)
        ? rawPredictedSize : estimatedPicks.size;
    const predictedColour = getWingoColourForNumber(predictedNumber);
    const numberPct = estimatedPicks.digitPct[predictedNumber] || 10;
    const sizePct = predictedSize === "BIG" ? estimatedPicks.bigPct : estimatedPicks.smallPct;
    const colourPct = getWingoColourEventPct(predictedColour, estimatedPicks.digitPct);
    const estimateLabel = liveFeedReady ? "LIVE FEED · HISTORY-BASED ESTIMATE ONLY" : estimatedPicks.source;
    const feedStatusEl = document.getElementById("feedEstimateStatus");
    if (feedStatusEl) {
        feedStatusEl.textContent = liveFeedReady
            ? "LIVE FEED VERIFIED · HISTORICAL ESTIMATE ONLY"
            : validHistory.length ? "CACHED EST. · LIVE FEED NOT VERIFIED" : "PRIOR EST. · NO HISTORY LOADED";
        feedStatusEl.className = "text-[10px] font-extrabold " +
            (liveFeedReady ? "text-emerald-300" : "text-amber-300");
    }

    const signal = document.getElementById("signalBox");
    const number = document.getElementById("numberSignal");
    const color = document.getElementById("colorSignal");
    const pattern = document.getElementById("detectedPattern");

    // Display the locked signal for the upcoming period.
    if (signal) {
        signal.textContent = predictedSize + " · " +
            (bigSmallPrediction ? "INDEPENDENT B/S MODEL" : "HISTORY ESTIMATE") +
            (liveFeedReady ? " · LIVE FEED" : " · CACHED");
        signal.className = "text-2xl font-black " +
            (!upcomingPrediction ? "text-amber-400" :
             predictedSize === "BIG"
                ? "text-emerald-400" : "text-rose-400");
    }

    if (number) {
        number.textContent = predictedNumber + " · " + formatWingoPct(numberPct) +
            (liveFeedReady ? " · LIVE DATA · EST." : " · CACHED EST.");
        number.className = "text-3xl font-black text-cyan-400";
    }

    if (color) {
        color.textContent = predictedColour + " · " + formatWingoPct(colourPct) +
            (liveFeedReady ? " · LIVE DATA · EST." : " · CACHED EST.");
        color.className = "text-xs font-black " +
            (!predictedColour ? "text-slate-400" :
             predictedColour.includes("GREEN") ? "text-emerald-400" :
             predictedColour.includes("RED") &&
             !predictedColour.includes("VIOLET") ? "text-rose-400" :
             "text-purple-400");
    }

    if (pattern) {
        const evaluated = predictionState.lastEvaluated;
        const top3 = upcomingPrediction &&
            Array.isArray(upcomingPrediction.top3Numbers)
            ? upcomingPrediction.top3Numbers.join(" · ")
            : (upcomingPrediction ? String(upcomingPrediction.number) : "");

        pattern.style.whiteSpace = "pre-wrap";
        pattern.textContent = "Period: " + displayPrediction.period +
            "  ·  Model: " + String(displayPrediction.model || "cached-estimate").replace(/history-v[78]-/g, "").toUpperCase() +
            "  ·  Top-3: " + (top3 || String(displayPrediction.number)) +
            "\nB/S estimate: " + formatWingoPct(sizePct) +
            "  ·  Number estimate: " + formatWingoPct(numberPct) +
            "  ·  Colour estimate: " + formatWingoPct(colourPct) +
            "\nData: " + estimateLabel + " · " + estimatedPicks.sampleSize + " historical rows" +
            (upcomingPrediction
                ? "\nWalk-forward validation: B/S " + formatWingoPct(upcomingPrediction.historicalSizeAccuracy) +
                  " · Top-1 " + formatWingoPct(upcomingPrediction.historicalNumberAccuracy) +
                  " · Top-3 " + formatWingoPct(upcomingPrediction.historicalTop3Accuracy)
                : "\nHistorical frequency/pattern estimate only; not a validated future probability.");
    }

    const bsExplain = document.getElementById("bigSmallExplain");
    if (bsExplain) {
        const recent = validHistory.slice(0, 10);
        const recent25 = validHistory.slice(0, 25);
        const recent50 = validHistory.slice(0, 50);
        const countSide = (rows, side) => rows.filter(row => row.size === side).length;
        const modelName = bigSmallPrediction
            ? String(bigSmallPrediction.model || "size-v1").replace(/^size-v1-/, "").toUpperCase()
            : "HISTORICAL FALLBACK";
        const validation = bigSmallPrediction && Number.isFinite(Number(bigSmallPrediction.validationScore))
            ? Number(bigSmallPrediction.validationScore).toFixed(1) + "% walk-forward hit rate"
            : "No locked B/S validation score";
        const allowed = bigSmallPrediction
            ? (bigSmallPrediction.signalAllowed === true ? "VALIDATION GATE: PASS" : "VALIDATION GATE: WAIT")
            : "No live B/S lock · showing history estimate";
        const reason = bigSmallPrediction && bigSmallPrediction.signalFilterReason
            ? String(bigSmallPrediction.signalFilterReason)
            : "At least 250 trusted history rows are required before a locked B/S model call.";
        bsExplain.textContent =
            "SOURCE: Separate BIG/SMALL model · " + modelName +
            " · " + (bigSmallPrediction?.sampleSize || validHistory.length) + " rows" +
            " | Validation: " + validation +
            " | " + allowed +
            "\nLast 10: BIG " + countSide(recent, "BIG") + " / SMALL " + countSide(recent, "SMALL") +
            " · Last 25: BIG " + countSide(recent25, "BIG") + " / SMALL " + countSide(recent25, "SMALL") +
            " · Last 50: BIG " + countSide(recent50, "BIG") + " / SMALL " + countSide(recent50, "SMALL") +
            "\nWhy this signal: " + (bigSmallPrediction
                ? "Selected from frequency, recency, transition and 2-step Markov BIG/SMALL models using chronological training/validation. " + reason
                : "No active independently validated B/S prediction exists; fallback is a recency-weighted historical share, not a next-round model call.");
    }

    const backtestEl = document.getElementById("backtestStats");

    try {
        const storedRecords = latestWingoRecordsByTimeframe[tf];
        const allRecords = Array.isArray(storedRecords)
            ? storedRecords
            : validLive;

        const allRecordsForStrategy = allRecords;
        const backtest = calculateHistoricalBacktest(allRecords);

        if (backtestEl) {
            backtestEl.textContent = backtest.rate === null
                ? "Historical backtest: 50.0% prior baseline · " + allRecords.length +
                  " records · no qualifying signals tested."
                : "Historical backtest: " + backtest.rate.toFixed(1) +
                  "% wins (" + backtest.wins + "/" + backtest.tested +
                  " signals) · WAIT skipped: " + backtest.skipped +
                  " · Records: " + allRecords.length +
                  ". Historical test only; future results are unknown.";
        }
        const detailEl = document.getElementById("backtestDetail");
        if (detailEl) {
            const losses = backtest.tested - backtest.wins;
            detailEl.textContent = backtest.rate === null
                ? "Observed wins/losses: 0/0 · 50.0% neutral reference only; no measured hit rate."
                : "Wins: " + backtest.wins +
                  " · Losses: " + losses +
                  " · Tested signals: " + backtest.tested +
                  " · WAIT skipped: " + backtest.skipped;
        }

        const strategyEl = document.getElementById("strategyLab");
        if (strategyEl) {
            const options = Object.values(backtest.strategies);
            const eligible = options.filter(x => x.tested >= 30);
            const best = eligible.length
                ? eligible.reduce((a, b) =>
                    a.lowerBound > b.lowerBound ? a : b)
                : null;

            const lines = options.map(x =>
                x.threshold + "/10: " +
                (x.rate === null ? "50.0% prior baseline (0 tested)" :
                    x.rate.toFixed(1) + "% (" + x.wins + "/" +
                    x.tested + "), WAIT " + x.skipped)
            );

            strategyEl.textContent =
                "WALK-FORWARD STRATEGY TEST · " + lines.join(" · ") +
                (best
                    ? " · Strongest tested threshold: " + best.threshold +
                      "/10 (95% lower confidence bound " +
                      best.lowerBound.toFixed(1) + "%)"
                    : " · No threshold has 30 tested signals yet; prior baseline 50.0%.") +
                " Historical results only; no future win rate is guaranteed.";
        }
    } catch (error) {
        console.error("Historical backtest failed:", error);
        if (backtestEl) {
            backtestEl.textContent =
                "Backtest error: " + (error.message || "Unknown error");
        }
    }

    const gameNames = {
        "30s": "WinGo 30 Seconds",
        "1m": "WinGo 1 Minute",
        "3m": "WinGo 3 Minutes",
        "5m": "WinGo 5 Minutes"
    };
    const setText = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent =
            value === undefined || value === null ? "—" : String(value);
    };
    setText("currentGame", (gameNames[tf] || "WinGo " + tf) + " · Read-only");
    setText("moneyFlowStatus", "No wagering or order execution is available. Crowd figures are model votes or historical sample shares, not real wager amounts.");

    setText("statTotal", String(validHistory.length));
    setText("statBig", String(big) + " · " + formatWingoPct(recentTen.length ? big / recentTen.length * 100 : estimatedPicks.bigPct));
    setText("statSmall", String(small) + " · " + formatWingoPct(recentTen.length ? small / recentTen.length * 100 : estimatedPicks.smallPct));

    renderPredictionHistory(predictionState.history);
    try {
        renderStrategyHistory(validHistory);
    } catch (error) {
        console.error("Strategy dashboard render failed:", error);
        const strategyHost = document.getElementById("strategyHistory");
        if (strategyHost) strategyHost.textContent = "Strategy analysis unavailable: " +
            String(error && error.message ? error.message : error).slice(0, 180);
        window.__wingoLastCards = [];
    }
    // Save and settle per-strategy predictions only against a verified live feed.
    try {
        const latestLivePeriod = validLive[0] ? String(validLive[0].period || "").trim() : "";
        const targetPeriod = latestLivePeriod
            ? (BigInt(latestLivePeriod) + 1n).toString().padStart(latestLivePeriod.length, "0")
            : "";
        if (window.WingoStrategyHistory && targetPeriod) {
            window.WingoStrategyHistory.process(
                tf, validLive, targetPeriod,
                window.__wingoStrategyPredictionCandidates || window.__wingoLastCards,
                liveFeedReady
            );
        }
    } catch (error) {
        console.warn("Per-strategy prediction history queue failed:", error);
    }

    if (window.__savedScrollY > 80) {
        const sy = window.__savedScrollY;
        requestAnimationFrame(() => {
            if (Math.abs((window.scrollY || 0) - sy) > 20) {
                window.scrollTo({ top: sy, behavior: "instant" });
            }
        });
    }
}


// WINGO_FIREBASE_INTEGRATION_V1
// WINGO_FIREBASE_INTEGRATION_V1
// No Firebase Authentication or login is used.
const WINGO_HISTORY_URL =
    "https://quant-wingo-proxy.akingstar205.workers.dev";

const FIREBASE_DATABASE_URL =
    "https://fuck-u-1fd9c-default-rtdb.firebaseio.com";

const CLOUD_WRITES_ENABLED = false;
// Keep whole-app state PUT/restore disabled; sync only Wingo history and predictions.
const FIREBASE_STATE_SYNC_ENABLED = false;
const FIREBASE_STATE_URL =
    FIREBASE_DATABASE_URL + "/universal-game-analyzer/state.json";

let latestWingoRecords = [];
let latestWingoRecordsByTimeframe = {
    "30s": [], "1m": [], "3m": [], "5m": []
};
let latestLiveWingoRecordsByTimeframe = {
    "30s": [], "1m": []
};
let wingoSourceMetaByTimeframe = {
    "30s": null, "1m": null
};
let wingoHistoryLoaded = false;
let wingoFetchInProgress = false;

function mergeWingoRecords(...groups) {
    const unique = new Map();
    const conflicts = new Set();

    for (const group of groups) {
        const groupRecords = new Map();
        const groupConflicts = new Set();

        for (const rawRecord of Array.isArray(group) ? group : []) {
            const record = normalizeWingoRecord(rawRecord);
            if (!record) continue;

            const period = record.period;
            if (groupConflicts.has(period)) continue;

            const existing = groupRecords.get(period);

            if (existing && existing.number !== record.number) {
                groupRecords.delete(period);
                groupConflicts.add(period);
                console.warn(
                    "Conflicting Wingo records within source skipped:",
                    period
                );
                continue;
            }

            groupRecords.set(period, record);
        }

        for (const period of groupConflicts) {
            unique.delete(period);
            conflicts.add(period);
        }

        for (const [period, record] of groupRecords) {
            if (conflicts.has(period)) continue;

            const previous = unique.get(period);

            if (previous && previous.number !== record.number) {
                unique.delete(period);
                conflicts.add(period);
                console.warn(
                    "Conflicting saved/live Wingo result excluded:",
                    period,
                    "saved:", previous.number,
                    "incoming:", record.number
                );
                continue;
            }

            // Identical records are safely deduplicated.
            // The first source is retained; no conflicting result is overwritten.
            if (!previous) unique.set(period, record);
        }
    }

    return [...unique.values()]
        .sort((a, b) => {
            const x = BigInt(a.period);
            const y = BigInt(b.period);
            return x > y ? -1 : x < y ? 1 : 0;
        });
}
function setIntegrationStatus(id, message, good) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.className = "text-[10px] " +
        (good ? "text-emerald-400" : "text-amber-400");
}

function queueFirebaseSync() {
    clearTimeout(firebaseSyncTimer);
    firebaseSyncTimer = setTimeout(syncFirebaseState, 1200);
}

async function syncFirebaseState() {
    if (!FIREBASE_STATE_SYNC_ENABLED) return;
    try {
        const response = await fetch(FIREBASE_STATE_URL, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(globalState)
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        setIntegrationStatus("firebaseStatus", "Cloud synced", true);
    } catch (error) {
        setIntegrationStatus("firebaseStatus", "Cloud unavailable", false);
        console.warn("Firebase sync:", error);
    }
}

async function loadFirebaseState() {
    if (!FIREBASE_STATE_SYNC_ENABLED) { setIntegrationStatus("firebaseStatus", CLOUD_WRITES_ENABLED ? "Cloud history sync enabled" : "Local persistence mode (cloud writes off)", true); return; }
    try {
        const response = await fetchWithTimeout(FIREBASE_STATE_URL, {
            cache: "no-store"
        }, 8000);
        if (!response.ok) throw new Error("HTTP " + response.status);

        const remote = await response.json();
        if (!remote || !remote.timeframes) {
            setIntegrationStatus("firebaseStatus", "Cloud ready", true);
            queueFirebaseSync();
            return;
        }

        const hasLocalRounds = Object.values(globalState.timeframes)
            .some(item => item && item.total > 0);

        if (!hasLocalRounds) {
            globalState = remote;
            localStorage.setItem(
                "universal_terminal_v90", JSON.stringify(globalState)
            );
            renderDashboard();
        }

        setIntegrationStatus("firebaseStatus", "Cloud connected", true);
        if (hasLocalRounds) queueFirebaseSync();
    } catch (error) {
        setIntegrationStatus("firebaseStatus", "Cloud unavailable", false);
        console.warn("Firebase load:", error);
    }
}

function extractWingoRows(payload) {
    const candidates = [
        payload,
        payload && payload.data,
        payload && payload.data && payload.data.list,
        payload && payload.data && payload.data.records,
        payload && payload.data && payload.data.history,
        payload && payload.history,
        payload && payload.list,
        payload && payload.records,
        payload && payload.result
    ];

    for (const candidate of candidates) {
        if (Array.isArray(candidate)) return candidate;
    }
    return [];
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

function normalizeWingoRecord(row) {
    if (!row || typeof row !== "object") return null;

    const period = String(
        row.issueNumber ?? row.issue ?? row.period ??
        row.issue_no ?? row.periodNumber ?? ""
    );

    const rawNumber =
        row.number ?? row.openNumber ?? row.result ??
        row.lotteryNumber ?? row.open_num;

    const numberText = String(rawNumber ?? "").split(",")[0].trim();
    const number = /^[0-9]$/.test(numberText)
        ? Number(numberText) : NaN;

    if (!/^\d+$/.test(period) ||
        !Number.isInteger(number) || number < 0 || number > 9)
        return null;

    const normalizedPeriod = BigInt(period).toString();

    const rawTime = row.timestamp ?? row.drawTime ?? row.openTime ?? row.createTime ??
        row.time ?? row.date ?? row.open_time ?? row.create_time;
    const timestamp = normalizeWingoTimestamp(rawTime);
    return {
        period: normalizedPeriod, number,
        ...(timestamp !== null ? { timestamp } : {}),
        size: ["BIG", "SMALL"].includes(String(row.size || "").trim().toUpperCase())
            ? String(row.size).trim().toUpperCase() : number >= 5 ? "BIG" : "SMALL",
        color: number === 0 ? "RED/VIOLET" : number === 5
            ? "GREEN/VIOLET"
            : number % 2 === 0 ? "RED" : "GREEN"
    };
}

function assertFreshWingoClientRecords(tf, records, sourceMeta) {
    if (!Array.isArray(records) || !records.length)
        throw new Error("No valid " + tf + " Worker history");
    if (!sourceMeta || typeof sourceMeta !== "object")
        throw new Error("Worker freshness metadata missing; live signals disabled");
    if (sourceMeta.stale !== false ||
        sourceMeta.live !== true ||
        sourceMeta.signalAllowed !== true) {
        throw new Error("Worker has not confirmed advancing " + tf +
            " rounds; live signals disabled");
    }
    if (sourceMeta.freshnessSource !== "firebase-period-advance-monitor" ||
        sourceMeta.freshnessStatus !== "rounds-advancing") {
        throw new Error("Worker round advancement is not confirmed for " + tf);
    }
    const maxAgeMs = tf === "30s" ? 90000 : 180000;
    const ageMinutes = Number(sourceMeta.ageMinutes);
    if (!Number.isFinite(ageMinutes) || ageMinutes < 0 ||
        ageMinutes * 60000 > maxAgeMs) {
        throw new Error("Worker round-advance confirmation is too old for " + tf);
    }
}

async function fetchWingoArchivedHistory(tf) {
    if (!["30s", "1m"].includes(tf)) return [];
    const url = FIREBASE_DATABASE_URL +
        "/universal-game-analyzer/history/wingo_" + tf + ".json?orderBy=%22%24key%22&limitToLast=500";
    const response = await fetchWithTimeout(url, { cache: "no-store" }, 6500);
    if (!response.ok)
        throw new Error("Firebase result history HTTP " + response.status);
    const payload = await response.json();
    if (payload == null) return [];
    const rows = Array.isArray(payload)
        ? payload
        : typeof payload === "object"
            ? Object.entries(payload).map(([period, record]) =>
                record && typeof record === "object"
                    ? { ...record, issueNumber: record.issueNumber ?? period }
                    : null
            ).filter(Boolean)
            : [];
    return mergeWingoRecords(rows);
}

const wingoFetchLocks = { "30s": false, "1m": false };


async function settleWithin(promise, ms, fallback) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise(resolve => {
                timer = setTimeout(() => resolve(fallback), ms);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWithTimeout(url, options = {}, ms = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        return await fetch(url, {
            ...options,
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWithRetry(url, options = {}, timeoutMs = 12000, maxAttempts = 3) {
    const retryable = new Set([408, 425, 429, 500, 502, 503, 504]);
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const response = await fetchWithTimeout(url, options, timeoutMs);
            if (!retryable.has(response.status) || attempt === maxAttempts)
                return response;
            lastError = new Error("HTTP " + response.status);
        } catch (error) {
            lastError = error;
            if (attempt === maxAttempts) break;
        }
        await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    }
    throw lastError || new Error("Cloud request failed after retries");
}




async function fetchWingoHistory(tf = globalState.activeTimeframe) {
    if (!["30s", "1m"].includes(tf)) return;
    if (wingoFetchLocks[tf]) {
        window.__wingoRefreshQueuedByTimeframe =
            window.__wingoRefreshQueuedByTimeframe || {};
        window.__wingoRefreshQueuedByTimeframe[tf] = true;
        return;
    }

    wingoFetchLocks[tf] = true;
    const isActive = () => globalState.activeTimeframe === tf;

    const __hadData = Array.isArray(latestWingoRecordsByTimeframe[tf]) && latestWingoRecordsByTimeframe[tf].length > 0;
    if (isActive() && !__hadData)
        setIntegrationStatus("apiStatus", "Connecting to " + tf + " live feed...", false);

    try {
        // Fetch live Worker data FIRST. Firebase must never block live results.
        const response = await fetchWithTimeout(
            WINGO_HISTORY_URL + "?game=" + encodeURIComponent(tf) +
            "&ts=" + Date.now(),
            { cache: "no-store" },
            7000
        );

        if (!response.ok)
            throw new Error("Worker HTTP " + response.status);

        const payload = await response.json();

        const sourceMeta = payload && payload.meta &&
            typeof payload.meta === "object" ? payload.meta : null;

        wingoSourceMetaByTimeframe[tf] = sourceMeta ? {
            receivedAt: new Date().toISOString(),
            returnedRecords: Number(sourceMeta.returnedRecords) || 0,
            totalRecords: Number(sourceMeta.upstreamTotalCount) || 0,
            currentPage: Number(sourceMeta.upstreamPage) || 0,
            totalPages: Number(sourceMeta.upstreamTotalPages) || 0,
            historyComplete: sourceMeta.historyComplete === true,
            historyScope: String(sourceMeta.historyScope || "unknown"),
            stale: sourceMeta.stale === true,
            live: sourceMeta.live !== false && sourceMeta.stale !== true,
            source: String(sourceMeta.source || "upstream"),
            ageMinutes: sourceMeta.ageMinutes !== null && sourceMeta.ageMinutes !== undefined && Number.isFinite(Number(sourceMeta.ageMinutes))
                ? Number(sourceMeta.ageMinutes) : null,
            upstreamError: String(sourceMeta.upstreamError || ""),
            signalAllowed: sourceMeta.signalAllowed === true,
            freshnessSource: String(sourceMeta.freshnessSource || ""),
            freshnessStatus: String(sourceMeta.freshnessStatus || "")
        } : null;

        if (sourceMeta && sourceMeta.stale === true) {
            const age = sourceMeta.ageMinutes !== null && sourceMeta.ageMinutes !== undefined && Number.isFinite(Number(sourceMeta.ageMinutes))
                ? " · last result " + Number(sourceMeta.ageMinutes) + " min old"
                : "";
            throw new Error("STALE UPSTREAM · " + String(sourceMeta.source || "upstream") + age +
                " · original feed only · live calls paused");
        }

        const rows = extractWingoRows(payload);
        // Reject invalid and conflicting duplicate periods before prediction settlement.
        // mergeWingoRecords keeps one copy of identical results and rejects
        // a period entirely when the same source supplies conflicting numbers.
        const liveRecords = mergeWingoRecords(rows);

        if (!liveRecords.length)
            throw new Error("No valid " + tf + " live records");
        assertFreshWingoClientRecords(tf, liveRecords, sourceMeta);

        // Archive history is analytics-only; never block live results or predictions
        // waiting on the full Firebase archive download.
        window.__wingoArchivedRecordsByTimeframe = window.__wingoArchivedRecordsByTimeframe || {};
        window.__wingoArchivedFetchedAt = window.__wingoArchivedFetchedAt || {};
        window.__wingoArchivedFetching = window.__wingoArchivedFetching || {};
        const archivedRecords = Array.isArray(window.__wingoArchivedRecordsByTimeframe[tf])
            ? window.__wingoArchivedRecordsByTimeframe[tf]
            : [];
        const archiveAgeMs = Date.now() - (window.__wingoArchivedFetchedAt[tf] || 0);
        if (!window.__wingoArchivedFetching[tf] && (!archivedRecords.length || archiveAgeMs > 90000)) {
            window.__wingoArchivedFetching[tf] = true;
            settleWithin(fetchWingoArchivedHistory(tf), 6800, [])
                .then(freshArchive => {
                    if (Array.isArray(freshArchive) && freshArchive.length) {
                        const __prevArc = window.__wingoArchivedRecordsByTimeframe[tf];
                        const __akSame = Array.isArray(__prevArc) && __prevArc.length === freshArchive.length &&
                            String(__prevArc[0] && __prevArc[0].period) === String(freshArchive[0] && freshArchive[0].period) &&
                            String(__prevArc[__prevArc.length - 1] && __prevArc[__prevArc.length - 1].period) === String(freshArchive[freshArchive.length - 1] && freshArchive[freshArchive.length - 1].period);
                        window.__wingoArchivedRecordsByTimeframe[tf] = freshArchive;
                        window.__wingoArchivedFetchedAt[tf] = Date.now();
                        if (__akSame) return;
                        const curLive = latestLiveWingoRecordsByTimeframe[tf] || [];
                        if (curLive.length) {
                            const updatedMerged = mergeWingoRecords(freshArchive, curLive);
                            latestWingoRecordsByTimeframe[tf] = updatedMerged;
                            if (globalState.activeTimeframe === tf) {
                                latestWingoRecords = updatedMerged;
                                renderWingoHistory(updatedMerged);
                                renderDashboard();
                            }
                        }
                    }
                })
                .catch(archiveError => {
                    console.warn(tf + " archived history unavailable; using live page:", archiveError);
                })
                .finally(() => {
                    window.__wingoArchivedFetching[tf] = false;
                });
        }
        const analyticsRecords = mergeWingoRecords(archivedRecords, liveRecords);

        // Only a successful, freshness-checked Worker response can enable signals.
        window.__wingoLiveFeedOkByTimeframe = window.__wingoLiveFeedOkByTimeframe || {};
        window.__wingoLiveFeedOkByTimeframe[tf] = true;

        // A successful live response resets and cancels any pending retry.
        const _retryKey = "__wingoRetry_" + tf;
        const _retryCountKey = "__wingoRetryCount_" + tf;
        const _retryTimerKey = "__wingoRetryTimer_" + tf;
        window[_retryKey] = false;
        window[_retryCountKey] = 0;
        if (window[_retryTimerKey]) {
            clearTimeout(window[_retryTimerKey]);
            window[_retryTimerKey] = null;
        }

                // Keep the trusted live page separate from the append-only archive.
        // Historical analytics may use archived rows; live prediction/settlement
        // continues to use only the freshness-checked live page.
        const prevTopPeriod = String(latestWingoRecordsByTimeframe[tf]?.[0]?.period || "");
        const newTopPeriod = String(liveRecords[0]?.period || "");
        window.__wingoLastSuccessAt = Date.now();
        latestLiveWingoRecordsByTimeframe[tf] = liveRecords;
        latestWingoRecordsByTimeframe[tf] = analyticsRecords;
        const trustedLiveRecords = liveRecords;
        const merged = analyticsRecords;
        if (isActive()) {
            latestWingoRecords = merged;
        }

        const automaticPredictionState =
            getLockedWingoPrediction(tf, analyticsRecords, trustedLiveRecords);

        if (automaticPredictionState.storageSaved) {
            recordWingoPerformance(tf, automaticPredictionState.history);
        } else {
            console.warn(
                "Performance recording skipped because prediction storage was not verified:",
                tf
            );
        }

        // Cloud restore/write is deliberately non-blocking: live results and
        // the dashboard must render even when Firebase is slow or retrying.
        const cloudSyncPromise = syncWingoPredictionCloud(tf);
        const sourceInfo = wingoSourceMetaByTimeframe[tf];
        const sourceSummary = sourceInfo
            ? " · Source " + sourceInfo.returnedRecords +
                (sourceInfo.totalRecords > 0
                    ? "/" + sourceInfo.totalRecords : "") +
                (sourceInfo.currentPage > 0
                    ? " · Page " + sourceInfo.currentPage +
                        (sourceInfo.totalPages > 0
                            ? "/" + sourceInfo.totalPages : "")
                    : "") +
                (sourceInfo.historyComplete
                    ? " · Complete"
                    : " · Latest page only")
            : "";
        const liveStatusPrefix = "LIVE " + tf + " · " + merged.length +
            " saved · " + liveRecords.length + " latest" + sourceSummary;

        // Automatic PASS/FAIL uses only fresh live results and exact period matches.

        if (isActive()) {
            latestWingoRecords = merged;
            if (!__hadData || newTopPeriod !== prevTopPeriod) {
                renderWingoHistory(merged);
            }
            setIntegrationStatus(
                "apiStatus", liveStatusPrefix + " · Predictions syncing", false
            );
            if (!__hadData || newTopPeriod !== prevTopPeriod) {
                renderDashboard();
            }
        }

        // Keep cloud errors visible, but never hold the live-feed lock or UI
        // hostage while the remote ledger is being restored and verified.
        if (isActive()) renderWingoPerformanceDashboard();
        cloudSyncPromise.then(cloudSyncResult => {
            if (isActive()) renderWingoPerformanceDashboard();
            if (!isActive()) return;
            const currentTop = String(latestLiveWingoRecordsByTimeframe[tf]?.[0]?.period || "");
            if (currentTop !== newTopPeriod) return;
            setIntegrationStatus(
                "apiStatus",
                liveStatusPrefix +
                    (cloudSyncResult.ok
                        ? (cloudSyncResult.local ? " · Predictions local only" : " · Predictions cloud synced")
                        : " · PREDICTION CLOUD ERROR: " +
                            String(cloudSyncResult.error || "Unknown error").slice(0, 180)),
                cloudSyncResult.ok
            );
        }).catch(cloudError => {
            console.warn(tf + " background cloud sync:", cloudError);
        });

    } catch (error) {
        console.warn(tf + " live history:", error);
        window.__wingoLastFeedErrorByTimeframe =
            window.__wingoLastFeedErrorByTimeframe || {};
        window.__wingoLastFeedErrorByTimeframe[tf] =
            String(error && error.message || error || "Unknown feed error");

        // If Worker fails, cached history is display-only, not prediction data.
        if (["30s", "1m"].includes(tf)) {
            latestLiveWingoRecordsByTimeframe[tf] = [];
            // Preserve stale Worker metadata so the UI can report age and source.
            window.__wingoLiveFeedOkByTimeframe = window.__wingoLiveFeedOkByTimeframe || {};
            window.__wingoLiveFeedOkByTimeframe[tf] = false;
        }

        // Always recover the complete append-only Firebase archive for analysis,
        // even when the upstream is stale/unavailable on a fresh page load.
        // Archived rows remain analytics-only and can never authorize live signals.
        let archivedOnFailure = [];
        try {
            archivedOnFailure = await settleWithin(
                fetchWingoArchivedHistory(tf), 9000, []
            );
        } catch (archiveError) {
            console.warn(tf + " archived history recovery failed:", archiveError);
        }
        const retainedHistory = mergeWingoRecords(
            archivedOnFailure,
            Array.isArray(latestWingoRecordsByTimeframe[tf])
                ? latestWingoRecordsByTimeframe[tf] : []
        );
        latestWingoRecordsByTimeframe[tf] = retainedHistory;
        latestLiveWingoRecordsByTimeframe[tf] = [];
        if (isActive()) {
            latestWingoRecords = retainedHistory;
            renderWingoHistory(retainedHistory);
            setIntegrationStatus(
                "apiStatus",
                "LIVE FEED UNAVAILABLE · NO CACHED HISTORY · " +
                    String(window.__wingoLastFeedErrorByTimeframe[tf] || "retrying").slice(0, 140),
                false
            );
            renderDashboard();
        }
    } finally {
        wingoFetchLocks[tf] = false;

        const queuedRefresh = window.__wingoRefreshQueuedByTimeframe &&
            window.__wingoRefreshQueuedByTimeframe[tf] === true;
        if (queuedRefresh) {
            delete window.__wingoRefreshQueuedByTimeframe[tf];
            setTimeout(() => fetchWingoHistory(tf), 0);
        }

        const _retryKey = "__wingoRetry_" + tf;
        const _retryCountKey = "__wingoRetryCount_" + tf;
        const _retryTimerKey = "__wingoRetryTimer_" + tf;

        if (
            (!latestLiveWingoRecordsByTimeframe[tf] ||
                !latestLiveWingoRecordsByTimeframe[tf].length) &&
            !window[_retryKey] &&
            !window[_retryTimerKey]
        ) {
            const _attempt = Math.max(0, Number(window[_retryCountKey]) || 0);
            const _delay = Math.min(30000, 2000 * Math.pow(2, Math.min(_attempt, 4)));

            window[_retryCountKey] = _attempt + 1;
            window[_retryKey] = true;

            window[_retryTimerKey] = setTimeout(() => {
                window[_retryTimerKey] = null;
                window[_retryKey] = false;
                fetchWingoHistory(tf);
            }, _delay);
        }
    }
}

function wingoActualNumber(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 && number <= 9 ? number : null;
}

function wingoActualSize(value) {
    const number = wingoActualNumber(value);
    return number === null ? "" : number >= 5 ? "BIG" : "SMALL";
}

function wingoActualColour(value) {
    const number = wingoActualNumber(value);
    if (number === null) return "";
    if (number === 0) return "RED/VIOLET";
    if (number === 5) return "GREEN/VIOLET";
    return number % 2 === 0 ? "RED" : "GREEN";
}

function summarizeWingoBsLedger(predictions, records, statsResetAt = 0) {
    const canonical = value => {
        try { return BigInt(String(value)).toString(); }
        catch (_) { return ""; }
    };
    const byPeriod = new Map();
    const conflictedPeriods = new Set();

    for (const item of Array.isArray(predictions) ? predictions : []) {
        // B/S is an independent market ledger; NUMBER predictions never count as B/S calls.
        if (!item || String(item.market || "").toUpperCase() !== "BIG_SMALL" ||
            !/^\d+$/.test(String(item.period))) continue;
        const period = canonical(item.period);
        const predictedSize = String(item.size || "").trim().toUpperCase();
        if (!period || !["BIG", "SMALL"].includes(predictedSize) ||
            conflictedPeriods.has(period)) continue;

        const itemStatus = String(item.status || "").toUpperCase();
        if (["MATCH", "MISS"].includes(itemStatus)) {
            const actualNumber = wingoActualNumber(
                item.actualNumber ?? (item.settlementRecord && item.settlementRecord.number)
            );
            const settlementPeriod = item.settlementRecord &&
                item.settlementRecord.period !== undefined
                ? canonical(item.settlementRecord.period) : period;
            if (actualNumber === null || settlementPeriod !== period) continue;
            const actualSize = wingoActualSize(actualNumber);
            const dates = [item.evaluatedAt, item.settlementVerifiedAt]
                .map(value => Date.parse(value || ""))
                .filter(Number.isFinite);
            if (!dates.length ||
                (item.actualSize && String(item.actualSize).trim().toUpperCase() !== actualSize) ||
                itemStatus !== (predictedSize === actualSize ? "MATCH" : "MISS")) continue;
        }

        const previous = byPeriod.get(period);
        if (!previous) {
            byPeriod.set(period, item);
            continue;
        }

        const previousStatus = String(previous.status || "").toUpperCase();
        const currentStatus = String(item.status || "").toUpperCase();
        const terminal = status => ["MATCH", "MISS", "EXPIRED"].includes(status);
        if (terminal(previousStatus) && terminal(currentStatus)) {
            const previousActual = wingoActualNumber(previous.actualNumber);
            const currentActual = wingoActualNumber(item.actualNumber);
            if (previousStatus !== currentStatus ||
                String(previous.size).toUpperCase() !== String(item.size).toUpperCase() ||
                Number(previous.number) !== Number(item.number) ||
                (previousActual !== null && currentActual !== null &&
                    previousActual !== currentActual)) {
                byPeriod.delete(period);
                conflictedPeriods.add(period);
                continue;
            }
        } else if (terminal(currentStatus)) {
            byPeriod.set(period, item);
        }
    }

    let wins = 0;
    let losses = 0;
    let noCall = 0;
    let waiting = 0;

    for (const record of Array.isArray(records) ? records : []) {
        const period = canonical(record && record.period);
        const prediction = period ? byPeriod.get(period) : null;
        if (!prediction || String(prediction.status).toUpperCase() === "EXPIRED") noCall++;
        else if (String(prediction.status).toUpperCase() === "PENDING") waiting++;
    }

    for (const prediction of byPeriod.values()) {
        if (!prediction || !["MATCH", "MISS"].includes(String(prediction.status || "").toUpperCase())) continue;
        const dates = [prediction.evaluatedAt, prediction.settlementVerifiedAt]
            .map(value => Date.parse(value || ""))
            .filter(Number.isFinite);
        const settledAt = dates.length ? Math.min(...dates) : 0;
        if (!(settledAt > statsResetAt)) continue;

        const predictedSize = String(prediction.size || "").trim().toUpperCase();
        const actualSize = String(
            prediction.actualSize || wingoActualSize(prediction.actualNumber)
        ).trim().toUpperCase();
        if (!["BIG", "SMALL"].includes(predictedSize) ||
            !["BIG", "SMALL"].includes(actualSize)) {
            noCall++;
        } else if (predictedSize === actualSize) {
            wins++;
        } else {
            losses++;
        }
    }

    const total = wins + losses;
    return {
        byPeriod,
        wins,
        losses,
        noCall,
        waiting,
        total,
        percent: total ? (wins / total * 100).toFixed(1) : "0.0"
    };
}

function normalizeWingoSettlementDigit(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 && number <= 9 ? number : null;
}


function summarizeWingoNumberLedger(predictions, statsResetAt = 0) {
    const canonical = value => {
        try { return BigInt(String(value)).toString(); }
        catch (_) { return ""; }
    };
    const resetAt = Number.isFinite(Number(statsResetAt)) && Number(statsResetAt) > 0
        ? Number(statsResetAt) : 0;
    const byPeriod = new Map();
    const countedByPeriod = new Map();
    const conflictedPeriods = new Set();

    for (const item of Array.isArray(predictions) ? predictions : []) {
        if (!item || String(item.market || "NUMBER").toUpperCase() !== "NUMBER" ||
            !/^\d+$/.test(String(item.period)) ||
            !["MATCH", "MISS"].includes(String(item.status || "").toUpperCase())) continue;

        const period = canonical(item.period);
        if (!period || conflictedPeriods.has(period)) continue;
        const predictedNumber = normalizeWingoSettlementDigit(item.number);
        const actualNumber = normalizeWingoSettlementDigit(
            item.actualNumber ?? (item.settlementRecord && item.settlementRecord.number)
        );
        if (predictedNumber === null || actualNumber === null) continue;

        const settlementPeriod = item.settlementRecord &&
            item.settlementRecord.period !== undefined
            ? canonical(item.settlementRecord.period) : period;
        if (!settlementPeriod || settlementPeriod !== period) continue;

        const status = String(item.status).toUpperCase();
        const expectedStatus = predictedNumber === actualNumber ? "MATCH" : "MISS";
        if (status !== expectedStatus) continue;

        const dates = [item.evaluatedAt, item.settlementVerifiedAt]
            .map(value => Date.parse(value || ""))
            .filter(Number.isFinite);
        if (!dates.length) continue;
        const settledAt = Math.min(...dates);
        const entry = { status, number: predictedNumber, actualNumber, settledAt };
        const previous = byPeriod.get(period);
        if (previous && (previous.status !== entry.status ||
            previous.number !== entry.number ||
            previous.actualNumber !== entry.actualNumber)) {
            byPeriod.delete(period);
            countedByPeriod.delete(period);
            conflictedPeriods.add(period);
            continue;
        }
        if (!previous || (settledAt && (!previous.settledAt || settledAt < previous.settledAt))) {
            byPeriod.set(period, entry);
        }
    }

    for (const [period, entry] of byPeriod) {
        // createdAt is deliberately NOT a settlement timestamp. A prediction
        // created after reset but settled before it must never count as a new win.
        if (entry.settledAt > resetAt) countedByPeriod.set(period, entry);
    }

    const wins = [...countedByPeriod.values()].filter(row => row.status === "MATCH").length;
    const losses = [...countedByPeriod.values()].filter(row => row.status === "MISS").length;
    const total = wins + losses;
    return {
        byPeriod: new Map([...byPeriod].map(([period, row]) => [period, row.status])),
        wins, losses, total,
        percent: total ? (wins / total * 100).toFixed(1) : "0.0"
    };
}

function renderWingoHistory(records) {
    const box = document.getElementById("wingoHistory");
    if (!box) return;

    const tf = globalState.activeTimeframe || "30s";
    const canonical = value => {
        try { return BigInt(String(value)).toString(); }
        catch (_) { return ""; }
    };

    // Read existing locked prediction settlements; never modify storage.
    let predictions = [];
    try {
        const saved = JSON.parse(
            localStorage.getItem("wingo_locked_predictions_v1") || "{}"
        );
        predictions = Array.isArray(saved[tf]) ? saved[tf] : [];
    } catch (error) {
        console.warn("Wingo result summary read failed:", error);
    }

    let statsResetAt = 0;
    try {
        statsResetAt = Number(localStorage.getItem(WINGO_STATS_RESET_KEY)) || 0;
    } catch (_) {}

    const numberSummary = summarizeWingoNumberLedger(predictions, statsResetAt);
    const settledByPeriod = numberSummary.byPeriod;
    const wins = numberSummary.wins;
    const losses = numberSummary.losses;
    const total = numberSummary.total;
    const percent = numberSummary.percent;

    // Keep B/S evaluation independent from the exact-number settlement totals.
    const bsSummary = summarizeWingoBsLedger(predictions, records, statsResetAt);
    const bsByPeriod = bsSummary.byPeriod;
    const bsWins = bsSummary.wins;
    const bsLosses = bsSummary.losses;
    const bsNoCall = bsSummary.noCall;
    const bsWaiting = bsSummary.waiting;
    const bsTotal = bsSummary.total;
    const bsPercent = bsSummary.percent;

    box.replaceChildren();

    const restBar = document.createElement("div");
    restBar.className = "flex justify-end mb-2";
    const restButton = document.createElement("button");
    restButton.type = "button";
    restButton.textContent = "↻ RESET STATS";
    restButton.title = "Reset displayed statistics from this date; all saved history and prediction records remain preserved.";
    restButton.className = "px-3 py-1 rounded-lg border border-cyan-700/60 bg-slate-900 text-cyan-300 text-[10px] font-extrabold hover:bg-cyan-950";
    restButton.addEventListener("click", () => {
        if (!confirm("Start fresh statistics? Old history will remain safe.")) return;
        try {
            localStorage.setItem(WINGO_STATS_RESET_KEY, String(Date.now()));
            renderWingoHistory(records);
        } catch (error) {
            alert("REST failed: " + error.message);
        }
    });
    restBar.appendChild(restButton);
    box.appendChild(restBar);

    const stats = document.createElement("div");
    stats.className = "sticky top-0 z-10 grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2 p-2 rounded-xl border border-cyan-800/60 bg-slate-950";
    [
        ["NUMBER SETTLED SINCE RESET", total, "text-cyan-300"],
        ["LOSS SINCE RESET", losses, "text-rose-400"],
        ["NUMBER WIN SINCE RESET", wins, "text-emerald-400"],
        ["NUMBER WIN RATE SINCE RESET", percent + "%", "text-amber-300"]
    ].forEach(([label, value, color]) => {
        const cell = document.createElement("div");
        cell.className = "rounded-lg bg-slate-900 px-2 py-2 text-center";
        const heading = document.createElement("div");
        heading.className = "text-[9px] text-slate-400 font-bold";
        heading.textContent = label;
        const number = document.createElement("div");
        number.className = "text-base font-extrabold " + color;
        number.textContent = String(value);
        cell.append(heading, number);
        stats.appendChild(cell);
    });

    const numberStatsNote = document.createElement("div");
    numberStatsNote.className = "col-span-2 sm:col-span-4 text-[9px] text-slate-500 text-center";
    numberStatsNote.textContent = "NUMBER = exact predicted digit vs verified live result · WIN RATE = WIN ÷ (WIN + LOSS)";
    stats.appendChild(numberStatsNote);

    const bsStats = document.createElement("div");
    bsStats.className = "col-span-2 sm:col-span-4 grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-700";
    bsStats.title = "Independent BIG/SMALL prediction ledger, scored against the live draw size.";
    const bsLossPercent = bsTotal
        ? (bsLosses / bsTotal * 100).toFixed(1) : "0.0";
    [
        ["B/S WIN", bsWins, "text-emerald-400"],
        ["B/S LOSS", bsLosses, "text-rose-400"],
        ["B/S WIN RATE", bsPercent + "%", "text-cyan-300"],
        ["B/S LOSS RATE", bsLossPercent + "%", "text-amber-300"]
    ].forEach(([label, value, color]) => {
        const cell = document.createElement("div");
        cell.className = "rounded-lg bg-slate-900 px-2 py-2 text-center";
        const heading = document.createElement("div");
        heading.className = "text-[9px] text-slate-400 font-bold";
        heading.textContent = label;
        const number = document.createElement("div");
        number.className = "text-base font-extrabold " + color;
        number.textContent = String(value);
        cell.append(heading, number);
        bsStats.appendChild(cell);
    });
    stats.appendChild(bsStats);
    box.appendChild(stats);

    (Array.isArray(records) ? records : []).slice(0, 50).forEach(record => {
        if (!record) return;

        const period = canonical(record.period);
        const status = period ? settledByPeriod.get(period) : null;
        const label = status === "MATCH" ? "WIN" :
            status === "MISS" ? "LOSS" : "NO CALL";

        const bsPrediction = period ? bsByPeriod.get(period) : null;
        const bsPredictedSize = String(bsPrediction?.size || "").toUpperCase();
        const bsActualSize = String(bsPrediction?.actualSize || wingoActualSize(bsPrediction?.actualNumber)).toUpperCase();
        const bsLabel = !bsPrediction || bsPrediction.status === "EXPIRED"
            ? "NO CALL"
            : bsPrediction.status === "PENDING"
                ? "ACTIVE"
                : !["BIG", "SMALL"].includes(bsPredictedSize) ||
                  !["BIG", "SMALL"].includes(bsActualSize)
                    ? "NO CALL"
                    : bsPredictedSize === bsActualSize ? "PASS" : "FAIL";

        const row = document.createElement("div");
        row.className = "grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] items-center gap-2 sm:gap-3 bg-slate-950/80 rounded-xl px-2.5 sm:px-3 py-3 border border-slate-800";

        const issue = document.createElement("span");
        issue.className = "min-w-0 truncate font-mono text-[10px] sm:text-xs text-slate-400";
        issue.textContent = String(record.period ?? "—");
        issue.title = issue.textContent;

        const result = document.createElement("span");
        result.className = "whitespace-nowrap font-bold text-xs sm:text-sm text-slate-100";
        result.textContent = String(record.number ?? "—") + " · " + String(record.size ?? "—");

        const color = document.createElement("span");
        const colorValue = String(record.color || record.colour || "");
        color.className = "whitespace-nowrap text-[10px] sm:text-xs font-bold " +
            (colorValue.includes("GREEN") ? "text-emerald-400" :
             colorValue.includes("RED") && !colorValue.includes("VIOLET") ? "text-rose-400" :
             "text-purple-400");
        color.textContent = colorValue || "—";

        const badge = document.createElement("span");
        badge.className = "whitespace-nowrap rounded-lg px-2 py-1 text-[9px] font-extrabold " +
            (label === "WIN" ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30" :
             label === "LOSS" ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" :
             "bg-slate-500/15 text-slate-300 border border-slate-500/30");
        badge.textContent = label;

        const bsBadge = document.createElement("span");
        bsBadge.className = "whitespace-nowrap rounded-lg px-2 py-1 text-[9px] font-extrabold " +
            (bsLabel === "PASS" ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30" :
             bsLabel === "FAIL" ? "bg-rose-500/15 text-rose-300 border border-rose-500/30" :
             bsLabel === "NO CALL" ? "bg-slate-500/15 text-slate-300 border border-slate-500/30" :
             bsLabel === "ACTIVE" ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30" :
             "bg-amber-500/15 text-amber-300 border border-amber-500/30");
        bsBadge.textContent = "B/S " + (bsPredictedSize || "—") +
            (bsLabel === "ACTIVE" ? "" : " · " + bsLabel);
        bsBadge.title = bsPredictedSize
            ? "Predicted: " + bsPredictedSize + (bsActualSize ? " · Actual: " + bsActualSize : "")
            : "No BIG/SMALL prediction was recorded for this period";

        row.setAttribute("aria-label",
            "Issue " + issue.textContent + ", number " + record.number +
            ", " + record.size + ", " + colorValue + ", Number " + label +
            ", Big Small " + (bsLabel === "ACTIVE" ? "prediction active" : bsLabel));
        row.append(issue, result, color, badge, bsBadge);
        box.appendChild(row);
    });
}

// Independent 30-second and 1-minute live result timers.
const wingoTimerSlot = document.getElementById("wingoTimerSlot");
let last30Slot = Math.floor(Date.now() / 30000);
let last60Slot = Math.floor(Date.now() / 60000);

try { const savedTf = localStorage.getItem("wingo_active_tf"); if (savedTf === "30s" || savedTf === "1m") globalState.activeTimeframe = savedTf; } catch (_) {}
switchTimeframe(globalState.activeTimeframe);
loadFirebaseState();
window.__wingoHistoryReady = true;
// Archived Firebase timeframes are not loaded into the live dashboard.
renderTimeframeComparison();
// Restore analytics and settled ledgers independently of the live feed.
// Archived results are display/backtest-only; they never authorize live signals.
async function restoreWingoAnalytics(tf) {
    try {
        const [archiveResult, cloudResult] = await Promise.allSettled([
            fetchWingoArchivedHistory(tf),
            syncWingoPredictionCloud(tf)
        ]);
        if (archiveResult.status === "fulfilled") {
            const existing = Array.isArray(latestWingoRecordsByTimeframe[tf])
                ? latestWingoRecordsByTimeframe[tf] : [];
            latestWingoRecordsByTimeframe[tf] =
                mergeWingoRecords(archiveResult.value, existing);
        } else {
            console.warn(tf + " archive restore unavailable:", archiveResult.reason);
        }
        if (cloudResult.status === "rejected") {
            console.warn(tf + " settled ledger restore unavailable:", cloudResult.reason);
        }
        if (globalState.activeTimeframe === tf) {
            latestWingoRecords = latestWingoRecordsByTimeframe[tf] || [];
            renderWingoHistory(latestWingoRecords);
            renderDashboard();
        }
        renderWingoPerformanceDashboard();
    } catch (error) {
        console.warn(tf + " analytics restore failed:", error);
    }
}

restoreWingoAnalytics("30s");
restoreWingoAnalytics("1m");
fetchWingoHistory("30s");
setTimeout(() => fetchWingoHistory("1m"), 600);



function updateWingoTimers() {
    const now = Date.now();
    const slot30 = Math.floor(now / 30000);
    const slot60 = Math.floor(now / 60000);
    const tf = globalState.activeTimeframe || "30s";

    const interval = tf === "1m" ? 60000 : 30000;
    const remaining = Math.ceil((interval - (now % interval)) / 1000);
    const label = tf === "1m" ? "1 MIN" : "30 SEC";

    if (wingoTimerSlot) {
        const sigText = (document.getElementById("signalBox")?.textContent || "WAIT").replace(" · NEXT ROUND", "");
        const numText = document.getElementById("numberSignal")?.textContent || "—";
        const colText = document.getElementById("colorSignal")?.textContent || "—";
        const liveReady = Boolean(
            window.__wingoLiveFeedOkByTimeframe &&
            window.__wingoLiveFeedOkByTimeframe[tf] === true &&
            Array.isArray(latestLiveWingoRecordsByTimeframe[tf]) &&
            latestLiveWingoRecordsByTimeframe[tf].length
        );
        const isLast5 = remaining <= 5;
        const beepKey = tf + ":" + (tf === "1m" ? slot60 : slot30);
        if (window.__wingoSoundEnabled && remaining === 5 && window.__wingoLastBeepKey !== beepKey) {
            window.__wingoLastBeepKey = beepKey;
            playWingoChime();
        }
        const borderCol = isLast5 ? "#f59e0b" : "#0891b2";
        const badge = !liveReady
            ? '<div style="font-size:11px;font-weight:800;color:#fbbf24">FEED STALE · CACHED ESTIMATES · LIVE CALL DISABLED</div>'
            : isLast5
                ? '<div style="font-size:11px;font-weight:800;color:#fbbf24">LAST ' + remaining + 's · FINAL CALL: ' + escapeHtml(sigText) + ' · #' + escapeHtml(numText) + ' (' + escapeHtml(colText) + ')</div>'
                : '<div style="font-size:10px;color:#94a3b8">Analysis estimate: <b style="color:#e2e8f0">' + escapeHtml(sigText) + ' · #' + escapeHtml(numText) + '</b> · No betting action</div>';

        const recentDots = (typeof latestWingoRecordsByTimeframe !== "undefined" && Array.isArray(latestWingoRecordsByTimeframe[tf])
            ? latestWingoRecordsByTimeframe[tf].slice(0, 10) : [])
            .map(r => {
                const n = Number(r.number);
                const bg = n === 0 ? "linear-gradient(135deg,#ef4444 50%,#a855f7 50%)"
                    : n === 5 ? "linear-gradient(135deg,#10b981 50%,#a855f7 50%)"
                    : n % 2 === 0 ? "#ef4444" : "#10b981";
                return '<span style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:999px;font-size:10px;font-weight:800;color:#fff;background:' + bg + ';">' + n + '</span>';
            }).join("");
        const dotsHtml = recentDots
            ? '<div style="display:flex;justify-content:center;align-items:center;gap:4px;margin-top:6px;flex-wrap:wrap">' + recentDots + '</div>'
            : "";

        const __tHtml =
            '<div style="background:#0f172a;color:#e2e8f0;border:1px solid ' + borderCol + ';' +
            'border-radius:12px;padding:10px 14px;font-size:13px;line-height:1.8;' +
            'text-align:center;box-shadow:0 4px 16px #0005">' +
            '<div style="font-weight:800;color:#22d3ee">LIVE ' + label + ' TIMER</div>' +
            '<div>Next live check: <b style="color:' + (isLast5 ? '#fbbf24' : '#34d399') + '">' + remaining + 's</b></div>' +
            badge +
            (window.__wingoSignalStrength ? '<div style="font-size:10px;font-weight:700;color:#67e8f9;margin-top:3px">Strength: ' + escapeHtml(window.__wingoSignalStrength) + '</div>' : '') +
            (window.__wingoActionHint ? '<div style="font-size:10px;font-weight:700;color:' + (window.__wingoActionHint.includes('SKIP') ? '#fca5a5' : '#86efac') + ';margin-top:2px">' + escapeHtml(window.__wingoActionHint) + '</div>' : '') +
            dotsHtml +
            '</div>';
        if (wingoTimerSlot.__last !== __tHtml) { wingoTimerSlot.__last = __tHtml; wingoTimerSlot.innerHTML = __tHtml; }
    }

    if (slot30 > last30Slot) {
        last30Slot = slot30;
        fastFetchOnClose("30s");
    }

    if (slot60 > last60Slot) {
        last60Slot = slot60;
        fastFetchOnClose("1m");
    }
}

updateWingoTimers();
setInterval(() => { if (!document.hidden) updateWingoTimers(); }, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) updateWingoTimers(); });

// Catch up both live feeds when the app becomes visible or reconnects.
let wingoResumeRefreshAt = 0;

function refreshWingoFeedsOnResume() {
    const now = Date.now();
    if (now - wingoResumeRefreshAt < 2000) return;
    wingoResumeRefreshAt = now;

    fetchWingoHistory("30s");
    fetchWingoHistory("1m");
}

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshWingoFeedsOnResume();
});

window.addEventListener("pageshow", refreshWingoFeedsOnResume);
window.addEventListener("online", refreshWingoFeedsOnResume);


// Safety override: disable Martingale simulation and loss-recovery progression.
function renderMartingaleStrategyCard() {
    martingaleSimulationCache = null;
    return;
}


window.__wingoSoundEnabled = localStorage.getItem("wingo_sound_alert") === "1";
window.__wingoLastBeepKey = "";

function toggleSoundAlert() {
    window.__wingoSoundEnabled = !window.__wingoSoundEnabled;
    try { localStorage.setItem("wingo_sound_alert", window.__wingoSoundEnabled ? "1" : "0"); } catch (_) {}
    const btn = document.getElementById("soundToggleBtn");
    if (btn) {
        btn.textContent = window.__wingoSoundEnabled ? "🔔 Sound" : "🔕 Sound";
        btn.className = window.__wingoSoundEnabled
            ? "text-[11px] bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 px-2.5 py-1.5 rounded-xl font-semibold transition-all cursor-pointer"
            : "text-[11px] bg-slate-800/80 hover:bg-slate-700 text-slate-300 border border-slate-700 px-2.5 py-1.5 rounded-xl font-semibold transition-all cursor-pointer";
    }
    if (window.__wingoSoundEnabled) playWingoChime();
}

function playWingoChime() {
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.25);
    } catch (_) {}
}

document.addEventListener("DOMContentLoaded", () => {
    const btn = document.getElementById("soundToggleBtn");
    if (btn && window.__wingoSoundEnabled) {
        btn.textContent = "🔔 Sound";
        btn.className = "text-[11px] bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 px-2.5 py-1.5 rounded-xl font-semibold transition-all cursor-pointer";
    }
});


async function copyCurrentSignal() {
    const tf = (globalState?.activeTimeframe || "30s").toUpperCase();
    const sig = (document.getElementById("signalBox")?.textContent || "WAIT").replace(" · NEXT ROUND", "");
    const num = document.getElementById("numberSignal")?.textContent || "—";
    const col = document.getElementById("colorSignal")?.textContent || "—";
    const pat = document.getElementById("detectedPattern")?.textContent || "";
    const periodMatch = pat.match(/Period:\s*(\d+)/);
    const period = periodMatch ? periodMatch[1] : "—";
    const text = `AK COLOUR PREDICTION (${tf}) | Period: ${period} | Signal: ${sig} | #${num} (${col})`;
    try {
        await navigator.clipboard.writeText(text);
        const btn = document.getElementById("copySignalBtn");
        if (btn) {
            btn.textContent = "✅ Copied!";
            setTimeout(() => { btn.textContent = "📋 Copy"; }, 1800);
        }
    } catch (_) {}
}


// timing wrappers (debug)
["selectWingoPredictionModel", "calculateHistoricalBacktest", "recordWingoPerformance",
 "getLockedWingoPrediction", "renderWingoPerformanceDashboard", "renderPredictionHistory",
 "renderStrategyHistory", "renderTimeframeComparison", "renderMartingaleStrategyCard"].forEach(name => {
    const f = window[name];
    if (typeof f !== "function") return;
    window[name] = function () {
        const t = performance.now();
        try { return f.apply(this, arguments); }
        finally {
            window.__pt = window.__pt || {};
            window.__pt[name] = (window.__pt[name] || 0) + (performance.now() - t);
        }
    };
});


// Auto-refresh & 90s stall watchdog
window.__wingoLastSuccessAt = Date.now();
setInterval(() => {
    if (document.hidden) return;
    const tf = globalState?.activeTimeframe || "30s";
    if (Date.now() - (window.__wingoLastSuccessAt || 0) > 35000 && typeof fetchWingoHistory === "function") {
        fetchWingoHistory(tf);
    }
    if (Date.now() - (window.__wingoLastSuccessAt || 0) > 90000) {
        window.__wingoLastSuccessAt = Date.now();
        try {
            const k = 'ak_reloads';
            const n = JSON.parse(sessionStorage.getItem(k) || '[]').filter(t => Date.now() - t < 600000);
            if (n.length < 2) { n.push(Date.now()); sessionStorage.setItem(k, JSON.stringify(n)); location.reload(); }
            else if (typeof fetchWingoHistory === 'function') fetchWingoHistory(globalState?.activeTimeframe || '30s');
        } catch (e) {}
    }
}, 15000);


// Free 100% On-Device Online Logistic Neural AI (no API key required)
function runOnDeviceWingoAI(records) {
    const valid = (Array.isArray(records) ? records : [])
        .filter(r =>
            r &&
            /^\d+$/.test(String(r.period)) &&
            Number.isInteger(Number(r.number)) &&
            Number(r.number) >= 0 &&
            Number(r.number) <= 9
        )
        .slice()
        .sort((a, b) => {
            const x = BigInt(a.period), y = BigInt(b.period);
            return x < y ? -1 : x > y ? 1 : 0;
        });
    if (valid.length < 40) return null;

    const nums = valid.map(r => Number(r.number));
    const bs = nums.map(n => (n >= 5 ? 1 : 0)); // 1=BIG, 0=SMALL
    const col = nums.map(n => (n % 2 === 1 ? 1 : 0)); // 1=GREEN, 0=RED

    function trainBinary(seq) {
        const w = Array(8).fill(0);
        let bias = 0;
        const lr = 0.06;
        const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-10, Math.min(10, z))));
        const featAt = idx => {
            let streak = 0;
            const last = seq[idx - 1];
            for (let k = idx - 1; k >= 0 && seq[k] === last; k--) streak++;
            const s10 = seq.slice(Math.max(0, idx - 10), idx);
            const s20 = seq.slice(Math.max(0, idx - 20), idx);
            const r10 = s10.reduce((a, b) => a + b, 0) / s10.length;
            const r20 = s20.reduce((a, b) => a + b, 0) / s20.length;
            return [
                seq[idx - 1] ? 1 : -1,
                seq[idx - 2] ? 1 : -1,
                seq[idx - 3] ? 1 : -1,
                seq[idx - 4] ? 1 : -1,
                seq[idx - 5] ? 1 : -1,
                Math.min(1, streak / 5) * (last ? 1 : -1),
                (r10 - 0.5) * 2,
                (r20 - 0.5) * 2
            ];
        };
        const start = Math.max(20, seq.length - 400);
        for (let i = start; i < seq.length; i++) {
            const x = featAt(i);
            let z = bias;
            for (let j = 0; j < 8; j++) z += w[j] * x[j];
            const pred = sigmoid(z);
            const err = seq[i] - pred;
            bias += lr * err;
            for (let j = 0; j < 8; j++) w[j] += lr * err * x[j];
        }
        const xNext = featAt(seq.length);
        let zNext = bias;
        for (let j = 0; j < 8; j++) zNext += w[j] * xNext[j];
        return sigmoid(zNext);
    }

    const tfAi = (typeof globalState !== "undefined" && globalState.activeTimeframe) || "30s";
    const lastPeriodAi = String(valid[valid.length - 1].period);
    const brainKey = "wingo_ai_brain_" + tfAi;
    let brain = {};
    try { brain = JSON.parse(localStorage.getItem(brainKey) || "{}"); } catch (_) { brain = {}; }
    if (!brain || typeof brain !== "object") brain = {};

    function trainAndBacktest(seq, tag) {
        const F = 12;
        const saved = brain[tag] && Array.isArray(brain[tag].w) && brain[tag].w.length === F ? brain[tag] : null;
        const w = saved ? saved.w.slice() : Array(F).fill(0);
        let bias = saved && typeof saved.bias === "number" ? saved.bias : 0;
        let outcomes = saved && Array.isArray(saved.outcomes) ? saved.outcomes.slice(-15) : [];
        const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-10, Math.min(10, z))));
        const patBias = (idx, k) => {
            if (idx < k + 5) return 0;
            let m = 0, ones = 0;
            const winStart = Math.max(k, idx - 180);
            for (let i = winStart; i < idx - k; i++) {
                let ok = true;
                for (let d = 0; d < k; d++) if (seq[i + d] !== seq[idx - k + d]) { ok = false; break; }
                if (ok) { m++; if (seq[i + k]) ones++; }
            }
            return m ? ((ones / m) - 0.5) * 2 : 0;
        };
        const featAt = idx => {
            let streak = 0;
            const last = seq[idx - 1];
            for (let k = idx - 1; k >= 0 && seq[k] === last; k--) streak++;
            const s10 = seq.slice(Math.max(0, idx - 10), idx);
            const s20 = seq.slice(Math.max(0, idx - 20), idx);
            let flips = 0;
            for (let i = 1; i < s10.length; i++) if (s10[i] !== s10[i - 1]) flips++;
            const altRate = s10.length > 1 ? (flips / (s10.length - 1) - 0.5) * 2 : 0;
            return [
                seq[idx - 1] ? 1 : -1,
                seq[idx - 2] ? 1 : -1,
                seq[idx - 3] ? 1 : -1,
                seq[idx - 4] ? 1 : -1,
                seq[idx - 5] ? 1 : -1,
                Math.min(1, streak / 5) * (last ? 1 : -1),
                (s10.reduce((a, b) => a + b, 0) / s10.length - 0.5) * 2,
                (s20.reduce((a, b) => a + b, 0) / s20.length - 0.5) * 2,
                patBias(idx, 2),
                patBias(idx, 3),
                altRate,
                (Number(valid[idx - 1]?.period?.slice(-1) || 0) % 2 === 1) ? 1 : -1
            ];
        };

        // Learn from own mistake on the latest settled period (2x penalty on FAIL)
        if (saved && saved.lastPeriod && saved.lastPeriod !== lastPeriodAi && saved.lastFeat && saved.lastPred != null) {
            const actual = seq[seq.length - 1];
            const passed = (saved.lastPred >= 0.5 ? 1 : 0) === actual;
            outcomes.push(passed ? 1 : 0);
            if (outcomes.length > 15) outcomes = outcomes.slice(-15);
            const lrErr = passed ? 0.05 : 0.14;
            const err = actual - saved.lastPred;
            bias += lrErr * err;
            for (let j = 0; j < F; j++) w[j] = Math.max(-3, Math.min(3, w[j] + lrErr * err * saved.lastFeat[j]));
        }

        const start = Math.max(20, seq.length - 250);
        let hits = 0, tested = 0;
        for (let i = start; i < seq.length; i++) {
            const x = featAt(i);
            let z = bias;
            for (let j = 0; j < F; j++) z += w[j] * x[j];
            const pred = sigmoid(z);
            if (i >= seq.length - 60) {
                tested++;
                if ((pred >= 0.5 ? 1 : 0) === seq[i]) hits++;
            }
            const err = seq[i] - pred;
            const lr = (pred >= 0.5 ? 1 : 0) === seq[i] ? 0.04 : 0.08;
            bias += lr * err;
            for (let j = 0; j < F; j++) w[j] = Math.max(-3, Math.min(3, w[j] + lr * err * x[j]));
        }
        const xNext = featAt(seq.length);
        let zNext = bias;
        for (let j = 0; j < F; j++) zNext += w[j] * xNext[j];
        let rawProb = sigmoid(zNext);
        const recent10 = outcomes.slice(-10);
        const autoFlipped = recent10.length >= 8 && recent10.reduce((a, b) => a + b, 0) <= 4;
        const prob = autoFlipped ? (1 - rawProb) : rawProb;

        brain[tag] = { w, bias, outcomes, lastPeriod: lastPeriodAi, lastPred: rawProb, lastFeat: xNext };
        return { prob, acc: tested ? (hits / tested * 100) : 50 };
    }

    const bsRes = trainAndBacktest(bs, "bs");
    const colRes = trainAndBacktest(col, "col");
    try { localStorage.setItem(brainKey, JSON.stringify(brain)); } catch (_) {}
    const pBig = bsRes.prob;
    const pGreen = colRes.prob;
    const wantBig = pBig >= 0.5;
    const wantGreen = pGreen >= 0.5;
    const bsConfNum = (wantBig ? pBig : 1 - pBig) * 100;
    const colConfNum = (wantGreen ? pGreen : 1 - pGreen) * 100;

    // Pick best matching digit from recent weighted frequency matching AI size & colour
    const dScores = Array(10).fill(0);
    nums.slice(-40).forEach((n, i, arr) => {
        dScores[n] += Math.pow(0.92, arr.length - 1 - i);
    });
    const bestDigit = [0,1,2,3,4,5,6,7,8,9]
        .filter(d => (d >= 5) === wantBig && (d % 2 === 1) === wantGreen)
        .sort((a, b) => dScores[b] - dScores[a])[0] ?? (wantBig ? (wantGreen ? 7 : 6) : (wantGreen ? 3 : 2));

    return {
        bsLabel: wantBig ? "BIG" : "SMALL",
        bsConf: ((wantBig ? pBig : 1 - pBig) * 100).toFixed(1),
        colLabel: wantGreen ? "GREEN" : "RED",
        colConf: ((wantGreen ? pGreen : 1 - pGreen) * 100).toFixed(1),
        digit: bestDigit,
        bsConfNum,
        colConfNum,
        bsAcc60: bsRes.acc.toFixed(1),
        trainedRounds: Math.min(400, valid.length - 20)
    };
}


// ---- LCG card: X(n+1) = (a*X(n) + c) mod 10 ----
function lcgFit(h) {
    const pairs = h.length - 1;
    let best = -1, ba = 0, bc = 0;
    for (let a = 0; a < 10; a++) {
        for (let c = 0; c < 10; c++) {
            let ok = 0;
            for (let i = 0; i < pairs; i++) {
                if ((a * h[i] + c) % 10 === h[i + 1]) ok++;
            }
            if (ok > best) { best = ok; ba = a; bc = c; }
        }
    }
    return { a: ba, c: bc, ratio: best / pairs };
}

function renderLcgCard() {
    const host = document.getElementById("strategyHistory");
    if (!host || !host.parentNode) return;
    const tf = (globalState && globalState.activeTimeframe) || "30s";
    const recs = (typeof latestWingoRecordsByTimeframe !== "undefined" && latestWingoRecordsByTimeframe[tf]) || [];
    const seq = recs
        .filter(r => r && /^\d+$/.test(String(r.period)) && /^[0-9]$/.test(String(r.number).trim()))
        .slice()
        .sort((x, y) => { const a = BigInt(x.period), b = BigInt(y.period); return a < b ? -1 : a > b ? 1 : 0; })
        .map(r => Number(r.number));

    let card = document.getElementById("lcgCard");
    if (!card) {
        card = document.createElement("div");
        card.id = "lcgCard";
        card.className = "rounded-lg border border-cyan-900 bg-slate-950 p-3 mb-3";
        host.parentNode.insertBefore(card, host);
    }
    const key = tf + "|" + seq.length + "|" + seq[seq.length - 1];
    if (card.__key === key) return;
    card.__key = key;

    if (seq.length < 41) {
        card.innerHTML = '<strong class="text-sm text-cyan-300">LCG TEST · (a·X + c) mod 10</strong>' +
            '<p class="text-[10px] text-slate-400 mt-1">Kam data (' + seq.length + ' records). Kam se kam 41 chahiye.</p>';
        return;
    }

    const win = seq.slice(-40);
    const f = lcgFit(win);
    const fitPct = f.ratio * 100;
    const hasSignal = f.ratio >= 0.25;
    const next = (f.a * win[win.length - 1] + f.c) % 10;
    const nextSize = next >= 5 ? "BIG" : "SMALL";

    window.__lcgWinCache = window.__lcgWinCache || new Map();
    if (window.__lcgWinCache.size > 600) window.__lcgWinCache.clear();
    let signals = 0, pass = 0, bsPass = 0;
    for (let i = Math.max(40, seq.length - 300); i < seq.length; i++) {
        const w = seq.slice(i - 40, i);
        const wk = w.join("");
        let g = window.__lcgWinCache.get(wk);
        if (!g) { g = lcgFit(w); window.__lcgWinCache.set(wk, g); }
        if (g.ratio >= 0.25) {
            signals++;
            const pred = (g.a * w[39] + g.c) % 10;
            if (pred === seq[i]) pass++;
            if ((pred >= 5) === (seq[i] >= 5)) bsPass++;
        }
    }
    const rate = signals ? (pass / signals * 100).toFixed(1) + "%" : "-";
    const bsRate = signals ? (bsPass / signals * 100).toFixed(1) + "%" : "-";

    card.innerHTML =
        '<strong class="text-sm text-cyan-300">LCG TEST · X(n+1) = (a·X(n) + c) mod 10</strong>' +
        '<p class="text-[10px] text-slate-400 mt-1">Aakhri 40 digits par best (a, c) fit (≥25% pairs match) — Exact # aur B/S dono backtest.</p>' +
        '<p class="font-black text-lg mt-1 ' + (hasSignal ? 'text-emerald-400' : 'text-slate-400') + '">' +
            (hasSignal ? ('NEXT # ' + next + ' · ' + nextSize) : ('BEST GUESS # ' + next + ' · ' + nextSize + ' (Weak)')) + '</p>' +
        '<p class="text-[10px] text-slate-300 mt-1">Best fit: a=' + f.a + ', c=' + f.c + ' · ' + fitPct.toFixed(1) + '% pairs match' +
            ' (random digits par ~25-30% normal hai)</p>' +
        '<p class="text-[10px] text-slate-400 mt-1">Pichhle ' + Math.min(300, seq.length - 40) + ' rounds: signals ' + signals +
            ' · # PASS ' + pass + ' (' + rate + ') · B/S PASS ' + bsPass + ' (' + bsRate + ')</p>';
}


window.__fastFetchTimers = window.__fastFetchTimers || {};
function fastFetchOnClose(tf) {
    const prevTop = latestLiveWingoRecordsByTimeframe?.[tf]?.[0]?.period || "";
    (window.__fastFetchTimers[tf] || []).forEach(clearTimeout);
    window.__fastFetchTimers[tf] = [];
    setTimeout(() => fetchWingoHistory(tf), 600);
    [1600, 3000, 5000].forEach(delay => {
        const tid = setTimeout(() => {
            const curTop = latestLiveWingoRecordsByTimeframe?.[tf]?.[0]?.period || "";
            if (!curTop || curTop === prevTop) fetchWingoHistory(tf);
        }, delay);
        window.__fastFetchTimers[tf].push(tid);
    });
}

(function () {
    const orig = window.renderStrategyHistory;
    if (typeof orig !== "function" || orig.__nonBlocking) return;
    let shTimer = null;
    window.renderStrategyHistory = function (...args) {
        clearTimeout(shTimer);
        shTimer = setTimeout(() => {
            orig.apply(this, args);
            try { updateWingoTimers(); } catch (_) {}
        }, 16);
    };
    window.renderStrategyHistory.__nonBlocking = true;
})();


(function () {
    const orig = window.calculateHistoricalBacktest;
    if (typeof orig !== "function" || orig.__cached) return;
    window.__btCache = window.__btCache || {};
    window.calculateHistoricalBacktest = function (records) {
        const arr = Array.isArray(records) ? records.slice(0, 1500) : [];
        const k = arr.length + ":" + (arr[0]?.period || "");
        if (window.__btCache[k]) return window.__btCache[k];
        const res = orig.call(this, arr);
        if (Object.keys(window.__btCache).length > 8) window.__btCache = {};
        window.__btCache[k] = res;
        return res;
    };
    window.calculateHistoricalBacktest.__cached = true;
})();


// Legacy digit-pattern twin removed: it incorrectly inferred BIG/SMALL from digit-pattern matches.
function renderHardcorePatternCard() {
    const existingCard = document.getElementById("hardcorePatternCard");
    if (existingCard) existingCard.remove();
}


// ============================================================================
// STRATEGY ENSEMBLE + BEHAVIOUR MATRIX (Strict Walk-Forward, Zero Look-Ahead)
// ============================================================================
var STRATEGY_REGISTRY = [
    {
        id: "freq",
        name: "Base Frequency",
        predict(seq, idx) {
            if (idx <= 0) return 0.5;
            const s0 = Math.max(0, idx - 300);
            let ones = 0;
            for (let i = s0; i < idx; i++) if (seq[i] === 1) ones++;
            return (ones + 1) / ((idx - s0) + 2);
        }
    },
    {
        id: "ma10",
        name: "Short Mean (10)",
        predict(seq, idx) {
            const start = Math.max(0, idx - 10);
            const n = idx - start;
            if (!n) return 0.5;
            let ones = 0;
            for (let i = start; i < idx; i++) if (seq[i] === 1) ones++;
            return (ones + 2) / (n + 4);
        }
    },
    {
        id: "ma30",
        name: "Medium Mean (30)",
        predict(seq, idx) {
            const start = Math.max(0, idx - 30);
            const n = idx - start;
            if (!n) return 0.5;
            let ones = 0;
            for (let i = start; i < idx; i++) if (seq[i] === 1) ones++;
            return (ones + 3) / (n + 6);
        }
    },
    {
        id: "markov1",
        name: "Markov 1-Step",
        predict(seq, idx) {
            if (idx < 5) return 0.5;
            const last = seq[idx - 1];
            let tot = 0, ones = 0;
            for (let i = Math.max(1, idx - 300); i < idx; i++) {
                if (seq[i - 1] === last) { tot++; if (seq[i] === 1) ones++; }
            }
            return (ones + 1) / (tot + 2);
        }
    },
    {
        id: "markov2",
        name: "Markov 2-Gram",
        predict(seq, idx) {
            if (idx < 8) return 0.5;
            const a = seq[idx - 2], b = seq[idx - 1];
            let tot = 0, ones = 0;
            for (let i = Math.max(2, idx - 300); i < idx; i++) {
                if (seq[i - 2] === a && seq[i - 1] === b) { tot++; if (seq[i] === 1) ones++; }
            }
            return (ones + 1) / (tot + 2);
        }
    },
    {
        id: "streak_follow",
        name: "Streak Momentum",
        predict(seq, idx) {
            if (idx < 6) return 0.5;
            const last = seq[idx - 1];
            let st = 0;
            for (let k = idx - 1; k >= 0 && seq[k] === last; k--) st++;
            const targetBucket = Math.min(3, st);
            let tot = 0, ones = 0;
            for (let i = Math.max(1, idx - 300); i < idx; i++) {
                const pLast = seq[i - 1];
                let pst = 0;
                for (let k = i - 1; k >= 0 && seq[k] === pLast; k--) pst++;
                if (pLast === last && Math.min(3, pst) === targetBucket) {
                    tot++;
                    if (seq[i] === 1) ones++;
                }
            }
            return (ones + 2) / (tot + 4);
        }
    },
    {
        id: "streak_fade",
        name: "Streak Fade (3+)",
        predict(seq, idx) {
            if (idx < 3) return 0.5;
            const last = seq[idx - 1];
            let st = 0;
            for (let k = idx - 1; k >= 0 && seq[k] === last; k--) st++;
            if (st < 3) return 0.5;
            return last === 1 ? 0.42 : 0.58;
        }
    },
    {
        id: "logistic_ai",
        name: "Walk-Forward Logistic",
        predict(seq, idx) {
            if (idx < 30) return 0.5;
            const F = 6;
            const w = new Array(F).fill(0);
            let bias = 0;
            const lr = 0.03, l2 = 0.02;
            const sig = z => 1 / (1 + Math.exp(-Math.max(-10, Math.min(10, z))));
            const feat = t => {
                const l1 = seq[t - 1] ? 1 : -1;
                const l2v = seq[t - 2] ? 1 : -1;
                const l3 = seq[t - 3] ? 1 : -1;
                let st = 0;
                for (let k = t - 1; k >= 0 && seq[k] === seq[t - 1]; k--) st++;
                let s10 = 0;
                const b10 = Math.max(0, t - 10);
                for (let k = b10; k < t; k++) s10 += seq[k];
                const r10 = ((s10 / (t - b10 || 1)) - 0.5) * 2;
                let flips = 0;
                for (let k = b10 + 1; k < t; k++) if (seq[k] !== seq[k - 1]) flips++;
                const alt = (t - b10 > 1) ? (flips / (t - b10 - 1) - 0.5) * 2 : 0;
                return [l1, l2v, l3, Math.min(1, st / 5) * l1, r10, alt];
            };
            const trainStart = Math.max(12, idx - 120);
            for (let t = trainStart; t < idx; t++) {
                const x = feat(t);
                let z = bias;
                for (let j = 0; j < F; j++) z += w[j] * x[j];
                const pred = sig(z);
                const err = seq[t] - pred;
                bias += lr * err;
                for (let j = 0; j < F; j++) w[j] += lr * (err * x[j] - l2 * w[j]);
            }
            const xn = feat(idx);
            let zn = bias;
            for (let j = 0; j < F; j++) zn += w[j] * xn[j];
            return sig(zn);
        }
    },
    {
        id: "naive_bayes",
        name: "Walk-Forward Naive Bayes",
        predict(seq, idx) { return window.WingoStrategyAlgorithms.naiveBayesProbability(seq, idx); }
    },
    {
        id: "decision_stump",
        name: "Decision Stump",
        predict(seq, idx) { return window.WingoStrategyAlgorithms.decisionStumpProbability(seq, idx); }
    },
    {
        id: "online_perceptron",
        name: "Online Perceptron",
        predict(seq, idx) { return window.WingoStrategyAlgorithms.onlinePerceptronProbability(seq, idx); }
    },
    {
        id: "stacking_meta",
        name: "Walk-Forward Stacking Meta-Learner",
        predict(seq, idx) { return window.WingoStrategyAlgorithms.stackingProbability(seq, idx); }
    }
];

function erfcApprox(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    return poly * Math.exp(-x * x);
}

function twoSidedPValue(z) {
    return Math.min(1, Math.max(0, erfcApprox(Math.abs(z) / Math.SQRT2)));
}

function getContextBuckets(seq, idx, tf) {
    const last = seq[idx - 1];
    let st = 0;
    for (let k = idx - 1; k >= 0 && seq[k] === last; k--) st++;
    const stBucket = st >= 5 ? "streak_5+" : "streak_" + st;
    const transBucket = (idx >= 2 && seq[idx - 1] === seq[idx - 2]) ? "last_same" : "last_flip";
    const b10 = Math.max(0, idx - 10);
    let ones10 = 0;
    for (let k = b10; k < idx; k++) ones10 += seq[k];
    const r10 = ones10 / (idx - b10 || 1);
    const ratioBucket = r10 <= 0.3 ? "r10_low" : r10 >= 0.7 ? "r10_high" : "r10_mid";
    return [stBucket, transBucket, ratioBucket, "tf_" + (tf || "30s")];
}

function runStrategyEnsembleAnalyzer(seq, tf = "30s") {
    const K = STRATEGY_REGISTRY.length;
    const bonfAlpha = 0.05 / K;
    const buckets = [
        "streak_1", "streak_2", "streak_3", "streak_4", "streak_5+",
        "last_same", "last_flip", "r10_low", "r10_mid", "r10_high", "tf_" + (tf || "30s")
    ];

    if (!Array.isArray(seq) || seq.length < 40) {
        return {
            signal: "WAIT: No statistical edge",
            probBig: 0.5,
            rawProbBig: 0.5,
            holdout: { hits: 0, n: 0, accuracy: 50, z: 0, p: 1 },
            bonfAlpha,
            strategies: [],
            buckets,
            matrix: {}
        };
    }

    const evalN = Math.min(400, seq.length - 30);
    const startIdx = seq.length - evalN;
    const holdN = Math.min(100, evalN);
    const holdStart = seq.length - holdN;

    const stats = STRATEGY_REGISTRY.map(s => ({
        id: s.id, name: s.name, hits: 0, n: 0, brierSum: 0, recentHits: []
    }));
    const matrix = {};
    for (const s of STRATEGY_REGISTRY) {
        matrix[s.id] = {};
        for (const b of buckets) matrix[s.id][b] = { hits: 0, n: 0 };
    }

    // Hedge weights updated strictly on past log-loss
    let weights = new Array(K).fill(1 / K);
    const eta = 0.5;
    let holdHits = 0, holdCount = 0;
    let holdoutWeights = null;

    for (let i = startIdx; i < seq.length; i++) {
        const y = seq[i];
        const ctxBuckets = getContextBuckets(seq, i, tf);
        const preds = new Array(K);
        let ensProb = 0;
        if (i === holdStart) holdoutWeights = weights.slice();
        const predictionWeights = i >= holdStart ? holdoutWeights : weights;

        for (let k = 0; k < K; k++) {
            const p = Math.min(0.99, Math.max(0.01, Number(STRATEGY_REGISTRY[k].predict(seq, i)) || 0.5));
            preds[k] = p;
            ensProb += predictionWeights[k] * p;

            const pass = (p >= 0.5 ? 1 : 0) === y ? 1 : 0;
            stats[k].n++;
            stats[k].hits += pass;
            stats[k].brierSum += (p - y) * (p - y);
            stats[k].recentHits.push(pass);

            for (const b of ctxBuckets) {
                if (matrix[STRATEGY_REGISTRY[k].id][b]) {
                    matrix[STRATEGY_REGISTRY[k].id][b].n++;
                    matrix[STRATEGY_REGISTRY[k].id][b].hits += pass;
                }
            }
        }

        const shrunkEns = 0.5 + (ensProb - 0.5) * 0.6;
        if (i >= holdStart) {
            holdCount++;
            if ((shrunkEns >= 0.5 ? 1 : 0) === y) holdHits++;
        }

        // Exponentially-weighted log-loss update AFTER observing seq[i]
        let wSum = 0;
        for (let k = 0; k < K; k++) {
            const p = preds[k];
            const logLoss = -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
            weights[k] *= Math.exp(-eta * logLoss);
            wSum += weights[k];
        }
        if (wSum > 0) {
            for (let k = 0; k < K; k++) weights[k] /= wSum;
        } else {
            weights = new Array(K).fill(1 / K);
        }
    }

    const strategyRows = stats.map((st, idx) => {
        const acc = st.n ? (st.hits / st.n) * 100 : 50;
        const z = st.n ? (st.hits - st.n / 2) / Math.sqrt(st.n / 4) : 0;
        const p = twoSidedPValue(z);
        const r50 = st.recentHits.slice(-50);
        const r100 = st.recentHits.slice(-100);
        const roll50 = r50.length ? (r50.reduce((a, b) => a + b, 0) / r50.length) * 100 : 50;
        const roll100 = r100.length ? (r100.reduce((a, b) => a + b, 0) / r100.length) * 100 : 50;
        const status = st.n >= 30 && p < bonfAlpha ? (z > 0 ? "Edge" : "Worse") : "No edge";
        return {
            id: st.id,
            name: st.name,
            n: st.n,
            hits: st.hits,
            accuracy: acc,
            roll50,
            roll100,
            brier: st.n ? st.brierSum / st.n : 0.25,
            z,
            p,
            weight: weights[idx],
            status
        };
    });

    for (const sId of Object.keys(matrix)) {
        for (const b of buckets) {
            const c = matrix[sId][b];
            if (c.n < 30) {
                c.status = "insufficient";
                c.accuracy = null;
            } else {
                c.accuracy = (c.hits / c.n) * 100;
                c.z = (c.hits - c.n / 2) / Math.sqrt(c.n / 4);
                c.p = twoSidedPValue(c.z);
                c.status = c.p < bonfAlpha ? (c.z > 0 ? "edge" : "worse") : "neutral";
            }
        }
    }

    // Next-round ensemble probability using weights learned strictly from past rounds
    let nextRaw = 0;
    for (let k = 0; k < K; k++) {
        const p = Math.min(0.99, Math.max(0.01, Number(STRATEGY_REGISTRY[k].predict(seq, seq.length)) || 0.5));
        nextRaw += weights[k] * p;
    }
    const nextShrunk = 0.5 + (nextRaw - 0.5) * 0.6;

    const holdAcc = holdCount ? (holdHits / holdCount) * 100 : 50;
    const holdZ = holdCount ? (holdHits - holdCount / 2) / Math.sqrt(holdCount / 4) : 0;
    const holdP = twoSidedPValue(holdZ);

    const hasEdge = holdCount >= 100 && holdZ > 0 && holdP < bonfAlpha;
    const signal = hasEdge ? (nextShrunk >= 0.5 ? "BIG" : "SMALL") : "WAIT: No statistical edge";
    const probBig = hasEdge ? nextShrunk : 0.5;

    return {
        signal,
        probBig,
        rawProbBig: nextShrunk,
        holdout: { hits: holdHits, n: holdCount, accuracy: holdAcc, z: holdZ, p: holdP },
        bonfAlpha,
        strategies: strategyRows,
        buckets,
        matrix
    };
}

function renderStrategyEnsemblePanel() {
    const anchor = document.getElementById("strategyHistory");
    if (!anchor || !anchor.parentNode) return;

    const tf = (typeof globalState !== "undefined" && globalState.activeTimeframe) || "30s";
    const recs = (typeof latestWingoRecordsByTimeframe !== "undefined" && latestWingoRecordsByTimeframe[tf]) || [];
    const sorted = recs
        .filter(r => r && /^\d+$/.test(String(r.period)) && /^[0-9]$/.test(String(r.number).trim()))
        .slice()
        .sort((a, b) => { const x = BigInt(a.period), y = BigInt(b.period); return x < y ? -1 : x > y ? 1 : 0; });

    let panel = document.getElementById("strategyEnsemblePanel");
    if (!panel) {
        panel = document.createElement("div");
        panel.id = "strategyEnsemblePanel";
        panel.className = "rounded-xl border border-cyan-500/40 bg-slate-950 p-3.5 mb-3 text-xs";
        anchor.parentNode.insertBefore(panel, anchor);
    }

    const lastP = sorted.length ? String(sorted[sorted.length - 1].period) : "";
    // Include the complete normalized sequence in the cache key so corrected/backfilled
    // history with unchanged row count and latest period still refreshes the analysis.
    let historyHash = 2166136261;
    for (const row of sorted) {
        const token = String(row.period) + ":" + String(row.number) + ";";
        for (let i = 0; i < token.length; i++) {
            historyHash ^= token.charCodeAt(i);
            historyHash = Math.imul(historyHash, 16777619);
        }
    }
    const cacheK = tf + "|" + sorted.length + "|" + lastP + "|" + (historyHash >>> 0);
    if (panel.__key === cacheK) return;
    panel.__key = cacheK;

    const seq = sorted.map(r => (Number(r.number) >= 5 ? 1 : 0));
    const res = runStrategyEnsembleAnalyzer(seq, tf);
    const h = res.holdout;
    const pctDisplay = (res.probBig * 100).toFixed(1) + "%";
    const sigCls = res.signal === "BIG" ? "text-emerald-400" : res.signal === "SMALL" ? "text-rose-400" : "text-amber-300";

    const stratRowsHtml = res.strategies.map(st => {
        const stCls = st.status === "Edge" ? "text-emerald-300 font-bold" : st.status === "Worse" ? "text-rose-300 font-bold" : "text-slate-400";
        return `<tr class="border-t border-slate-800/80">
            <td class="px-2 py-1.5 font-semibold text-slate-200">${escapeHtml(st.name)}</td>
            <td class="px-2 py-1.5">${st.n}</td>
            <td class="px-2 py-1.5 text-emerald-300">${st.hits}</td>
            <td class="px-2 py-1.5 text-rose-300">${st.n - st.hits}</td>
            <td class="px-2 py-1.5 font-mono">${st.accuracy.toFixed(1)}%</td>
            <td class="px-2 py-1.5 font-mono">${st.z.toFixed(2)}</td>
            <td class="px-2 py-1.5 font-mono">${st.p.toExponential(1)}</td>
            <td class="px-2 py-1.5 ${stCls}">${st.status}</td>
        </tr>`;
    }).join("");

    const bucketLabels = {
        "streak_1": "St=1", "streak_2": "St=2", "streak_3": "St=3", "streak_4": "St=4", "streak_5+": "St=5+",
        "last_same": "Same", "last_flip": "Flip", "r10_low": "R10≤0.3", "r10_mid": "R10 Mid", "r10_high": "R10≥0.7"
    };
    const showBuckets = [...Object.keys(bucketLabels), "tf_" + tf];
    const heatHtml = res.strategies.map(st => {
        const cells = showBuckets.map(b => {
            const c = res.matrix[st.id]?.[b];
            if (!c || c.n < 30) return `<td class="px-1.5 py-1 text-center text-slate-500 bg-slate-900/50" title="n=${c ? c.n : 0}">insufficient data</td>`;
            const bg = c.status === "edge" ? "bg-emerald-500/20 text-emerald-300 font-bold" : c.status === "worse" ? "bg-rose-500/20 text-rose-300 font-bold" : "bg-slate-800/60 text-slate-300";
            return `<td class="px-1.5 py-1 text-center font-mono ${bg}" title="n=${c.n}, p=${c.p.toExponential(1)}">${c.accuracy.toFixed(0)}% (${c.hits}/${c.n})</td>`;
        }).join("");
        return `<tr class="border-t border-slate-800/80"><td class="px-2 py-1 font-semibold text-slate-200 whitespace-nowrap">${escapeHtml(st.name)}</td>${cells}</tr>`;
    }).join("");

    panel.innerHTML = `
        <div class="flex items-center justify-between flex-wrap gap-2">
            <strong class="text-sm text-cyan-300">📊 STRATEGY REPORT · ENSEMBLE & BEHAVIOUR MATRIX</strong>
            <span class="text-[10px] text-slate-400">Bonferroni α = ${res.bonfAlpha.toFixed(4)} (K=${res.strategies.length})</span>
        </div>
        <div class="mt-2 rounded-lg border border-slate-800 bg-slate-900/80 p-2.5">
            <div class="font-black text-base ${sigCls}">${escapeHtml(res.signal)} · Model tilt BIG: ${pctDisplay}</div>
            <div class="text-[10px] text-slate-300 mt-0.5">Untouched walk-forward validation: ${h.hits}/${h.n} (${h.accuracy.toFixed(1)}%), z=${h.z.toFixed(2)}, p=${h.p.toExponential(2)}</div>
            <div class="text-[10px] text-amber-300 mt-1 font-semibold">Wingo random hai. Ye tool past results ka statistics dikhata hai, outcome predict nahi karta.</div>
        </div>
        <details class="mt-2.5">
            <summary class="cursor-pointer text-[11px] font-bold text-cyan-300 mb-1.5">▼ Strategy Report (${res.strategies.length} Strategies)</summary>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-[10px] min-w-[460px]">
                    <thead class="text-slate-400 border-b border-slate-800"><tr>
                        <th class="px-2 py-1">Strategy</th><th class="px-2 py-1">n</th><th class="px-2 py-1">Wins</th><th class="px-2 py-1">Losses</th><th class="px-2 py-1">Accuracy</th><th class="px-2 py-1">z</th><th class="px-2 py-1">p</th><th class="px-2 py-1">Status</th>
                    </tr></thead>
                    <tbody>${stratRowsHtml}</tbody>
                </table>
            </div>
        </details>
        <details class="mt-2.5">
            <summary class="cursor-pointer text-[11px] font-bold text-cyan-300 mb-1.5">▶ Behaviour Heatmap (Strategy × Context Bucket)</summary>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-[9px] min-w-[700px]">
                    <thead class="text-slate-400 border-b border-slate-800"><tr>
                        <th class="px-2 py-1">Strategy</th>${showBuckets.map(b => `<th class="px-1.5 py-1 text-center">${escapeHtml(bucketLabels[b] || b)}</th>`).join("")}
                    </tr></thead>
                    <tbody>${heatHtml}</tbody>
                </table>
            </div>
        </details>`;
}


/* __akPerfV1: open the site with ?perf=1 to see render timings on screen */
(function () {
    if (typeof location === "undefined" || typeof document === "undefined" || !/[?&]perf=1/.test(location.search)) return;
    const longs = [];
    try {
        new PerformanceObserver(list => {
            list.getEntries().forEach(e => { longs.push(Math.round(e.duration)); if (longs.length > 10) longs.shift(); });
        }).observe({ entryTypes: ["longtask"] });
    } catch (e) {}
    setInterval(() => {
        let o = document.getElementById("__perf_view");
        if (!o) {
            o = document.createElement("div");
            o.id = "__perf_view";
            o.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;background:rgba(0,0,0,.85);color:#4ade80;font:10px monospace;padding:4px 6px;white-space:pre;max-height:35vh;overflow:auto;pointer-events:none";
            document.body.appendChild(o);
        }
        const p = document.getElementById("__perf");
        o.textContent = (window.__akCacheStat ? window.__akCacheStat() : "") + "LONG TASKS ms: " + (longs.join(", ") || "none") + "\n" + (p ? p.textContent : "no render yet");
    }, 1000);
})();


/* __akCachePruneV1: keep only the newest strategy caches (prevents memory growth) */
window.__akCacheStat = function () {
    try {
        const c = window.__strategyHtmlCache || {};
        const ks = Object.keys(c); let b = 0;
        ks.forEach(k => { b += String(c[k] || "").length; });
        return "STRAT CACHE keys=" + ks.length + " ~" + Math.round(b / 1024) + "KB\n";
    } catch (e) { return ""; }
};
(function () {
    const MAX = 4;
    const orig = window.renderStrategyHistory;
    if (typeof orig !== "function" || orig.__pruned) return;
    function prune() {
        const base = window.__strategyHtmlCache;
        if (!base) return;
        const keys = Object.keys(base);
        if (keys.length <= MAX) return;
        keys.slice(0, keys.length - MAX).forEach(k => {
            ["__strategyHtmlCache", "__strategyCardsCache", "__strategyMetaCache"].forEach(n => {
                if (window[n]) delete window[n][k];
            });
        });
    }
    const w = function () {
        try { return orig.apply(this, arguments); }
        finally { try { prune(); } catch (e) {} }
    };
    w.__pruned = true;
    window.renderStrategyHistory = w;
})();
