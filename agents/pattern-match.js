(function (root) {
  "use strict";

  const esc = value => String(value == null ? "" : value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);

  function canonicalPeriod(value) {
    const text = String(value == null ? "" : value).trim();
    if (!/^\d+$/.test(text)) return "";
    try { return BigInt(text).toString(); } catch (_) { return ""; }
  }

  function valueFor(row, market) {
    const number = Number(row && row.number);
    if (!Number.isInteger(number) || number < 0 || number > 9) return null;
    if (market === "NUMBER") return String(number);
    if (market === "BIG_SMALL") return number >= 5 ? "BIG" : "SMALL";
    return number === 0 ? "RED/VIOLET" : number === 5 ? "GREEN/VIOLET" : number % 2 === 0 ? "RED" : "GREEN";
  }

  function wilsonLowerBound(successes, total, z = 1.96) {
    if (!Number.isFinite(successes) || !Number.isFinite(total) || total <= 0 ||
        successes < 0 || successes > total) return null;
    const p = successes / total;
    const z2 = z * z;
    const denominator = 1 + z2 / total;
    const center = p + z2 / (2 * total);
    const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
    return Math.max(0, (center - margin) / denominator);
  }

  function analyze(history, market = "BIG_SMALL", n = 5) {
    const size = Math.max(3, Math.min(8, Math.floor(Number(n) || 5)));
    const rows = (Array.isArray(history) ? history : [])
      .map(row => ({ row, period: canonicalPeriod(row && row.period), value: valueFor(row, market) }))
      .filter(item => item.period && item.value !== null)
      .sort((a, b) => {
        const x = BigInt(a.period), y = BigInt(b.period);
        return x < y ? -1 : x > y ? 1 : 0;
      });
    const byPeriod = new Map();
    const conflicts = new Set();
    rows.forEach(item => {
      if (byPeriod.has(item.period) && byPeriod.get(item.period).value !== item.value) {
        byPeriod.delete(item.period);
        conflicts.add(item.period);
      } else if (!conflicts.has(item.period)) byPeriod.set(item.period, item);
    });
    const trusted = [...byPeriod.values()].sort((a, b) => {
      const x = BigInt(a.period), y = BigInt(b.period);
      return x < y ? -1 : x > y ? 1 : 0;
    });
    if (trusted.length < size) return {
      market, n: size, pattern: [], exactCount: 0, fuzzyCount: 0,
      breakdown: {}, sampleSize: 0, wilsonLower: null, lowData: true,
      status: "INSUFFICIENT_HISTORY", lastOccurrence: null,
      historyRecords: trusted.length, conflictingPeriods: conflicts.size
    };

    const patternRows = trusted.slice(-size);
    const pattern = patternRows.map(item => item.value);
    const exact = [], fuzzy = [];
    for (let i = 0; i + size < trusted.length - size; i++) {
      const window = trusted.slice(i, i + size);
      let distance = 0;
      for (let j = 0; j < size; j++) if (window[j].value !== pattern[j]) distance++;
      if (distance === 0) exact.push({ next: trusted[i + size].value, period: window[size - 1].period });
      else if (distance === 1) fuzzy.push({ next: trusted[i + size].value, period: window[size - 1].period, distance });
    }

    const selected = exact.length ? exact : fuzzy;
    const breakdown = {};
    selected.forEach(item => { breakdown[item.next] = (breakdown[item.next] || 0) + 1; });
    const ranked = Object.entries(breakdown).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const sampleSize = selected.length;
    const dominant = ranked[0] || null;
    return {
      market, n: size, pattern, exactCount: exact.length, fuzzyCount: fuzzy.length,
      breakdown, sampleSize, dominantOutcome: dominant ? dominant[0] : null,
      dominantCount: dominant ? dominant[1] : 0,
      wilsonLower: dominant ? wilsonLowerBound(dominant[1], sampleSize) : null,
      lowData: sampleSize < 20,
      status: exact.length ? "OLD" : fuzzy.length ? "NEW_WITH_FUZZY" : "NEW",
      lastOccurrence: selected.length ? selected[selected.length - 1].period : null,
      historyRecords: trusted.length, conflictingPeriods: conflicts.size
    };
  }

  let lastHistory = [];
  let lastTimeframe = "30s";

  function render(history, timeframe) {
    if (Array.isArray(history)) lastHistory = history;
    if (timeframe) lastTimeframe = timeframe;
    const host = root.document && root.document.getElementById("wingoPatternMatchResults");
    if (!host) return;
    const marketSelect = root.document.getElementById("wingoPatternMarket");
    const sizeSelect = root.document.getElementById("wingoPatternN");
    const market = marketSelect ? marketSelect.value : "BIG_SMALL";
    const size = sizeSelect ? Number(sizeSelect.value) : 5;
    const result = analyze(lastHistory, market, size);
    const patternText = result.pattern.length ? result.pattern.join(" → ") : "Not enough verified history";
    const breakdown = Object.entries(result.breakdown).sort((a, b) => b[1] - a[1])
      .map(([value, count]) => '<span class="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1">' +
        '<b class="text-cyan-300">' + esc(value) + '</b><span class="text-slate-400">' + count + '</span></span>').join(" ");
    const heading = result.status === "OLD" ? "PURANA PATTERN · " + result.exactCount + " exact matches" :
      result.status === "NEW" ? "NAYA PATTERN · pehle kabhi exact match nahi mila" :
      result.status === "NEW_WITH_FUZZY" ? "NAYA PATTERN · exact zero, fuzzy matches " + result.fuzzyCount :
      "LOW HISTORY · more results needed";
    const lower = result.wilsonLower === null ? "—" : (result.wilsonLower * 100).toFixed(1) + "%";
    const last = result.lastOccurrence || "Never";
    const low = result.lowData ? '<span class="rounded border border-amber-700/60 bg-amber-950/40 px-2 py-1 text-amber-300">LOW DATA · need 20+ occurrences</span>' : "";
    host.innerHTML =
      '<div class="flex flex-wrap items-center justify-between gap-2">' +
        '<span class="text-[10px] font-extrabold tracking-wide text-cyan-300">' + esc(heading) + '</span>' + low +
      '</div>' +
      '<div class="mt-2 text-[10px] text-slate-400">MARKET ' + esc(market) + ' · LAST ' + result.n + ' · ' + esc(lastTimeframe.toUpperCase()) + '</div>' +
      '<div class="mt-1 font-mono text-xs text-slate-100">' + esc(patternText) + '</div>' +
      '<div class="mt-2 flex flex-wrap gap-1">' + (breakdown || '<span class="text-[10px] text-slate-500">No prior next-result observations</span>') + '</div>' +
      '<div class="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">' +
        '<div class="rounded border border-slate-800 bg-slate-950 p-2"><span class="text-slate-500">EXACT</span><b class="block text-slate-100">' + result.exactCount + '</b></div>' +
        '<div class="rounded border border-slate-800 bg-slate-950 p-2"><span class="text-slate-500">FUZZY ≤1</span><b class="block text-slate-100">' + result.fuzzyCount + '</b></div>' +
        '<div class="rounded border border-slate-800 bg-slate-950 p-2"><span class="text-slate-500">WILSON LOWER</span><b class="block text-cyan-300">' + lower + '</b></div>' +
        '<div class="rounded border border-slate-800 bg-slate-950 p-2"><span class="text-slate-500">LAST MATCH END PERIOD</span><b class="block text-slate-100">' + esc(last) + '</b></div>' +
      '</div>' +
      '<p class="mt-2 text-[9px] text-slate-500">Historical next-result distribution only; not a probability guarantee. ' +
        result.historyRecords + ' unique periods scanned · ' + result.conflictingPeriods + ' conflicting periods excluded · ' + result.sampleSize + ' observations used.</p>';
  }

  function init() {
    if (!root.document) return;
    ["wingoPatternMarket", "wingoPatternN"].forEach(id => {
      const control = root.document.getElementById(id);
      if (control) control.addEventListener("change", () => render(lastHistory, lastTimeframe));
    });
  }

  root.WingoPatternMatch = { analyze, wilsonLowerBound, render, init };
  if (root.document) {
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
})(typeof window !== "undefined" ? window : globalThis);
