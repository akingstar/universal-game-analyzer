let firebaseSyncTimer = null;

let globalState = JSON.parse(localStorage.getItem('universal_terminal_v90')) || {
    activeTimeframe: '30s',
    baseBet: 10,
    strategy: 'martingale',
    reverseMode: false,
    timeframes: {
        '30s': { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } },
        '1m':  { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } },
        '3m':  { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } },
        '5m':  { total: 0, wins: 0, losses: 0, profit: 0, history: [], recoveryLevel: 0, aiWeights: { bigWeight: 50, smallWeight: 50 } }
    }
};

document.getElementById("baseBetSelect").value = globalState.baseBet || 10;
document.getElementById("strategySelect").value = globalState.strategy || 'martingale';

function switchTimeframe(tf) {
    globalState.activeTimeframe = tf;
    ['30s', '1m', '3m', '5m'].forEach(m => {
        const btn = document.getElementById("tab" + m);
        if (m === tf) {
            btn.className = "py-2 rounded-lg bg-emerald-500 text-slate-950 transition-all cursor-pointer font-bold shadow-md";
        } else {
            btn.className = "py-2 rounded-lg bg-slate-800 text-slate-400 hover:text-slate-200 transition-all cursor-pointer font-bold";
        }
    });
    document.getElementById("activeModeLabel").textContent = tf;
    document.getElementById("historyModeLabel").textContent = tf;
    if (window.__wingoHistoryReady &&
        latestWingoRecordsByTimeframe &&
        latestWingoRecordsByTimeframe[tf]) {
        latestWingoRecords = latestWingoRecordsByTimeframe[tf];
        if (typeof renderWingoHistory === "function")
            renderWingoHistory(latestWingoRecords);
    }
    saveState();
    renderDashboard();
    if (window.__wingoHistoryReady && ["30s", "1m"].includes(tf))
        fetchWingoHistory(tf);
}

function updateSettings() {
    globalState.baseBet = parseInt(document.getElementById("baseBetSelect").value);
    globalState.strategy = document.getElementById("strategySelect").value;
    saveState();
    renderDashboard();
}

function toggleReverseMode() {
    globalState.reverseMode = !globalState.reverseMode;
    saveState();
    renderDashboard();
}

function saveState() {
    localStorage.setItem('universal_terminal_v90', JSON.stringify(globalState));
    if (typeof queueFirebaseSync === "function") queueFirebaseSync();
}

function resetSession() {
    if (confirm("Reset Master AI memory and stats?")) {
        localStorage.removeItem('universal_terminal_v90');
        location.reload();
    }
}

function undoLast() {
    const tfData = globalState.timeframes[globalState.activeTimeframe];
    if (!tfData.history.length) {
        alert("Nothing to undo in this timeframe.");
        return;
    }
    const last = tfData.history.shift();
    if (last && Array.isArray(tfData.loggedPeriods)) {
        tfData.loggedPeriods = tfData.loggedPeriods.filter(
            period => String(period) !== String(last.period)
        );
    }
    if (last.prev) {
        Object.assign(tfData, last.prev);
    } else {
        tfData.total = tfData.history.length;
        tfData.wins = tfData.history.filter(h => h.win).length;
        tfData.losses = tfData.total - tfData.wins;
        tfData.profit = tfData.history.reduce((sum, h) => sum + (h.win ? h.stake * 0.95 : -h.stake), 0);
        tfData.recoveryLevel = 0;
    }
    saveState();
    renderDashboard();
}

function exportState() {
    const blob = new Blob([JSON.stringify(globalState, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `wingo-session-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function importState(input) {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    file.text().then(text => {
        const data = JSON.parse(text);
        const tfs = ['30s', '1m', '3m', '5m'];
        const valid = data && data.timeframes && tfs.every(tf => data.timeframes[tf] && Array.isArray(data.timeframes[tf].history));
        if (!valid) throw new Error("Not a valid session backup.");
        if (!tfs.includes(data.activeTimeframe)) data.activeTimeframe = '30s';
        if (![10, 50, 100, 500].includes(data.baseBet)) data.baseBet = 10;
        if (!['martingale', 'flat'].includes(data.strategy)) data.strategy = 'martingale';
        data.reverseMode = Boolean(data.reverseMode);
        if (!confirm("Restore this backup? Current local session will be replaced.")) return;
        localStorage.setItem('universal_terminal_v90', JSON.stringify(data));
        location.reload();
    }).catch(err => alert("Restore failed: " + err.message));
}

// Master Algorithmic Analysis Engine (Studocu + Scribd + Filo + Pattern Triggers)
function runMasterAnalysis() {
    const tf = globalState.activeTimeframe;
    const records = ["30s", "1m"].includes(tf)
        ? (latestLiveWingoRecordsByTimeframe[tf] || []).slice(0, 10)
        : [];

    if (!["30s", "1m"].includes(tf)) {
        return {
            signal: "WAIT", number: "-", color: "No verified live source",
            confidence: 0,
            pattern: tf + " live history source is not verified yet"
        };
    }

    if (!records.length) {
        return {
            signal: "WAIT",
            number: "-",
            color: "Waiting for live history",
            confidence: 0,
            pattern: "Waiting for real WinGo API results"
        };
    }

    const bigCount = records.filter(r => r.size === "BIG").length;
    const smallCount = records.filter(r => r.size === "SMALL").length;

    let rawSignal;
    if (bigCount > smallCount) rawSignal = "BIG";
    else if (smallCount > bigCount) rawSignal = "SMALL";
    else rawSignal = records[0].size;

    let streak = 1;
    while (streak < records.length &&
           records[streak].size === records[0].size) {
        streak++;
    }

    let patternDesc =
        `LIVE API HISTORY ${records.length}: BIG ${bigCount}, SMALL ${smallCount}; ` +
        `latest streak ${records[0].size} × ${streak}`;

    if (globalState.reverseMode) {
        rawSignal = rawSignal === "BIG" ? "SMALL" : "BIG";
        patternDesc += " [INVERTED]";
    }

    // Choose the most frequent real number within the selected size.
    const candidates = records
        .filter(r => r.size === rawSignal)
        .slice(0, 10);

    const numberCounts = new Map();

    candidates.forEach((record, index) => {
        const item = numberCounts.get(record.number) || {count: 0, first: index};
        item.count++;
        numberCounts.set(record.number, item);
    });

    const ranked = [...numberCounts.entries()].sort((a, b) =>
        b[1].count - a[1].count || a[1].first - b[1].first
    );

    const predictedNum = ranked.length ? ranked[0][0] : records[0].number;

    patternDesc += `; NUMBER WINDOW ${candidates.length}: ${predictedNum} appeared ${ranked.length ? ranked[0][1].count : 0} times`;
    const predictedColor = predictedNum === 0
        ? "RED/VIOLET"
        : predictedNum === 5
            ? "GREEN/VIOLET"
            : predictedNum % 2 === 0 ? "RED" : "GREEN";

    // This is historical frequency, not a guaranteed win probability.
    const confidence = Math.round(
        Math.max(bigCount, smallCount) / records.length * 100
    );

    patternDesc += "; historical frequency only, not guaranteed";

    return {
        signal: rawSignal,
        number: predictedNum,
        color: predictedColor,
        confidence,
        pattern: patternDesc
    };
}

function executeOutcome(actualOutcome) {
    const periodInput = document.getElementById("periodInput");
    const currentPeriod = periodInput.value.trim();

    if (!currentPeriod) {
        alert("Enter period number!");
        return;
    }

    const tfData = globalState.timeframes[globalState.activeTimeframe];

    // Keep a persistent per-timeframe period ledger, including older entries.
    if (!Array.isArray(tfData.loggedPeriods)) {
        tfData.loggedPeriods = (tfData.history || [])
            .map(item => String(item.period))
            .filter(period => /^\\d+$/.test(period));
    }
    if (tfData.loggedPeriods.includes(currentPeriod)) {
        alert("This period is already recorded in this timeframe.");
        return;
    }

    const aiPrediction = runMasterAnalysis();
    if (aiPrediction.signal === "WAIT") {
        alert("Is timeframe ki verified live history abhi available nahi hai. Result log nahi kiya gaya.");
        return;
    }
    const isWin = (aiPrediction.signal === actualOutcome);
    const prevState = {
        total: tfData.total,
        wins: tfData.wins,
        losses: tfData.losses,
        profit: tfData.profit,
        recoveryLevel: tfData.recoveryLevel,
        aiWeights: { ...tfData.aiWeights }
    };

    // Reinforcement Learning update weights
    if (isWin) {
        if (actualOutcome === "BIG") tfData.aiWeights.bigWeight += 5;
        else tfData.aiWeights.smallWeight += 5;
    } else {
        if (actualOutcome === "BIG") tfData.aiWeights.smallWeight += 4;
        else tfData.aiWeights.bigWeight += 4;
    }

    let multiplier = 1;
    if (globalState.strategy === 'martingale') {
        multiplier = Math.pow(2, tfData.recoveryLevel);
    }

    const stake = globalState.baseBet * multiplier;

    tfData.total++;
    if (isWin) {
        tfData.wins++;
        tfData.profit += (stake * 0.95);
        tfData.recoveryLevel = 0;
    } else {
        tfData.losses++;
        tfData.profit -= stake;
        if (globalState.strategy === 'martingale') {
            tfData.recoveryLevel = Math.min(tfData.recoveryLevel + 1, 4);
        }
    }

    tfData.history.unshift({
        prev: prevState,
        period: currentPeriod,
        predicted: aiPrediction.signal,
        number: aiPrediction.number,
        color: aiPrediction.color,
        actual: actualOutcome,
        win: isWin,
        stake: stake,
        pattern: aiPrediction.pattern
    });

    if (tfData.history.length > 45) tfData.history.pop();
    tfData.loggedPeriods.push(currentPeriod);

    try {
        periodInput.value = (BigInt(currentPeriod) + 1n).toString();
    } catch (e) {
        periodInput.value = currentPeriod;
    }

    saveState();
    renderDashboard();
}

function renderDashboard() {
    const tfData = globalState.timeframes[globalState.activeTimeframe];
    const aiPrediction = runMasterAnalysis();

    const revBtn = document.getElementById("reverseToggleBtn");
    const revText = document.getElementById("reverseStatusText");
    if (globalState.reverseMode) {
        revBtn.className = "px-2.5 py-1 rounded-lg font-bold text-[11px] bg-amber-500/20 text-amber-400 border border-amber-500/40 transition-all cursor-pointer flex items-center gap-1 shadow-md";
        revText.textContent = "ON";
    } else {
        revBtn.className = "px-2.5 py-1 rounded-lg font-bold text-[11px] bg-slate-800 text-slate-300 border border-slate-700 transition-all cursor-pointer flex items-center gap-1";
        revText.textContent = "OFF";
    }

    const sigBox = document.getElementById("signalBox");
    sigBox.textContent = aiPrediction.signal;
    sigBox.className = `text-2xl font-black ${aiPrediction.signal === 'BIG' ? 'text-emerald-400' : 'text-rose-400'}`;

    document.getElementById("numberSignal").textContent = aiPrediction.number;
    
    const colorEl = document.getElementById("colorSignal");
    colorEl.textContent = aiPrediction.color;
    
    if (aiPrediction.color.includes('GREEN')) {
        colorEl.className = "text-xs font-black px-2.5 py-1 rounded inline-block mt-1 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30";
    } else if (aiPrediction.color.includes('VIOLET')) {
        colorEl.className = "text-xs font-black px-2.5 py-1 rounded inline-block mt-1 bg-purple-500/20 text-purple-400 border border-purple-500/30";
    } else {
        colorEl.className = "text-xs font-black px-2.5 py-1 rounded inline-block mt-1 bg-rose-500/20 text-rose-400 border border-rose-500/30";
    }

    document.getElementById("detectedPattern").textContent = aiPrediction.pattern;
    document.getElementById("confidenceText").textContent = aiPrediction.confidence + "%";
    document.getElementById("confidenceBar").style.width = aiPrediction.confidence + "%";

    const currentMultiplier = (globalState.strategy === 'martingale') ? Math.pow(2, tfData.recoveryLevel) : 1;
    const currentStake = globalState.baseBet * currentMultiplier;
    document.getElementById("suggestedStake").textContent = `₹${currentStake}`;
    document.getElementById("recoveryLevelBadge").textContent = `Lvl: ${tfData.recoveryLevel}`;

    document.getElementById("statTotal").textContent = tfData.total;
    const winRate = tfData.total > 0 ? ((tfData.wins / tfData.total) * 100).toFixed(1) : 0;
    document.getElementById("statWinRate").textContent = winRate + "%";
    renderAutoPredictionHistory(globalState.activeTimeframe);

    const plEl = document.getElementById("statPL");
    plEl.textContent = `₹${tfData.profit.toFixed(0)}`;
    plEl.className = `text-sm font-black ${tfData.profit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`;

    const logEl = document.getElementById("historyLog");
    if (tfData.history.length === 0) {
        logEl.innerHTML = `<div class="text-center text-xs text-slate-500 py-3">No rounds logged yet.</div>`;
    } else {
        logEl.innerHTML = tfData.history.map(item => `
            <div class="flex justify-between items-center bg-slate-950/70 p-2.5 rounded-xl border border-slate-800 text-xs">
                <div>
                    <span class="text-slate-400 font-mono text-[10px]">#${item.period}</span>
                    <div class="font-bold text-slate-300 mt-0.5">
                        Pred: <span class="${item.predicted==='BIG'?'text-emerald-400':'text-rose-400'}">${item.predicted}</span> (No: <span class="text-amber-400">${item.number}</span> / ${item.color}) | Real: ${item.actual}
                    </div>
                </div>
                <div class="text-right">
                    <span class="px-2 py-0.5 rounded font-bold text-[10px] ${item.win ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'}">
                        ${item.win ? `WIN (+₹${(item.stake*0.95).toFixed(0)})` : `LOSS (-₹${item.stake})`}
                    </span>
                </div>
            </div>
        `).join('');
    }
}




// WINGO_FIREBASE_INTEGRATION_V1
// No Firebase Authentication or login is used.
const WINGO_HISTORY_URL =
    "https://quant-wingo-proxy.akingstar205.workers.dev";

const FIREBASE_DATABASE_URL =
    "https://fuck-u-1fd9c-default-rtdb.firebaseio.com";

const FIREBASE_STATE_URL =
    FIREBASE_DATABASE_URL + "/universal-game-analyzer/state.json";

let latestWingoRecords = [];
let latestWingoRecordsByTimeframe = {
    "30s": [], "1m": [], "3m": [], "5m": []
};
let latestLiveWingoRecordsByTimeframe = {
    "30s": [], "1m": []
};
let wingoHistoryLoaded = false;
let wingoFetchInProgress = false;

function firebaseWingoHistoryUrl(tf) {
    return FIREBASE_DATABASE_URL +
        "/universal-game-analyzer/history/wingo_" + tf + ".json";
}

function mergeWingoRecords(...groups) {
    const unique = new Map();

    for (const group of groups) {
        for (const record of group || []) {
            if (!record || !/^\d+$/.test(String(record.period))) continue;
            unique.set(String(record.period), record);
        }
    }

    return [...unique.values()]
        .sort((a, b) => {
            const x = BigInt(a.period);
            const y = BigInt(b.period);
            return x > y ? -1 : x < y ? 1 : 0;
        })
        .slice(0, 1000);
}

async function loadSavedWingoHistory(tf) {
    const response = await fetch(firebaseWingoHistoryUrl(tf), {
        cache: "no-store"
    });
    if (!response.ok)
        throw new Error("Firebase history HTTP " + response.status);
    const saved = await response.json();
    if (!saved || typeof saved !== "object") return [];
    return Object.values(saved).map(normalizeWingoRecord).filter(Boolean);
}

async function saveWingoHistory(tf, records) {
    if (!records.length) return;
    const payload = {};
    for (const record of records) {
        payload[record.period] = {
            issueNumber: record.period,
            number: String(record.number)
        };
    }
    const response = await fetch(firebaseWingoHistoryUrl(tf), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
    if (!response.ok)
        throw new Error("Firebase history save HTTP " + response.status);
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
    try {
        const response = await fetch(FIREBASE_STATE_URL, {
            cache: "no-store"
        });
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
            document.getElementById("baseBetSelect").value =
                globalState.baseBet || 10;
            document.getElementById("strategySelect").value =
                globalState.strategy || "martingale";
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
        payload && payload.list,
        payload && payload.records,
        payload && payload.result
    ];

    for (const candidate of candidates) {
        if (Array.isArray(candidate)) return candidate;
    }
    return [];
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

    const number = parseInt(String(rawNumber).split(",")[0], 10);

    if (!period || !Number.isInteger(number) || number < 0 || number > 9)
        return null;

    return {
        period,
        number,
        size: number >= 5 ? "BIG" : "SMALL",
        color: number === 0 ? "RED/VIOLET" : number === 5
            ? "GREEN/VIOLET"
            : number % 2 === 0 ? "RED" : "GREEN"
    };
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


function processAutoPrediction(tf, liveRecords) {
    if (!["30s", "1m"].includes(tf) || !Array.isArray(liveRecords) || !liveRecords.length)
        return false;

    const tfData = globalState.timeframes[tf];
    if (!tfData) return false;

    if (!Array.isArray(tfData.autoPredictions))
        tfData.autoPredictions = [];

    const valid = liveRecords.filter(r => r && /^\d+$/.test(String(r.period)));
    if (!valid.length) return false;

    const byPeriod = new Map(valid.map(r => [String(r.period), r]));
    const newestPeriod = valid.reduce((a, b) =>
        BigInt(a.period) > BigInt(b.period) ? a : b
    ).period;
    const newestBig = BigInt(newestPeriod);

    let changed = false;

    // Settle only against an exact period returned by the live upstream feed.
    for (const item of tfData.autoPredictions) {
        if (!item || item.status !== "WAIT") continue;

        const actual = byPeriod.get(String(item.period));
        if (actual) {
            item.actualNumber = actual.number;
            item.actualSize = actual.size;
            item.actualColor = actual.color;
            item.settledAt = new Date().toISOString();
            item.status = item.predicted === actual.size ? "PASS" : "FAIL";
            changed = true;
        } else if (/^\d+$/.test(String(item.period)) &&
                   newestBig > BigInt(item.period)) {
            // Missing from the latest live window is not a prediction failure.
            item.status = "MISSED";
            item.settledAt = new Date().toISOString();
            changed = true;
        }
    }

    // Predict the next period only once; never rewrite an existing prediction.
    const nextPeriod = (newestBig + 1n).toString();
    const exists = tfData.autoPredictions.some(
        item => item && String(item.period) === nextPeriod
    );

    if (!exists) {
        const previousTf = globalState.activeTimeframe;
        globalState.activeTimeframe = tf;
        let prediction;
        try {
            prediction = runMasterAnalysis();
        } finally {
            globalState.activeTimeframe = previousTf;
        }

        if (prediction && ["BIG", "SMALL"].includes(prediction.signal)) {
            tfData.autoPredictions.unshift({
                period: nextPeriod,
                timeframe: tf,
                predicted: prediction.signal,
                predictedNumber: prediction.number,
                predictedColor: prediction.color,
                pattern: String(prediction.pattern || "").slice(0, 500),
                historicalFrequency: Number(prediction.confidence) || 0,
                status: "WAIT",
                createdAt: new Date().toISOString()
            });
            changed = true;
        }
    }

    if (tfData.autoPredictions.length > 500)
        tfData.autoPredictions.length = 500;

    if (changed) saveState();
    return changed;
}

function renderAutoPredictionHistory(tf) {
    const box = document.getElementById("autoPredictionLog");
    const summary = document.getElementById("autoPredictionSummary");
    if (!box || !summary) return;

    const items = globalState.timeframes[tf]?.autoPredictions || [];
    const settled = items.filter(x => ["PASS", "FAIL"].includes(x.status));
    const passed = settled.filter(x => x.status === "PASS").length;
    const failed = settled.length - passed;
    const winRate = settled.length
        ? (passed / settled.length * 100).toFixed(1)
        : "0.0";

    summary.textContent =
        `AUTO WIN RATE ${winRate}% · PASS ${passed} · FAIL ${failed} · WAIT ${items.filter(x => x.status === "WAIT").length} · MISSED ${items.filter(x => x.status === "MISSED").length}`;

    box.replaceChildren();

    if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "text-center text-xs text-slate-500 py-3";
        empty.textContent = "Waiting for the first verified live prediction.";
        box.appendChild(empty);
        return;
    }

    for (const item of items.slice(0, 12)) {
        const row = document.createElement("div");
        row.className = "bg-slate-950/70 border border-slate-800 rounded-lg p-2.5 text-xs";

        const top = document.createElement("div");
        top.className = "flex justify-between gap-2 font-bold";

        const period = document.createElement("span");
        period.className = "font-mono text-slate-300";
        period.textContent = `${item.period} · ${item.timeframe}`;

        const status = document.createElement("span");
        status.textContent = item.status;
        status.className = item.status === "PASS" ? "text-emerald-400" :
            item.status === "FAIL" ? "text-rose-400" :
            item.status === "WAIT" ? "text-amber-400" : "text-slate-400";

        top.append(period, status);

        const detail = document.createElement("div");
        detail.className = "mt-1 text-slate-300";
        detail.textContent =
            `Predicted ${item.predicted} · No ${item.predictedNumber} · ${item.predictedColor}`;

        const actual = document.createElement("div");
        actual.className = "mt-1 text-slate-400";
        actual.textContent = item.actualSize
            ? `Actual ${item.actualSize} · No ${item.actualNumber} · ${item.actualColor}`
            : "Actual result pending";

        const pattern = document.createElement("div");
        pattern.className = "mt-1 text-[10px] text-slate-500";
        pattern.textContent = item.pattern || "No pattern description";

        row.append(top, detail, actual, pattern);
        box.appendChild(row);
    }
}

async function fetchWingoHistory(tf = globalState.activeTimeframe) {
    if (!["30s", "1m"].includes(tf)) return;
    if (wingoFetchLocks[tf]) return;

    wingoFetchLocks[tf] = true;
    const isActive = () => globalState.activeTimeframe === tf;

    if (isActive())
        setIntegrationStatus("apiStatus", "Connecting to " + tf + " live feed...", false);

    try {
        // Fetch live Worker data FIRST. Firebase must never block live results.
        const response = await fetchWithTimeout(
            WINGO_HISTORY_URL + "?game=" + encodeURIComponent(tf) +
            "&ts=" + Date.now(),
            { cache: "no-store" },
            15000
        );

        if (!response.ok)
            throw new Error("Worker HTTP " + response.status);

        const payload = await response.json();
        const rows = extractWingoRows(payload);
        const liveRecords = rows
            .map(normalizeWingoRecord)
            .filter(record =>
                record && /^\d+$/.test(String(record.period))
            )
            .sort((a, b) => {
                const x = BigInt(a.period);
                const y = BigInt(b.period);
                return x > y ? -1 : x < y ? 1 : 0;
            });

        if (!liveRecords.length)
            throw new Error("No valid " + tf + " live records");

        // Display live results immediately, before Firebase is contacted.
        latestLiveWingoRecordsByTimeframe[tf] = liveRecords;
        latestWingoRecordsByTimeframe[tf] = liveRecords;
        if (isActive()) {
            latestWingoRecords = liveRecords;
            renderWingoHistory(liveRecords);
        }

        // Firebase is optional history storage; limit its waiting time.
        const saved = await settleWithin(
            loadSavedWingoHistory(tf).catch(error => {
                console.warn("Saved " + tf + " history:", error);
                return [];
            }),
            5000,
            []
        );

        const merged = mergeWingoRecords(saved, liveRecords);
        latestWingoRecordsByTimeframe[tf] = merged;

        // Automatic PASS/FAIL uses only fresh live results and exact period matches.
        processAutoPrediction(tf, liveRecords);

        if (isActive()) {
            latestWingoRecords = merged;
            renderWingoHistory(merged);

            const newest = liveRecords[0].period;
            if (/^\d+$/.test(newest)) {
                const periodInput = document.getElementById("periodInput");
                if (periodInput)
                    periodInput.value = (BigInt(newest) + 1n).toString();
            }

            setIntegrationStatus(
                "apiStatus",
                "LIVE " + tf + " · " + merged.length +
                    " saved · " + liveRecords.length + " latest",
                true
            );
            renderDashboard();
        }

        // Saving to Firebase is also time-limited and cannot block refreshes.
        await settleWithin(
            saveWingoHistory(tf, liveRecords).catch(error => {
                console.warn("Firebase " + tf + " history save:", error);
                return null;
            }),
            5000,
            null
        );

    } catch (error) {
        console.warn(tf + " live history:", error);

        // If Worker fails, cached history is display-only, not prediction data.
        if (["30s", "1m"].includes(tf)) {
            latestLiveWingoRecordsByTimeframe[tf] = [];
        }

        // If Worker fails, try showing locally saved Firebase history.
        const saved = await settleWithin(
            loadSavedWingoHistory(tf).catch(() => []),
            5000,
            []
        );

        const cached = mergeWingoRecords(
            saved,
            latestWingoRecordsByTimeframe[tf] || []
        );

        latestWingoRecordsByTimeframe[tf] = cached;

        if (isActive()) {
            latestWingoRecords = cached;
            if (cached.length) renderWingoHistory(cached);

            setIntegrationStatus(
                "apiStatus",
                cached.length
                    ? "Cached " + tf + " history · " + cached.length + " records"
                    : tf + " live feed unavailable · retrying",
                false
            );
            // Recalculate the visible prediction after cached history refresh.
            renderDashboard();
        }
    } finally {
        wingoFetchLocks[tf] = false;
    }
}

function renderWingoHistory(records) {
    const box = document.getElementById("wingoHistory");
    if (!box) return;

    box.replaceChildren();

    records.slice(0, 50).forEach(record => {
        const row = document.createElement("div");
        row.className =
            "flex justify-between items-center bg-slate-950/80 rounded-lg px-3 py-2 border border-slate-800";

        const issue = document.createElement("span");
        issue.className = "font-mono text-slate-400";
        issue.textContent = record.period;

        const result = document.createElement("span");
        result.className = "font-bold text-slate-200";
        result.textContent = record.number + " · " + record.size;

        const color = document.createElement("span");
        color.className = "font-bold " +
            (record.color === "GREEN" ? "text-emerald-400" :
             record.color === "RED" ? "text-rose-400" : "text-purple-400");
        color.textContent = record.color;

        row.append(issue, result, color);
        box.appendChild(row);
    });
}

switchTimeframe(globalState.activeTimeframe);
loadFirebaseState();
window.__wingoHistoryReady = true;
fetchWingoHistory("30s");
fetchWingoHistory("1m");
setInterval(() => {
    fetchWingoHistory("30s");
    fetchWingoHistory("1m");
}, 30000);
