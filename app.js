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


function switchTimeframe(tf) {
    globalState.activeTimeframe = tf;
    ['30s', '1m', '3m', '5m'].forEach(m => {
        const btn = document.getElementById("tab" + m);
        if (!btn) return;
        if (m === tf) {
            btn.className = "py-2 rounded-lg bg-emerald-500 text-slate-950 transition-all cursor-pointer font-bold shadow-md";
        } else {
            btn.className = "py-2 rounded-lg bg-slate-800 text-slate-400 hover:text-slate-200 transition-all cursor-pointer font-bold";
        }
    });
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


function saveState() {
    localStorage.setItem('universal_terminal_v90', JSON.stringify(globalState));
    if (typeof queueFirebaseSync === "function") queueFirebaseSync();
}

function resetSession() {
    if (confirm("Reset locally saved result history and statistics?")) {
        localStorage.removeItem('universal_terminal_v90');
        location.reload();
    }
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
    const valid = records.filter(r =>
        r && ["BIG", "SMALL"].includes(r.size)
    );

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

    return { ...strategies[7], strategies };
}
function updateSettings() {
    const stakeInput = document.getElementById("baseBetSetting");
    const strategyInput = document.getElementById("strategySetting");

    const stake = Number(stakeInput && stakeInput.value);
    const strategy = strategyInput && strategyInput.value;

    if ([10, 50, 100, 500].includes(stake)) globalState.baseBet = stake;
    if (["flat", "martingale"].includes(strategy))
        globalState.strategy = strategy;

    saveState();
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
        const status = isLive
            ? "LIVE DATA"
            : valid.length > 0
                ? "SAVED HISTORY"
                : "DATA UNAVAILABLE";

        const recent = valid.slice(0, 10);
        const big = recent.filter(r => r.size === "BIG").length;
        const small = recent.length - big;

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
                <strong class="text-sm text-slate-100">WinGo ${tf.name}</strong>
                <span class="text-[9px] font-bold ${statusColor}">${status}</span>
            </div>
            <div class="grid grid-cols-3 gap-2 text-center mb-3">
                <div class="bg-slate-900 rounded-lg p-2">
                    <span class="block text-[9px] text-slate-500">RECORDS</span>
                    <strong class="text-sm text-slate-200">${valid.length}</strong>
                </div>
                <div class="bg-slate-900 rounded-lg p-2">
                    <span class="block text-[9px] text-slate-500">BIG</span>
                    <strong class="text-sm text-emerald-400">${big}</strong>
                </div>
                <div class="bg-slate-900 rounded-lg p-2">
                    <span class="block text-[9px] text-slate-500">SMALL</span>
                    <strong class="text-sm text-rose-400">${small}</strong>
                </div>
            </div>
            <div class="space-y-2 text-[10px] text-slate-300">
                <p><span class="text-slate-500">Latest streak:</span>
                    ${streakSize ? streakSize + " · " + streak : "Unavailable"}
                </p>
                <p class="break-words"><span class="text-slate-500">Numbers (last 10):</span>
                    ${valid.length ? frequencyText : "Unavailable"}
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


async function loadArchivedComparisonTimeframes() {
    for (const tf of ["3m", "5m"]) {
        try {
            const saved = await loadSavedWingoHistory(tf);
            latestWingoRecordsByTimeframe[tf] = mergeWingoRecords(saved);
        } catch (error) {
            console.warn("Comparison history " + tf + ":", error);
            latestWingoRecordsByTimeframe[tf] = [];
        }
    }


}



const WINGO_LOCKED_PREDICTIONS_KEY = "wingo_locked_predictions_v1";

function getLockedWingoPrediction(tf, records, liveRecords) {
    let store = {};
    try {
        store = JSON.parse(
            localStorage.getItem(WINGO_LOCKED_PREDICTIONS_KEY) || "{}"
        ) || {};
    } catch (error) {
        console.warn("Prediction storage read:", error);
    }

    const list = Array.isArray(store[tf]) ? store[tf] : [];
    const freshLive = Array.isArray(liveRecords) ? liveRecords : [];
    const actualByPeriod = new Map(
        freshLive.map(record => [String(record.period), record])
    );
    let changed = false;

    // Evaluate a locked prediction only when its exact period has a live result.
    for (const item of list) {
        if (item.status !== "PENDING") continue;
        const actual = actualByPeriod.get(String(item.period));
        if (!actual) continue;

        item.actualNumber = actual.number;
        item.actualSize = actual.size;
        item.actualColour = actual.color;
        item.status = actual.number === item.number ? "MATCH" : "MISS";
        item.evaluatedAt = new Date().toISOString();
        changed = true;
    }

    const valid = records.filter(record =>
        record && /^\d+$/.test(String(record.period)) &&
        Number.isInteger(record.number) &&
        record.number >= 0 && record.number <= 9
    ).sort((a, b) => {
        const x = BigInt(a.period), y = BigInt(b.period);
        return x > y ? -1 : x < y ? 1 : 0;
    });

    const freshValid = freshLive.filter(record =>
        record && /^\d+$/.test(String(record.period)) &&
        Number.isInteger(record.number) &&
        record.number >= 0 && record.number <= 9
    ).sort((a, b) => {
        const x = BigInt(a.period), y = BigInt(b.period);
        return x > y ? -1 : x < y ? 1 : 0;
    });

    let prediction = null;

    // Use merged actual history for the 50-result sample,
    // but require fresh live data to establish the next target period.
    if (freshValid.length > 0 && valid.length >= 50) {
        const latestPeriod = String(freshValid[0].period);
        const nextPeriod = (BigInt(latestPeriod) + 1n)
            .toString().padStart(latestPeriod.length, "0");

        prediction = list.find(item =>
            String(item.period) === nextPeriod
        ) || null;

        // Replace only an outdated pending prediction for this upcoming period.
        // Evaluated MATCH/MISS records are never modified.
        if (prediction &&
            prediction.status === "PENDING" &&
            (prediction.sampleSize !== Math.min(100, valid.length) ||
             prediction.model !== "history-v2")) {
            list.splice(list.indexOf(prediction), 1);
            prediction = null;
            changed = true;
        }

        // Lock once per upcoming period using the latest 50 live results.
        if (!prediction) {
            const sample = valid.slice(0, Math.min(100, valid.length));

            // Estimate the next number from observed transitions:
            // when the latest number appeared previously, inspect
            // the number that followed it in chronological order.
            const latestNumber = sample[0].number;
            const transitionCounts = Array(10).fill(0);

            for (let i = 1; i < sample.length; i++) {
                if (sample[i].number === latestNumber) {
                    transitionCounts[sample[i - 1].number]++;
                }
            }

            // If there is no matching transition, use overall frequency
            // excluding the newest result, so it is not copied as a default.
            let scores = transitionCounts;

            if (scores.every(count => count === 0)) {
                scores = Array(10).fill(0);
                for (const record of sample.slice(1)) {
                    scores[record.number]++;
                }
            }

            const highest = Math.max(...scores);
            const number = scores.findIndex(count => count === highest);

            const colour = number === 0 ? "RED/VIOLET" :
                number === 5 ? "GREEN/VIOLET" :
                number % 2 === 0 ? "RED" : "GREEN";

            prediction = {
                period: nextPeriod,
                number,
                size: number >= 5 ? "BIG" : "SMALL",
                colour,
                status: "PENDING",
                sampleSize: sample.length,
                model: "history-v2",
                createdAt: new Date().toISOString()
            };

            list.push(prediction);
            changed = true;
        }
    }

    if (changed || !Array.isArray(store[tf])) {
        store[tf] = list.slice(-500);
        try {
            localStorage.setItem(
                WINGO_LOCKED_PREDICTIONS_KEY,
                JSON.stringify(store)
            );
        } catch (error) {
            console.warn("Prediction storage save:", error);
        }
    }

    const lastEvaluated = list
        .filter(item => item.status === "MATCH" || item.status === "MISS")
        .slice(-1)[0] || null;

    return { prediction, lastEvaluated, history: list.slice().reverse() };
}


function renderPredictionHistory(history, baseBet, strategy) {
    const host = document.getElementById("predictionHistory");
    if (!host) return;

    const rows = (Array.isArray(history) ? history : []).slice(-30).reverse();
    if (!rows.length) {
        host.innerHTML = '<p class="text-xs text-slate-400">Abhi koi locked prediction record nahi hai.</p>';
        return;
    }

    const body = rows.map(item => {
        const status = item.status === "MATCH" ? "PASS" :
            item.status === "MISS" ? "FAIL" : "PENDING";
        const color = status === "PASS" ? "text-emerald-400" :
            status === "FAIL" ? "text-rose-400" : "text-amber-300";
        const actual = Number.isInteger(item.actualNumber)
            ? String(item.actualNumber) : "—";
        const stake = strategy === "martingale"
            ? baseBet : baseBet;
        return `<tr class="border-t border-slate-800">
            <td class="px-2 py-2 font-mono text-[9px]">${String(item.period)}</td>
            <td class="px-2 py-2">${item.number} · ${item.size}</td>
            <td class="px-2 py-2">${actual}</td>
            <td class="px-2 py-2 font-bold ${color}">${status}</td>
            <td class="px-2 py-2">₹${stake}*</td>
        </tr>`;
    }).join("");

    const passed = rows.filter(x => x.status === "MATCH").length;
    const failed = rows.filter(x => x.status === "MISS").length;
    const pending = rows.filter(x => x.status === "PENDING").length;

    host.innerHTML = `
        <p class="text-[10px] text-slate-300 mb-2">
            <span class="text-emerald-400 font-bold">PASS ${passed}</span>
            · <span class="text-rose-400 font-bold">FAIL ${failed}</span>
            · <span class="text-amber-300 font-bold">PENDING ${pending}</span>
        </p>
        <table class="w-full text-left text-[10px]">
            <thead class="text-slate-500"><tr>
                <th class="px-2 py-2">Period</th><th class="px-2 py-2">Prediction</th>
                <th class="px-2 py-2">Actual</th><th class="px-2 py-2">Result</th>
                <th class="px-2 py-2">Stake*</th>
            </tr></thead><tbody>${body}</tbody>
        </table>
        <p class="text-[9px] text-slate-500 mt-2">*Configured base stake reference only; historical ledger does not represent actual bets.</p>`;
}

function renderStrategyHistory(records, baseBet) {
    const host = document.getElementById("strategyHistory");
    if (!host) return;

    const valid = (Array.isArray(records) ? records : []).filter(r =>
        r && ["BIG", "SMALL"].includes(r.size) &&
        /^\d+$/.test(String(r.period))
    );

    if (valid.length < 11) {
        host.innerHTML = '<p class="text-xs text-slate-400">Strategy comparison ke liye kam se kam 11 verified results chahiye.</p>';
        return;
    }

    const sections = [];
    for (const threshold of [7, 8, 9]) {
        const rows = [];

        // Oldest target to newest target; each signal sees only its 10 older results.
        for (let i = valid.length - 11; i >= 0; i--) {
            const sample = valid.slice(i + 1, i + 11);
            const big = sample.filter(r => r.size === "BIG").length;
            const small = 10 - big;
            const signal = big >= threshold ? "BIG" :
                small >= threshold ? "SMALL" : "WAIT";

            if (signal === "WAIT") continue;
            rows.push({
                period: String(valid[i].period),
                signal,
                actual: valid[i].size,
                pass: signal === valid[i].size
            });
        }

        const wins = rows.filter(r => r.pass).length;
        const losses = rows.length - wins;
        const rate = rows.length ? (wins / rows.length * 100).toFixed(1) : "—";

        function stakeSummary(mode) {
            let lossStreak = 0;
            let exposure = 0;
            for (const row of rows) {
                const stake = mode === "martingale"
                    ? baseBet * Math.pow(2, Math.min(lossStreak, 10))
                    : baseBet;
                exposure += stake;
                lossStreak = row.pass ? 0 : Math.min(10, lossStreak + 1);
            }
            return exposure;
        }

        const recent = rows.slice(-8).reverse().map(r => `
            <tr class="border-t border-slate-800">
                <td class="px-2 py-1.5 font-mono">${r.period}</td>
                <td class="px-2 py-1.5">${r.signal}</td>
                <td class="px-2 py-1.5">${r.actual}</td>
                <td class="px-2 py-1.5 font-bold ${r.pass ? "text-emerald-400" : "text-rose-400"}">${r.pass ? "PASS" : "FAIL"}</td>
            </tr>`).join("");

        sections.push(`
            <div class="rounded-lg border border-slate-800 p-3">
                <div class="flex flex-wrap justify-between gap-2">
                    <strong class="text-xs text-slate-200">Trend ${threshold}/10</strong>
                    <strong class="text-xs text-cyan-300">${rate}% historical hit rate</strong>
                </div>
                <p class="text-[10px] text-slate-400 mt-1">
                    PASS ${wins} · FAIL ${losses} · Signals ${rows.length} · WAIT ${valid.length - 10 - rows.length}
                </p>
                <p class="text-[10px] text-slate-300 mt-2">
                    Flat exposure: ₹${stakeSummary("flat").toLocaleString("en-IN")}
                    · Martingale exposure: ₹${stakeSummary("martingale").toLocaleString("en-IN")}
                </p>
                <p class="text-[9px] text-slate-500 mt-1">Simulated stake exposure only; payout and profit are not available from the API.</p>
                <div class="overflow-x-auto mt-2">
                    <table class="w-full text-left text-[9px]">
                        <thead class="text-slate-500"><tr>
                            <th class="px-2 py-1">Period</th><th class="px-2 py-1">Signal</th>
                            <th class="px-2 py-1">Actual</th><th class="px-2 py-1">Outcome</th>
                        </tr></thead><tbody>${recent}</tbody>
                    </table>
                </div>
            </div>`);
    }


    // Independent next-round trend signals from latest actual results.
    const liveStrategyRecords =
        (latestLiveWingoRecordsByTimeframe[globalState.activeTimeframe] || [])
        .filter(r =>
            r && /^\d+$/.test(String(r.period)) &&
            ["BIG", "SMALL"].includes(r.size) &&
            Number.isInteger(r.number) && r.number >= 0 && r.number <= 9
        )
        .sort((a, b) => {
            const x = BigInt(a.period), y = BigInt(b.period);
            return x > y ? -1 : x < y ? 1 : 0;
        });

    const nextSample = liveStrategyRecords.slice(0, 10);
    const nextBig = nextSample.filter(r => r.size === "BIG").length;
    const nextSmall = nextSample.length - nextBig;

    let nextPeriod = "Awaiting live period";
    if (nextSample.length && /^\d+$/.test(String(nextSample[0].period))) {
        const currentPeriod = String(nextSample[0].period);
        nextPeriod = (BigInt(currentPeriod) + 1n)
            .toString().padStart(currentPeriod.length, "0");
    }

    const nextStrategySignals = [7, 8, 9].map(threshold => {
        let signal = "WAIT";
        if (nextSample.length >= 10) {
            if (nextBig >= threshold) signal = "BIG";
            else if (nextSmall >= threshold) signal = "SMALL";
        }
        return { threshold, signal };
    });


    // Persist each strategy's next-period signal and evaluate it on arrival.
    const strategySignalStorageKey = "wingo_strategy_signal_history_v1";
    let strategySignalHistory = [];

    try {
        const savedSignals = JSON.parse(
            localStorage.getItem(strategySignalStorageKey) || "[]"
        );
        if (Array.isArray(savedSignals)) strategySignalHistory = savedSignals;
    } catch (_) {
        strategySignalHistory = [];
    }

    for (const entry of strategySignalHistory) {
        if (entry.status !== "PENDING") continue;

        const actualRecord = liveStrategyRecords.find(
            r => String(r.period) === String(entry.period)
        );

        if (actualRecord && ["BIG", "SMALL"].includes(actualRecord.size)) {
            entry.actual = actualRecord.size;
            entry.status = entry.prediction === actualRecord.size ? "PASS" : "FAIL";
        }
    }

    if (/^\d+$/.test(String(nextPeriod))) {
        for (const item of nextStrategySignals) {
            const exists = strategySignalHistory.some(
                entry => String(entry.period) === String(nextPeriod) &&
                         entry.threshold === item.threshold
            );

            if (!exists && item.signal !== "WAIT") {
                strategySignalHistory.push({
                    period: String(nextPeriod),
                    threshold: item.threshold,
                    prediction: item.signal,
                    actual: "",
                    status: item.signal === "WAIT" ? "WAIT" : "PENDING"
                });
            }
        }
    }

    strategySignalHistory = strategySignalHistory.filter(
        entry => entry.status !== "WAIT"
    );
    strategySignalHistory.sort((a, b) => {
        const x = BigInt(a.period), y = BigInt(b.period);
        return x > y ? -1 : x < y ? 1 : 0;
    });
    strategySignalHistory = strategySignalHistory.slice(0, 150);

    try {
        localStorage.setItem(
            strategySignalStorageKey,
            JSON.stringify(strategySignalHistory)
        );
    } catch (_) {}

    const strategySignalHistoryPanel = [7, 8, 9].map(threshold => {
        const allSignals = strategySignalHistory.filter(
            entry => entry.threshold === threshold
        );
        const passed = allSignals.filter(entry => entry.status === "PASS").length;
        const failed = allSignals.filter(entry => entry.status === "FAIL").length;
        const settled = passed + failed;
        const accuracy = settled ? ((passed / settled) * 100).toFixed(1) : "—";

        const rows = allSignals.slice(0, 6);

        return `
            <div class="mt-3">
                <p class="text-xs font-bold text-slate-300">${threshold}/10 · Recent results</p>
                <div class="grid grid-cols-4 gap-1 my-2 text-center">
                    <div><strong class="text-emerald-400">${passed}</strong><p class="text-[9px] text-slate-500">PASS</p></div>
                    <div><strong class="text-rose-400">${failed}</strong><p class="text-[9px] text-slate-500">FAIL</p></div>
                    <div><strong class="text-cyan-300">${accuracy}${settled ? "%" : ""}</strong><p class="text-[9px] text-slate-500">ACCURACY</p></div>
                    <div><strong class="text-amber-400">${allSignals.filter(entry => entry.status === "PENDING").length}</strong><p class="text-[9px] text-slate-500">PENDING</p></div>
                </div>
                ${rows.length ? rows.map(entry => `
                    <div class="flex justify-between gap-2 text-[10px] border-b border-slate-800 py-1">
                        <span class="text-slate-400">${entry.period}</span>
                        <span>${entry.prediction}</span>
                        <span>${entry.actual || "—"}</span>
                        <strong class="${
                            entry.status === "PASS" ? "text-emerald-400" :
                            entry.status === "FAIL" ? "text-rose-400" :
                            entry.status === "PENDING" ? "text-amber-400" :
                            "text-slate-400"
                        }">${entry.status}</strong>
                    </div>
                `).join("") : '<p class="text-[10px] text-slate-500">No signals yet</p>'}
            </div>
        `;
    }).join("");

    const nextSignalPanel = `
        <div class="rounded-xl border border-cyan-800 bg-slate-900 p-3 mb-3">
            <strong class="text-sm text-cyan-300">NEXT ROUND · STRATEGY SIGNALS</strong>
            <p class="text-[10px] text-slate-400 mt-1">
                Period ${nextPeriod} · Latest ${nextSample.length}/10 actual results
                · BIG ${nextBig} / SMALL ${nextSmall}
            </p>
            <div class="grid grid-cols-3 gap-2 mt-3">
                ${nextStrategySignals.map(item => `
                    <div class="rounded-lg bg-slate-950 border border-slate-800 p-2 text-center">
                        <p class="text-[10px] text-slate-400">${item.threshold}/10</p>
                        <p class="font-black text-sm ${
                            item.signal === "BIG" ? "text-emerald-400" :
                            item.signal === "SMALL" ? "text-rose-400" :
                            "text-amber-400"
                        }">${item.signal}</p>
                    </div>
                `).join("")}
            </div>
            <p class="text-[9px] text-slate-500 mt-2">
                Independent trend signals; main 50–100 result prediction remains separate.
            </p>
            <div class="mt-3 border-t border-slate-800 pt-2">
                <strong class="text-xs text-cyan-300">STRATEGY PASS / FAIL HISTORY</strong>
                ${strategySignalHistoryPanel}
            </div>
        </div>`;

    host.innerHTML = nextSignalPanel + sections.join("");
}

function renderDashboard() {
    const tf = globalState.activeTimeframe || "30s";
    const live = latestLiveWingoRecordsByTimeframe[tf] || [];
    const validLive = live.filter(r =>
        r && ["BIG", "SMALL"].includes(r.size) &&
        Number.isInteger(r.number) && r.number >= 0 && r.number <= 9
    );

    const trend = classifyTrend(validLive);
    const big = validLive.slice(0, 10).filter(r => r.size === "BIG").length;
    const small = validLive.slice(0, 10).length - big;
    const numberCounts = {};

    validLive.slice(0, 10).forEach(r => {
        numberCounts[r.number] = (numberCounts[r.number] || 0) + 1;
    });

    const frequency = Object.entries(numberCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([n, count]) => n + " (" + count + ")")
        .join(", ");

    const recentTen = validLive.slice(0, 10);
    const streakSize = validLive.length ? validLive[0].size : null;
    let streakCount = 0;

    if (streakSize) {
        for (const record of validLive) {
            if (record.size !== streakSize) break;
            streakCount++;
        }
    }

    const allNumberCounts = Array.from({ length: 10 }, (_, n) => {
        const count = recentTen.filter(r => r.number === n).length;
        return { number: n, count };
    });

    const highestFrequency = Math.max(
        0, ...allNumberCounts.map(item => item.count)
    );
    const mostFrequentNumbers = highestFrequency > 0
        ? allNumberCounts
            .filter(item => item.count === highestFrequency)
            .map(item => item.number)
            .join(", ")
        : "None";

    const streakEl = document.getElementById("streakStats");
    const numberFrequencyEl = document.getElementById("numberFrequency");
    const numberFrequencyTopEl = document.getElementById("numberFrequencyTop");

    if (streakEl) {
        streakEl.textContent = streakSize
            ? streakSize + " · " + streakCount + " consecutive"
            : "No live results";
        streakEl.className = streakSize === "BIG"
            ? "text-sm font-bold text-emerald-400"
            : "text-sm font-bold text-rose-400";
    }

    if (numberFrequencyEl) {
        numberFrequencyEl.textContent = allNumberCounts
            .map(item => item.number + ": " + item.count)
            .join("  ·  ");
    }

    if (numberFrequencyTopEl) {
        numberFrequencyTopEl.textContent = highestFrequency
            ? "Most frequent: " + mostFrequentNumbers +
              " · " + highestFrequency + " times"
            : "No number frequency data available";
    }

    // One immutable experimental prediction for the next period.
    const predictionHistory = latestWingoRecordsByTimeframe[tf] || [];
    const predictionState = getLockedWingoPrediction(
        tf, predictionHistory, validLive
    );
    const upcomingPrediction = predictionState.prediction;
    const predictedNumber = upcomingPrediction
        ? upcomingPrediction.number : null;
    const predictedColour = upcomingPrediction
        ? upcomingPrediction.colour : null;

    const signal = document.getElementById("signalBox");
    const number = document.getElementById("numberSignal");
    const color = document.getElementById("colorSignal");
    const pattern = document.getElementById("detectedPattern");

    // Display the locked signal for the upcoming period.
    if (signal) {
        signal.textContent = upcomingPrediction
            ? upcomingPrediction.size + " · NEXT ROUND"
            : "WAIT";
        signal.className = "text-2xl font-black " +
            (!upcomingPrediction ? "text-amber-400" :
             upcomingPrediction.size === "BIG"
                ? "text-emerald-400" : "text-rose-400");
    }

    if (number) {
        number.textContent = predictedNumber === null
            ? "Unavailable" : String(predictedNumber);
        number.className = "text-3xl font-black text-cyan-400";
    }

    if (color) {
        color.textContent = predictedColour || "Unavailable";
        color.className = "text-xs font-black " +
            (!predictedColour ? "text-slate-400" :
             predictedColour.includes("GREEN") ? "text-emerald-400" :
             predictedColour.includes("RED") &&
             !predictedColour.includes("VIOLET") ? "text-rose-400" :
             "text-purple-400");
    }

    if (pattern) {
        const evaluated = predictionState.lastEvaluated;
        pattern.textContent = !upcomingPrediction
            ? "Upcoming prediction ke liye 50 valid live results chahiye. Abhi " +
              validLive.length + " available hain."
            : "Upcoming period: " + upcomingPrediction.period +
              " · " + upcomingPrediction.sampleSize +
              " latest actual results model · Locked before result. " +
              (evaluated
                ? "Previous period " + evaluated.period + ": " +
                  evaluated.status + " (predicted " + evaluated.number +
                  ", actual " + evaluated.actualNumber + "). "
                : "") +
              "Experimental historical estimate; guaranteed result nahi.";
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
                ? "Historical backtest: " + allRecords.length +
                  " records loaded; insufficient qualifying signals."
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
                ? "Wins/losses breakdown unavailable until qualifying signals exist."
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
                (x.rate === null ? "Insufficient data" :
                    x.rate.toFixed(1) + "% (" + x.wins + "/" +
                    x.tested + "), WAIT " + x.skipped)
            );

            strategyEl.textContent =
                "WALK-FORWARD STRATEGY TEST · " + lines.join(" · ") +
                (best
                    ? " · Strongest tested threshold: " + best.threshold +
                      "/10 (95% lower confidence bound " +
                      best.lowerBound.toFixed(1) + "%)"
                    : " · No threshold has 30 tested signals yet.") +
                " Historical results only; no future win rate is guaranteed.";
        }
    } catch (error) {
        console.error("Historical backtest failed:", error);
        if (backtestEl) {
            backtestEl.textContent =
                "Backtest error: " + (error.message || "Unknown error");
        }
    }

    const session = globalState.timeframes[tf] || {};
    const totalBets = Number(session.total) || 0;
    const wins = Number(session.wins) || 0;
    const actualRate = totalBets > 0
        ? (wins / totalBets * 100).toFixed(1) + "%"
        : "No tracked bets";

    const level = Math.max(0, Math.min(10, Number(session.recoveryLevel) || 0));
    const baseBet = [10, 50, 100, 500].includes(Number(globalState.baseBet))
        ? Number(globalState.baseBet) : 10;
    const strategy = ["flat", "martingale"].includes(globalState.strategy)
        ? globalState.strategy : "martingale";
    const configuredStake = strategy === "martingale"
        ? baseBet * Math.pow(2, level) : baseBet;

    const gameNames = {
        "30s": "WinGo 30 Seconds",
        "1m": "WinGo 1 Minute",
        "3m": "WinGo 3 Minutes",
        "5m": "WinGo 5 Minutes"
    };

    const setText = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
    };

    setText("currentGame", gameNames[tf] || "WinGo " + tf);
    setText("currentStrategy", strategy === "flat" ? "Flat" : "Martingale");
    setText("configuredStake", String(configuredStake));
    setText("actualWinRate", actualRate);
    setText("moneyFlowStatus", "Amount analysis uses configured stake simulations only; real bet amounts and payout are not supplied by the live API.");

    const stakeInput = document.getElementById("baseBetSetting");
    const strategyInput = document.getElementById("strategySetting");
    if (stakeInput) stakeInput.value = String(baseBet);
    if (strategyInput) strategyInput.value = strategy;

    setText("statTotal", String(validLive.slice(0, 10).length));
    setText("statBig", String(big));
    setText("statSmall", String(small));

    renderPredictionHistory(predictionState.history, baseBet, strategy);
    renderStrategyHistory(latestWingoRecordsByTimeframe[tf] || validLive, baseBet);
}


// WINGO_FIREBASE_INTEGRATION_V1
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

        if (isActive()) {
            latestWingoRecords = merged;
            renderWingoHistory(merged);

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
            "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 sm:gap-3 bg-slate-950/80 rounded-xl px-2.5 sm:px-3 py-3 border border-slate-800";

        const issue = document.createElement("span");
        issue.className = "min-w-0 truncate font-mono text-[10px] sm:text-xs text-slate-400";
        issue.textContent = record.period;
        issue.title = record.period;

        const result = document.createElement("span");
        result.className = "whitespace-nowrap font-bold text-xs sm:text-sm text-slate-100";
        result.textContent = record.number + " · " + record.size;

        const color = document.createElement("span");
        color.className = "whitespace-nowrap text-[10px] sm:text-xs font-bold " +
            (record.color.includes("GREEN") ? "text-emerald-400" :
             record.color.includes("RED") && !record.color.includes("VIOLET") ? "text-rose-400" :
             "text-purple-400");
        color.textContent = record.color;

        row.setAttribute("aria-label",
            "Issue " + record.period + ", number " + record.number +
            ", " + record.size + ", color " + record.color);
        row.append(issue, result, color);
        box.appendChild(row);
    });
}

switchTimeframe(globalState.activeTimeframe);
loadFirebaseState();
window.__wingoHistoryReady = true;
loadArchivedComparisonTimeframes();
renderTimeframeComparison();
fetchWingoHistory("30s");
fetchWingoHistory("1m");

// Live 30-second refresh countdown.
let nextWingoRefreshAt = Date.now() + 30000;

let wingoCountdown = document.getElementById("wingoLiveCountdown");
if (!wingoCountdown) {
    wingoCountdown = document.createElement("div");
    wingoCountdown.id = "wingoLiveCountdown";
    wingoCountdown.style.cssText =
        "position:fixed;right:12px;bottom:14px;z-index:9999;" +
        "background:#0f172a;color:#e2e8f0;border:1px solid #0891b2;" +
        "border-radius:12px;padding:9px 12px;font-size:12px;" +
        "box-shadow:0 4px 16px #0008;";
    document.body.appendChild(wingoCountdown);
}

setInterval(() => {
    const remaining = Math.max(
        0,
        Math.ceil((nextWingoRefreshAt - Date.now()) / 1000)
    );

    wingoCountdown.textContent =
        "30s · Next live check: " + remaining + "s";

    if (remaining <= 0) {
        fetchWingoHistory("30s");
        fetchWingoHistory("1m");
        nextWingoRefreshAt = Date.now() + 30000;
    }
}, 1000);
