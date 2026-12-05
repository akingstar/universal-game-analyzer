from pathlib import Path

# --- 1. Update app.js ---
p = Path("app.js")
s = p.read_text(encoding="utf-8")

hook_hc = '        setTimeout(() => { try { renderHardcorePatternCard(); } catch (e) { console.warn("Hardcore card:", e); } }, 35);'
hook_lcg = '        setTimeout(() => { try { renderLcgCard(); } catch (e) { console.warn("LCG card:", e); } }, 30);'
hook = hook_hc if hook_hc in s else hook_lcg
assert s.count(hook) == 1, "renderDashboard hook not found"
s = s.replace(hook, hook + '\n        setTimeout(() => { try { renderStrategyEnsemblePanel(); } catch (e) { console.warn("Ensemble panel:", e); } }, 45);', 1)

ensemble_code = r"""

// ============================================================================
// STRATEGY ENSEMBLE + BEHAVIOUR MATRIX (Strict Walk-Forward, Zero Look-Ahead)
// ============================================================================
const STRATEGY_REGISTRY = [
    {
        id: "freq",
        name: "Base Frequency",
        predict(seq, idx) {
            if (idx <= 0) return 0.5;
            let ones = 0;
            for (let i = 0; i < idx; i++) if (seq[i] === 1) ones++;
            return (ones + 1) / (idx + 2);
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
            for (let i = 1; i < idx; i++) {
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
            for (let i = 2; i < idx; i++) {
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
            for (let i = 1; i < idx; i++) {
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
    const eta = 0.25;
    let holdHits = 0, holdCount = 0;

    for (let i = startIdx; i < seq.length; i++) {
        const y = seq[i];
        const ctxBuckets = getContextBuckets(seq, i, tf);
        const preds = new Array(K);
        let ensProb = 0;

        for (let k = 0; k < K; k++) {
            const p = Math.min(0.99, Math.max(0.01, Number(STRATEGY_REGISTRY[k].predict(seq, i)) || 0.5));
            preds[k] = p;
            ensProb += weights[k] * p;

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
    const cacheK = tf + "|" + sorted.length + "|" + lastP;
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
            <td class="px-2 py-1.5">${st.hits}</td>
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
            <div class="font-black text-base ${sigCls}">${escapeHtml(res.signal)} · Prob BIG: ${pctDisplay}</div>
            <div class="text-[10px] text-slate-300 mt-0.5">Hold-out: ${h.hits}/${h.n} (${h.accuracy.toFixed(1)}%), z=${h.z.toFixed(2)}, p=${h.p.toExponential(2)}</div>
            <div class="text-[10px] text-amber-300 mt-1 font-semibold">Wingo random hai. Ye tool past results ka statistics dikhata hai, outcome predict nahi karta.</div>
        </div>
        <details open class="mt-2.5">
            <summary class="cursor-pointer text-[11px] font-bold text-cyan-300 mb-1.5">▼ Strategy Report (${res.strategies.length} Strategies)</summary>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-[10px] min-w-[460px]">
                    <thead class="text-slate-400 border-b border-slate-800"><tr>
                        <th class="px-2 py-1">Strategy</th><th class="px-2 py-1">n</th><th class="px-2 py-1">Hits</th><th class="px-2 py-1">Accuracy</th><th class="px-2 py-1">z</th><th class="px-2 py-1">p</th><th class="px-2 py-1">Status</th>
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
"""

s += ensemble_code
p.write_text(s, encoding="utf-8")
print("app.js updated ok")

# --- 2. Update tools/test.js with Tests A, B, C ---
tp = Path("tools/test.js")
ts = tp.read_text(encoding="utf-8")
marker = 'console.log("ALL REGRESSION TESTS PASSED");'
assert ts.count(marker) == 1, "test.js marker not found"

new_tests = r"""
// Strategy Ensemble + Behaviour Matrix Tests (A, B, C)
{
  function makePrng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // Test A: Pure random 0/1 sequence (5000 rounds across 20 runs) -> ~50% holdout & WAIT in >=95% runs
  let waitRuns = 0;
  for (let run = 0; run < 20; run++) {
    const rnd = makePrng(1000 + run * 97);
    const seq = Array.from({ length: 5000 }, () => (rnd() < 0.5 ? 1 : 0));
    const res = sandbox.runStrategyEnsembleAnalyzer(seq, "30s");
    assert.ok(res.holdout.accuracy >= 30 && res.holdout.accuracy <= 70, "Holdout acc sane: " + res.holdout.accuracy);
    if (res.signal === "WAIT: No statistical edge") waitRuns++;
  }
  assert.ok(waitRuns >= 19, "Expected >=95% WAIT on pure random runs, got " + waitRuns + "/20");

  // Test B: Biased sequence P(1 | last=1) = 0.65, P(0 | last=0) = 0.65 -> significant edge detected
  const rndB = makePrng(424242);
  const biasedSeq = [1];
  for (let i = 1; i < 1200; i++) {
    const prev = biasedSeq[i - 1];
    const pSame = 0.68;
    biasedSeq.push(rndB() < pSame ? prev : 1 - prev);
  }
  const resB = sandbox.runStrategyEnsembleAnalyzer(biasedSeq, "30s");
  assert.notStrictEqual(resB.signal, "WAIT: No statistical edge", "Biased sequence should detect statistical edge");
  assert.ok(resB.holdout.z > 2, "Holdout z-score should exceed 2 on biased sequence, got " + resB.holdout.z);

  // Test C: Strict no-lookahead check via Proxy
  const baseSeq = Array.from({ length: 100 }, (_, i) => (i % 3 === 0 ? 1 : 0));
  for (const strat of sandbox.STRATEGY_REGISTRY) {
    const idx = 60;
    const guarded = new Proxy(baseSeq, {
      get(target, prop) {
        if (typeof prop === "string" && /^\d+$/.test(prop) && Number(prop) >= idx) {
          throw new Error("Look-ahead violation in " + strat.id + " at index " + prop);
        }
        return Reflect.get(target, prop);
      }
    });
    const pOut = strat.predict(guarded, idx);
    assert.ok(pOut >= 0 && pOut <= 1, "Probability in [0,1] for " + strat.id);
  }
}

""" + marker

tp.write_text(ts.replace(marker, new_tests, 1), encoding="utf-8")
print("tools/test.js updated ok")
