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
    saveState();
    renderDashboard();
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
    const tfData = globalState.timeframes[globalState.activeTimeframe];
    const history = tfData.history;
    const weights = tfData.aiWeights;

    let patternDesc = "Adaptive Neural Matrix";
    let calculatedBigScore = weights.bigWeight;
    let calculatedSmallScore = weights.smallWeight;

    // 1. Safe Formula / Parity Rule Check (Filo / Scribd Guide)
    if (history.length > 0 && history[0].number !== undefined) {
        const lastNum = history[0].number;
        if ([0, 2, 4, 6].includes(lastNum)) {
            calculatedSmallScore += 45;
            patternDesc = `Safe Formula (Last Num ${lastNum} -> Small)`;
        } else if ([1, 3, 5, 9].includes(lastNum)) {
            calculatedBigScore += 45;
            patternDesc = `Safe Formula (Last Num ${lastNum} -> Big)`;
        }
    }

    // 2. Pattern Recognition (Repeat, Alternate, Double, Long Run)
    if (history.length >= 2 && history[0].actual === history[1].actual) {
        const streakColor = history[0].actual;
        if (streakColor === "BIG") calculatedBigScore += 30;
        else calculatedSmallScore += 30;
        patternDesc = `Repeat / Dragon Streak (${streakColor})`;
    } else if (history.length >= 3 && history[0].actual !== history[1].actual && history[1].actual !== history[2].actual) {
        const expected = history[0].actual === "BIG" ? "SMALL" : "BIG";
        if (expected === "BIG") calculatedBigScore += 25;
        else calculatedSmallScore += 25;
        patternDesc = "Alternate Split Pattern (AB-AB)";
    }

    let rawSignal = calculatedBigScore >= calculatedSmallScore ? "BIG" : "SMALL";
    let totalScore = calculatedBigScore + calculatedSmallScore;
    let conf = Math.min(Math.max(Math.round((Math.max(calculatedBigScore, calculatedSmallScore) / totalScore) * 100), 68), 98);

    if (globalState.reverseMode) {
        rawSignal = rawSignal === "BIG" ? "SMALL" : "BIG";
        patternDesc += " [INVERTED]";
    }

    // 0-9 Mapping & Violet Rules (0 & 5 Special Handling)
    let predictedNum = 7;
    let predictedColor = "GREEN";
    const entropySeed = Date.now() + history.length;

    if (rawSignal === "BIG") {
        const bigPool = [5, 6, 7, 8, 9];
        predictedNum = bigPool[entropySeed % bigPool.length];
        
        if (predictedNum === 5) {
            predictedColor = "GREEN/VIOLET";
        } else if (predictedNum % 2 === 0) {
            predictedColor = "RED";
        } else {
            predictedColor = "GREEN";
        }
    } else {
        const smallPool = [0, 1, 2, 3, 4];
        predictedNum = smallPool[entropySeed % smallPool.length];
        
        if (predictedNum === 0) {
            predictedColor = "RED/VIOLET";
        } else if (predictedNum % 2 === 0) {
            predictedColor = "RED";
        } else {
            predictedColor = "GREEN";
        }
    }

    return { signal: rawSignal, number: predictedNum, color: predictedColor, confidence: conf, pattern: patternDesc };
}

function executeOutcome(actualOutcome) {
    const periodInput = document.getElementById("periodInput");
    const currentPeriod = periodInput.value.trim();

    if (!currentPeriod) {
        alert("Enter period number!");
        return;
    }

    const tfData = globalState.timeframes[globalState.activeTimeframe];
    const aiPrediction = runMasterAnalysis();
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

switchTimeframe(globalState.activeTimeframe);


// WINGO_FIREBASE_INTEGRATION_V1
// No Firebase Authentication or login is used.
const WINGO_HISTORY_URL =
    "https://draw.ar-lottery01.com/WinGo/WinGo_1M/GetHistoryIssuePage.json";

const FIREBASE_DATABASE_URL =
    "https://fuck-u-1fd9c-default-rtdb.firebaseio.com";

const FIREBASE_STATE_URL =
    FIREBASE_DATABASE_URL + "/universal-game-analyzer/state.json";

let firebaseSyncTimer = null;
let latestWingoRecords = [];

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
        color: number === 0 || number === 5
            ? "VIOLET"
            : number % 2 === 0 ? "RED" : "GREEN"
    };
}

async function fetchWingoHistory() {
    setIntegrationStatus("apiStatus", "Fetching...", false);

    try {
        const response = await fetch(
            WINGO_HISTORY_URL + "?ts=" + Date.now(),
            { cache: "no-store" }
        );
        if (!response.ok) throw new Error("HTTP " + response.status);

        const payload = await response.json();
        const rows = extractWingoRows(payload);
        const records = rows.map(normalizeWingoRecord).filter(Boolean);

        if (!records.length)
            throw new Error("No recognized records in API response");

        latestWingoRecords = records;
        renderWingoHistory(records);

        // Set next period from the newest valid issue when numeric.
        const newest = records[0].period;
        if (/^\d+$/.test(newest)) {
            const next = (BigInt(newest) + 1n).toString();
            document.getElementById("periodInput").value = next;
        }

        setIntegrationStatus(
            "apiStatus", "LIVE · " + records.length + " records", true
        );
    } catch (error) {
        setIntegrationStatus("apiStatus", "API unavailable", false);
        console.warn("WinGo history:", error);
        const box = document.getElementById("wingoHistory");
        if (box && !latestWingoRecords.length) {
            box.textContent =
                "History unavailable. Check API/CORS connection and refresh.";
        }
    }
}

function renderWingoHistory(records) {
    const box = document.getElementById("wingoHistory");
    if (!box) return;

    box.replaceChildren();

    records.slice(0, 12).forEach(record => {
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

loadFirebaseState();
fetchWingoHistory();
setInterval(fetchWingoHistory, 30000);
