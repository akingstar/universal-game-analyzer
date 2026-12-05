from pathlib import Path
p = Path("app.js")
s = p.read_text(encoding="utf-8")

def rep(old, new):
    global s
    assert s.count(old) == 1, "not found/unique: " + old[:60]
    s = s.replace(old, new, 1)

# 1. Defer LCG card to next frame so Live Result paints first
rep(
    '        try { renderLcgCard(); } catch (e) { console.warn("LCG card:", e); }',
    '        setTimeout(() => { try { renderLcgCard(); } catch (e) { console.warn("LCG card:", e); } }, 30);'
)

# 2. Fast burst-fetch right when 30s / 1m period closes
rep(
"""    if (slot30 > last30Slot) {
        last30Slot = slot30;
        fetchWingoHistory("30s");
    }

    if (slot60 > last60Slot) {
        last60Slot = slot60;
        fetchWingoHistory("1m");
    }""",
"""    if (slot30 > last30Slot) {
        last30Slot = slot30;
        fastFetchOnClose("30s");
    }

    if (slot60 > last60Slot) {
        last60Slot = slot60;
        fastFetchOnClose("1m");
    }"""
)

# 3. Cache lcgFit windows so LCG runs 300x faster (<1ms per round)
rep(
"""    let signals = 0, pass = 0, bsPass = 0;
    for (let i = Math.max(40, seq.length - 300); i < seq.length; i++) {
        const w = seq.slice(i - 40, i);
        const g = lcgFit(w);""",
"""    window.__lcgWinCache = window.__lcgWinCache || new Map();
    if (window.__lcgWinCache.size > 600) window.__lcgWinCache.clear();
    let signals = 0, pass = 0, bsPass = 0;
    for (let i = Math.max(40, seq.length - 300); i < seq.length; i++) {
        const w = seq.slice(i - 40, i);
        const wk = w.join("");
        let g = window.__lcgWinCache.get(wk);
        if (!g) { g = lcgFit(w); window.__lcgWinCache.set(wk, g); }"""
)

# 4. Add fastFetchOnClose + non-blocking renderStrategyHistory wrapper
s += """

window.__fastFetchTimers = window.__fastFetchTimers || {};
function fastFetchOnClose(tf) {
    const prevTop = latestLiveWingoRecordsByTimeframe?.[tf]?.[0]?.period || "";
    (window.__fastFetchTimers[tf] || []).forEach(clearTimeout);
    window.__fastFetchTimers[tf] = [];
    fetchWingoHistory(tf);
    [1500, 3500, 6000].forEach(delay => {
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
"""

p.write_text(s, encoding="utf-8")
print("fast_fix ok")
