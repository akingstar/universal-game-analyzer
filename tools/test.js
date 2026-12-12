const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const vm = require("vm");
const { execFileSync, spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const merge = path.join(__dirname, "merge.js");
const patch = path.join(__dirname, "patch.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uga-test-"));

function mergeRules(input, keys) {
  const a = path.join(tmp, "rules.json");
  const b = path.join(tmp, "keys.json");
  const c = path.join(tmp, "out.json");
  fs.writeFileSync(a, typeof input === "string" ? input : JSON.stringify(input));
  fs.writeFileSync(b, JSON.stringify(keys));
  execFileSync(process.execPath, [merge, a, b, c]);
  return JSON.parse(fs.readFileSync(c)).rules;
}

const keys = {
  users: true, admin_controls: true, admin_settings: true,
  keys: true, "universal-game-analyzer": true
};

// Root grants migrate to other apps, never to UG.
let r = mergeRules({ rules: { ".read": true, ".write": true } }, keys);
assert.strictEqual(r[".read"], undefined);
assert.strictEqual(r[".write"], undefined);
for (const k of ["users", "admin_controls", "admin_settings", "keys"]) {
  assert.strictEqual(r[k][".read"], true);
  assert.strictEqual(r[k][".write"], true);
}
assert.strictEqual(r["universal-game-analyzer"][".read"], undefined);
assert.strictEqual(r["universal-game-analyzer"][".write"], undefined);
assert.strictEqual(r["universal-game-analyzer"].history[".read"], true);

// Expiring root grants copied unchanged.
r = mergeRules({ rules: {
  ".read": "now < 1999999999999",
  ".write": "now < 1999999999999"
}}, keys);
assert.strictEqual(r.keys[".write"], "now < 1999999999999");

// Granular unrelated rules remain unchanged.
const granular = { rules: {
  users: { ".read": "auth != null", ".write": "auth != null" },
  keys: { ".read": false, ".write": false }
}};
r = mergeRules(granular, keys);
assert.deepStrictEqual(r.users, granular.rules.users);
assert.deepStrictEqual(r.keys, granular.rules.keys);

// Remove nested UG grants but preserve validation/index metadata.
r = mergeRules({ rules: {
  ".read": true,
  "universal-game-analyzer": {
    ".write": true,
    history: { "$id": { ".write": true, ".indexOn": ["period"], ".validate": "newData.exists()" } },
    predictions: { ".read": true, ".write": true }
  }
}}, keys);
const ug = r["universal-game-analyzer"];
assert.strictEqual(ug[".read"], undefined);
assert.strictEqual(ug[".write"], undefined);
assert.strictEqual(ug.history[".read"], true);
assert.strictEqual(ug.history[".write"], undefined);
assert.strictEqual(ug.history.$id[".write"], undefined);
assert.deepStrictEqual(ug.history.$id[".indexOn"], ["period"]);
assert.strictEqual(ug.history.$id[".validate"], "newData.exists()");
assert.strictEqual(ug.predictions[".read"], undefined);
assert.strictEqual(ug.predictions[".write"], undefined);

// Comments and URLs inside strings.
r = mergeRules(
  '{ "rules": { // comment\n ".read": true, /* block */ ".write": true, "url": { ".read": "https://host/a//b" }, } }',
  keys
);
assert.strictEqual(r.url[".read"], "https://host/a//b");

// Existing child-specific permission preserved.
r = mergeRules({ rules: {
  ".read": true, ".write": true,
  users: { ".read": false }
}}, keys);
assert.strictEqual(r.users[".read"], false);
assert.strictEqual(r.users[".write"], true);

// Invalid rules fail safely.
{
  const a = path.join(tmp, "bad.json");
  const b = path.join(tmp, "keys.json");
  const c = path.join(tmp, "bad-out.json");
  fs.writeFileSync(a, "not json");
  fs.writeFileSync(b, "{}");
  assert.notStrictEqual(spawnSync(process.execPath, [merge, a, b, c]).status, 0);
}

// App patch test: preserve reads, guard writes, and remain idempotent.
{
  const app = path.join(tmp, "fixture.js");
  fs.writeFileSync(app, `
const CLOUD_WRITES_ENABLED = true;
async function syncWingoPredictionCloud(tf) {
    if (!CLOUD_WRITES_ENABLED) return { ok: true, local: true, timeframe: tf };
    if (!["30s", "1m"].includes(tf)) {
        return { ok: false, error: "Invalid timeframe" };
    }

    const patchNewRows = async (path, rows, immutable = false) => {
        const existing = await readRemote(path);
    };
    const pruneRemoteLocked = async (path, keepRows) => {
        const response = await fetch(root + path + ".json", {
    };
    const result = {
            local: false,
            timeframe: tf,
    };
}
async function saveWingoHistory(tf, records) {
    if (!CLOUD_WRITES_ENABLED) return;
}
`);
  execFileSync(process.execPath, [patch, app]);
  let content = fs.readFileSync(app, "utf8");
  assert.match(content, /CLOUD_WRITES_ENABLED = false/);
  assert.doesNotMatch(content, /if \(!CLOUD_WRITES_ENABLED\) return \{ ok: true, local: true/);
  assert.match(content, /patchNewRows[\s\S]*?if \(!CLOUD_WRITES_ENABLED\) return 0;/);
  assert.match(content, /pruneRemoteLocked[\s\S]*?if \(!CLOUD_WRITES_ENABLED\) return 0;/);
  assert.match(content, /local: !CLOUD_WRITES_ENABLED/);
  assert.match(content, /saveWingoHistory[\s\S]*?if \(!CLOUD_WRITES_ENABLED\) return;/);
  const once = content;
  execFileSync(process.execPath, [patch, app]);
  content = fs.readFileSync(app, "utf8");
  assert.strictEqual(content, once);
}

// WinGo issue IDs are opaque; freshness requires observed round advancement.
{
  const workerSource = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  const start = workerSource.indexOf("function getWingoPeriodAgeMs(");
  const end = workerSource.indexOf("\nasync function confirmWingoFreshness", start);
  assert.notStrictEqual(start, -1, "Wingo period helper missing");
  assert.notStrictEqual(end, -1, "Wingo period helper boundary missing");
  const sandbox = { Date, Math };
  vm.runInNewContext(workerSource.slice(start, end) +
    "\nthis.getWingoPeriodAgeMs = getWingoPeriodAgeMs;", sandbox);
  assert.strictEqual(
    sandbox.getWingoPeriodAgeMs("20261209110000411", Date.UTC(2026, 11, 9, 5, 30, 30)),
    null,
    "WinGo issue IDs must not be parsed as timestamps"
  );
  assert.match(workerSource, /feed_monitor\/" \+ game/);
  assert.match(workerSource, /confirmations >= 2/);
  assert.match(workerSource, /freshnessSource = "firebase-period-advance-monitor"/);
  assert.match(workerSource, /await confirmWingoFreshness\(game, validation\)/);
  assert.match(workerSource, /stale: ageMs === null \|\| ageMs > maxAgeMs/);
}

// Worker history is direct upstream only; no Firebase history archive or edge cache.
{
  const workerSource = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  assert.match(workerSource, /collectGame\(|collectBoth\(/, "Internal cloud settlement archive remains available");
  assert.doesNotMatch(workerSource, /readLastKnownHistory/);
  assert.doesNotMatch(workerSource, /__wingo_edge_cache|cache\.match\(cacheKey\)|cache\.put\(cacheKey/);
  assert.match(workerSource, /fetchUpstreamWithRetry\(game, env\)/);
  assert.match(workerSource, /function buildCachedHistoryPayload/);
  assert.ok(workerSource.includes("readCachedHistoryPayload(game,detail)"));
  assert.ok(workerSource.includes('source:"firebase-cache"'));
  assert.match(workerSource, /status: 502/);
  assert.doesNotMatch(workerSource, /No cached history fallback is used/);
  assert.ok(workerSource.includes("isUpstreamSnapshotMergeable(upstreamValidation.latestPeriod,existing)"));
  assert.match(workerSource, /91 Firebase sync failed; continuing WinGo collection/);
  const syncStart = workerSource.indexOf('const history91Url = FIREBASE + "/wingo91/history/" + game + ".json";');
  const primaryStart = workerSource.indexOf('const historyUrl =', syncStart);
  const isolatedCatch = workerSource.indexOf('catch (history91Error)', syncStart);
  assert.ok(syncStart >= 0 && isolatedCatch > syncStart && primaryStart > isolatedCatch,
    "91 Club Firebase failures must be caught before primary WinGo archive starts");

}

// Prediction model regression: 300 records must produce 60 held-out tests.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const startFn = source.indexOf("function makeWingoModelCacheKey(records) {");
  const end = source.indexOf("\n\nwindow.__rwpCacheKey", startFn);

  assert.notStrictEqual(startFn, -1, "Prediction model function missing");
  assert.notStrictEqual(end, -1, "Prediction model boundary missing");

  const sandbox = {
    console: { warn() {} },
    window: { __wingoLastPerModelNext: null },
    Map
  };

  vm.runInNewContext(
    "const __wingoModelCache = new Map();\n" +
      source.slice(startFn, end) +
      "\nthis.selectWingoPredictionModel = selectWingoPredictionModel;",
    sandbox
  );

  const records = Array.from({ length: 300 }, (_, i) => ({
    period: String(20261203000000000n + BigInt(i)),
    number: (i * 7 + 3) % 10
  }));

  const result = sandbox.selectWingoPredictionModel(records);
  assert.strictEqual(result.tested, 60);
  assert.strictEqual(result.modelStats[result.method].tested, 60);
  assert.match(source, /Math\.floor\(history\.length \* 0\.8\)/);
  assert.match(source, /valid\.length >= 250/);
  assert.match(source, /history-v8-/);
}



// Prediction model cache must detect changes anywhere in history.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function makeWingoModelCacheKey(records) {");
  const end = source.indexOf("\nfunction selectWingoPredictionModelRaw", start);

  assert.notStrictEqual(start, -1, "Model cache-key helper missing");
  assert.notStrictEqual(end, -1, "Model cache-key boundary missing");

  let rawCalls = 0;
  const sandbox = {
    Map,
    window: { __wingoLastPerModelNext: { version: 0 } },
    selectWingoPredictionModelRaw() {
      rawCalls++;
      sandbox.window.__wingoLastPerModelNext = { version: rawCalls };
      return { version: rawCalls };
    }
  };

  vm.runInNewContext(
    "const __wingoModelCache = new Map();\n" +
    source.slice(start, end) +
    "\nthis.selectWingoPredictionModel = selectWingoPredictionModel;",
    sandbox
  );

  const records = Array.from({ length: 12 }, (_, i) => ({
    period: String(100 + i),
    number: i % 10
  }));
  const changed = records.map(r => ({ ...r }));
  changed[5].number = (changed[5].number + 1) % 10;

  const first = sandbox.selectWingoPredictionModel(records);
  const repeated = sandbox.selectWingoPredictionModel(records);
  assert.strictEqual(first, repeated, "Unchanged history should use cache");
  assert.strictEqual(rawCalls, 1);

  sandbox.selectWingoPredictionModel(changed);
  assert.strictEqual(rawCalls, 2,
    "Middle-history changes must invalidate model cache");
}


// Historical backtest must normalize order and reject conflicting periods.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function calculateHistoricalBacktest(records) {");
  const end = source.indexOf("\nfunction updateSettings", start);

  assert.notStrictEqual(start, -1, "Historical backtest function missing");
  assert.notStrictEqual(end, -1, "Historical backtest boundary missing");

  const sandbox = {};
  vm.runInNewContext(
    source.slice(start, end) +
    "\nthis.calculateHistoricalBacktest = calculateHistoricalBacktest;",
    sandbox
  );

  const records = Array.from({ length: 12 }, (_, i) => ({
    period: String(112 - i),
    size: "BIG"
  }));

  records.push(
    { period: "112", size: "SMALL" },
    { period: "invalid", size: "BIG" },
    { period: "100", size: "UNKNOWN" }
  );

  const result = sandbox.calculateHistoricalBacktest(records);
  assert.strictEqual(result.tested, 1);
  assert.strictEqual(result.wins, 1);
  assert.strictEqual(result.losses, 0);
  assert.strictEqual(result.rate, 100);

  assert.match(source, /const conflicting = new Set\(\)/);
  assert.match(source, /BigInt\(a\.period\)/);
}

// Strategy history cache must change when prediction-relevant history changes.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function makeStrategyHistoryCacheKey(records, timeframe) {");
  const end = source.indexOf("\n\nfunction computeMasterCompressed", start);

  assert.notStrictEqual(start, -1, "Strategy cache-key helper missing");
  assert.notStrictEqual(end, -1, "Strategy cache-key helper boundary missing");

  const sandbox = {};
  vm.runInNewContext(
    source.slice(start, end) +
      "\nthis.makeStrategyHistoryCacheKey = makeStrategyHistoryCacheKey;",
    sandbox
  );

  const base = [
    { period: "100", number: 2, color: "RED" },
    { period: "101", number: 7, colour: "GREEN" }
  ];
  const same = JSON.parse(JSON.stringify(base));
  const changedNumber = JSON.parse(JSON.stringify(base));
  changedNumber[1].number = 8;
  const changedColour = JSON.parse(JSON.stringify(base));
  changedColour[1].colour = "VIOLET";
  const changedMiddle = JSON.parse(JSON.stringify(base));
  changedMiddle[0].number = 3;

  const key = sandbox.makeStrategyHistoryCacheKey(base, "30s");
  assert.strictEqual(sandbox.makeStrategyHistoryCacheKey(same, "30s"), key);
  assert.notStrictEqual(sandbox.makeStrategyHistoryCacheKey(changedNumber, "30s"), key);
  assert.notStrictEqual(sandbox.makeStrategyHistoryCacheKey(changedColour, "30s"), key);
  assert.notStrictEqual(sandbox.makeStrategyHistoryCacheKey(changedMiddle, "30s"), key);
  assert.notStrictEqual(sandbox.makeStrategyHistoryCacheKey(base, "1m"), key);
}


// On-device AI must reject invalid Wingo digits before training.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function runOnDeviceWingoAI(records) {");
  const end = source.indexOf("\n\n// ---- LCG card:", start);

  assert.notStrictEqual(start, -1, "On-device AI function missing");
  assert.notStrictEqual(end, -1, "On-device AI function boundary missing");

  const sandbox = {};
  vm.runInNewContext(
    source.slice(start, end) +
      "\nthis.runOnDeviceWingoAI = runOnDeviceWingoAI;",
    sandbox
  );

  const valid = Array.from({ length: 45 }, (_, i) => ({
    period: String(20261203000000000n + BigInt(i)),
    number: (i * 7 + 3) % 10
  }));

  const mixed = valid.concat([
    { period: "99999999999999999", number: 10 },
    { period: "99999999999999998", number: 99 },
    { period: "99999999999999997", number: -1 },
    { period: "99999999999999996", number: 3.5 },
    { period: "invalid-period", number: 5 }
  ]);

  const expected = sandbox.runOnDeviceWingoAI(valid);
  const actual = sandbox.runOnDeviceWingoAI(mixed);

  assert.ok(expected, "Valid 45-record history should produce AI output");
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected),
    "Invalid records must not affect AI predictions");

  assert.strictEqual(
    sandbox.runOnDeviceWingoAI(valid.slice(0, 39)),
    null,
    "AI must require at least 40 valid records"
  );
}


// BEST HISTORY regime selection must use validated BIG/SMALL candidates.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("const regimeCards = filteredCards.filter(c =>");
  const end = source.indexOf("const rChoppy = findBestFor", start);

  assert.notStrictEqual(start, -1, "Validated regime candidate pool missing");
  assert.notStrictEqual(end, -1, "Regime selection boundary missing");

  const block = source.slice(start, end);
  assert.match(block, /c\.label === "BIG \/ SMALL"/);
  assert.match(block, /Array\.isArray\(c\.passSeq\)/);
  assert.match(block, /for \(const c of regimeCards\)/);
  assert.doesNotMatch(block, /for \(const c of bsAll\)/);
}


// Live score must sanitize calls and outcomes before settlement.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("// Keep only valid calls; discard malformed and duplicate periods.");
  const end = source.indexOf("const _recMap = new Map", start);

  assert.notStrictEqual(start, -1, "Live score sanitization missing");
  assert.notStrictEqual(end, -1, "Live score sanitization boundary missing");

  const block = source.slice(start, end);
  assert.match(block, /item\.call !== "BIG" && item\.call !== "SMALL"/);
  assert.match(block, /if \(!item \|\| !\/\^\\d\+\$\/\.test/);
  assert.match(block, /actual: null/);
  assert.doesNotMatch(block, /\? item\.actual : null/);
  assert.match(block, /_cleanLog\.set\(key/);
  assert.match(block, /Array\.from\(_cleanLog\.values\(\)\)/);

  const settledStart = source.indexOf("const _settled = _slog.filter", end);
  assert.notStrictEqual(settledStart, -1, "Settled score calculation missing");
  assert.match(source.slice(settledStart, settledStart + 180),
    /x\.actual != null/);
}


// Performance cache key must detect changes throughout the full history.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function makeWingoPerformanceCacheKey(tf, history) {");
  const end = source.indexOf("\n\nwindow.__rwpCacheKey", start);

  assert.notStrictEqual(start, -1, "Performance cache key helper missing");
  assert.notStrictEqual(end, -1, "Performance cache helper boundary missing");

  const sandbox = {};
  vm.runInNewContext(
    source.slice(start, end) +
      "\nthis.makeWingoPerformanceCacheKey = makeWingoPerformanceCacheKey;",
    sandbox
  );

  const history = Array.from({ length: 5 }, (_, i) => ({
    period: String(1000 + i),
    status: "MATCH",
    number: i,
    actualNumber: i,
    size: i >= 5 ? "BIG" : "SMALL",
    model: "model-a",
    top3Numbers: [i, i + 1, i + 2]
  }));

  const original = sandbox.makeWingoPerformanceCacheKey("30s", history);
  assert.strictEqual(
    sandbox.makeWingoPerformanceCacheKey("30s", history),
    original,
    "Identical history must produce identical cache key"
  );

  const changedMiddle = history.map(x => ({ ...x }));
  changedMiddle[2].actualNumber = 9;
  assert.notStrictEqual(
    sandbox.makeWingoPerformanceCacheKey("30s", changedMiddle),
    original,
    "Middle record changes must invalidate cache"
  );

  const changedTop3 = history.map(x => ({ ...x }));
  changedTop3[3].top3Numbers = [9, 8, 7];
  assert.notStrictEqual(
    sandbox.makeWingoPerformanceCacheKey("30s", changedTop3),
    original,
    "Top-3 changes must invalidate cache"
  );

  assert.notStrictEqual(
    sandbox.makeWingoPerformanceCacheKey("1m", history),
    original,
    "Timeframe changes must invalidate cache"
  );

  const changedColour = history.map(x => ({ ...x }));
  changedColour[2].colour = "VIOLET";
  assert.notStrictEqual(
    sandbox.makeWingoPerformanceCacheKey("30s", changedColour),
    original,
    "Predicted colour changes must invalidate cache"
  );

  const changedActualColour = history.map(x => ({ ...x }));
  changedActualColour[2].actualColour = "RED/VIOLET";
  assert.notStrictEqual(
    sandbox.makeWingoPerformanceCacheKey("30s", changedActualColour),
    original,
    "Actual colour changes must invalidate cache"
  );

  const fnStart = source.indexOf("function recordWingoPerformance(tf, history) {");
  const fnEnd = source.indexOf("\nfunction renderWingoPerformanceDashboard", fnStart);
  assert.notStrictEqual(fnStart, -1);
  assert.notStrictEqual(fnEnd, -1);

  const fn = source.slice(fnStart, fnEnd);
  assert.match(fn, /if \(!changed \|\| _cacheSaveSucceeded\)/);
  assert.match(fn, /window\.__rwpCacheKey\[tf\] = _k/);
  assert.match(fn, /_cacheSaveSucceeded = false/);
}


// Colour market scoring must respect overlapping 0/5 outcomes.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function getWingoColourPass(");
  const end = source.indexOf("\nfunction makeWingoPerformanceCacheKey", start);
  assert.notStrictEqual(start, -1, "Colour scoring helper missing");
  assert.notStrictEqual(end, -1, "Colour scoring helper boundary missing");

  const sandbox = {};
  vm.runInNewContext(
    source.slice(start, end) +
      "\nthis.getWingoColourPass = getWingoColourPass;",
    sandbox
  );

  const score = sandbox.getWingoColourPass;
  assert.strictEqual(score("RED", 0, "RED/VIOLET"), true);
  assert.strictEqual(score("VIOLET", 0, "RED"), true);
  assert.strictEqual(score("RED/VIOLET", 0, "VIOLET"), true);
  assert.strictEqual(score("GREEN", 5, "GREEN/VIOLET"), true);
  assert.strictEqual(score("VIOLET", 5, "GREEN"), true);
  assert.strictEqual(score("GREEN/VIOLET", 5, "VIOLET"), true);
  assert.strictEqual(score("RED", 5, "GREEN/VIOLET"), false);
  assert.strictEqual(score("GREEN", 0, "RED/VIOLET"), false);
  assert.strictEqual(score("RED", 2, "RED"), true);
  assert.strictEqual(score("GREEN", 3, "GREEN"), true);
  assert.strictEqual(score("VIOLET", 2, "RED"), false);
  assert.strictEqual(score("RED", 0, "INVALID"), null);
  assert.strictEqual(score("UNKNOWN", 0, "RED/VIOLET"), null);
  assert.strictEqual(score("RED/VIOLET", 2, "RED"), true);
  assert.strictEqual(score("GREEN/VIOLET", 3, "GREEN"), true);
  assert.strictEqual(score("RED/GREEN", 0, "RED/VIOLET"), null);
}

// Cloud recovery must retain market metadata from locked settlements.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("const lockedPerformance = locked");
  const end = source.indexOf("// Merge recovered locked evaluations", start);
  assert.notStrictEqual(start, -1, "Locked performance recovery missing");
  assert.notStrictEqual(end, -1, "Locked performance recovery boundary missing");
  const recovery = source.slice(start, end);
  assert.match(recovery, /actualSize:/);
  assert.match(recovery, /colour:/);
  assert.match(recovery, /actualColour:/);
  assert.match(recovery, /settlementRecord/);
  assert.match(recovery, /number: Number\(item\.number\)/);
  assert.match(recovery, /actualNumber: Number\(/);
  assert.match(source, /const normalizePerformanceRows = rows =>/);
  const helperStart = source.indexOf("function limitPerformanceRowsByTimeframe(");
  const helperEnd = source.indexOf(String.fromCharCode(10) + "function importState(input)", helperStart);
  assert.notStrictEqual(helperStart, -1, "Timeframe restore helper missing");
  assert.notStrictEqual(helperEnd, -1, "Timeframe restore helper boundary missing");

  const restoreSandbox = {};
  vm.runInNewContext(
    source.slice(helperStart, helperEnd) +
      "\nthis.limitPerformanceRowsByTimeframe = limitPerformanceRowsByTimeframe;",
    restoreSandbox
  );

  const sampleRows = [];
  for (let i = 0; i < 2005; i++) {
    sampleRows.push({
      timeframe: "30s",
      period: String(1000000 + i),
      number: i % 10,
      actualNumber: (i + 1) % 10
    });
  }
  for (let i = 0; i < 2003; i++) {
    sampleRows.push({
      timeframe: "1m",
      period: String(2000000 + i),
      number: i % 10,
      actualNumber: (i + 1) % 10
    });
  }
  sampleRows.push(
    null,
    "invalid",
    [],
    { timeframe: "10m", period: "300", number: 1, actualNumber: 2 },
    { timeframe: "30s", period: "bad-period", number: 1, actualNumber: 2 },
    { timeframe: "1m", period: "300", number: 10, actualNumber: 2 },
    { timeframe: "1m", period: "301", number: 1, actualNumber: -1 }
  );

  const restored = JSON.parse(JSON.stringify(
    restoreSandbox.limitPerformanceRowsByTimeframe(sampleRows)
  ));
  const rows30s = restored.filter(row => row.timeframe === "30s");
  const rows1m = restored.filter(row => row.timeframe === "1m");

  assert.strictEqual(rows30s.length, 2000, "30s must retain 2,000 rows");
  assert.strictEqual(rows1m.length, 2000, "1m must retain 2,000 rows");
  assert.strictEqual(rows30s[0].period, "1000005", "30s must retain newest rows");
  assert.strictEqual(rows1m[0].period, "2000003", "1m must retain newest rows");
  assert.strictEqual(restored.length, 4000, "Both timeframes must be preserved");
  assert.ok(
    restored.every(row =>
      ["30s", "1m", "3m", "5m"].includes(row.timeframe) &&
      Number.isInteger(row.number) && row.number >= 0 && row.number <= 9 &&
      Number.isInteger(row.actualNumber) &&
      row.actualNumber >= 0 && row.actualNumber <= 9 &&
      /^\d+$/.test(row.period)
    ),
    "Restore must exclude unsupported or malformed performance rows"
  );
  assert.ok(
    source.includes("limitPerformanceRowsByTimeframe(predictionBackup.performance)"),
    "Backup restore must use the tested timeframe helper"
  );
  assert.ok(
    source.includes("Maximum 2,000 per timeframe"),
    "Dashboard must show the per-timeframe evaluation limit"
  );
  assert.ok(
    recovery.includes("/^\\d+$/.test"),
    "Locked recovery must validate numeric periods correctly"
  );
  assert.ok(
    source.includes("currentTimeframeRows.slice(-2000)"),
    "Performance recording must cap each timeframe independently"
  );
  assert.ok(
    source.includes("[...otherTimeframes, ...retainedPerformance]") &&
      source.includes("const retainedPerformance = mergeRows(cloudPerformance, performance, true)"),
    "Cloud sync must preserve the other timeframe history"
  );
  assert.ok(
    !source.includes("[...otherTimeframes, ...performance].slice(-2000)"),
    "Cloud sync must not globally truncate both timeframes"
  );
}

// Live feed retry must continue after repeated failures and reset on success.
{
  const retrySource = fs.readFileSync("app.js", "utf8");
  assert.match(retrySource, /__wingoRetryCount_/);
  assert.match(retrySource, /__wingoRetryTimer_/);
  assert.match(retrySource, /Math\.min\(30000, 2000 \* Math\.pow\(2,/);
  assert.match(retrySource, /window\[_retryCountKey\] = 0/);
  assert.match(retrySource, /window\[_retryTimerKey\] = null/);
  assert.match(retrySource, /fetchWingoHistory\(tf\);/);
}


// MASTER ENSEMBLE DEDICATED TESTS
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function computeMasterCompressed(");
  const end = source.indexOf("\nfunction renderAiSignalBanner(", start);

  assert.notStrictEqual(start, -1, "Master ensemble function missing");
  assert.notStrictEqual(end, -1, "Master ensemble boundary missing");

  const sandbox = {};
  vm.runInNewContext(
    source.slice(start, end) +
      "\nthis.computeMasterCompressed = computeMasterCompressed;",
    sandbox
  );

  const sequence = Array(60).fill("SMALL");
  const strongHistory = Array(60).fill(true);
  const card = (label, name, next, passSeq = strongHistory) => ({
    label, name, next, passSeq, tested: passSeq.length, rate: 90
  });

  // Two independent BIG models with strong historical evidence.
  const agreed = sandbox.computeMasterCompressed(
    [
      card("BIG / SMALL", "model-a", "BIG"),
      card("BIG / SMALL", "model-b", "BIG")
    ],
    [],
    [],
    sequence
  );

  assert.ok(agreed, "Strong two-model agreement should produce a master result");
  assert.strictEqual(agreed.bs, "BIG");
  assert.strictEqual(agreed.bsVotes, "2/2");
  assert.strictEqual(agreed.regime, "EXTREME",
    "A streak of 4+ must be classified as EXTREME");

  // Insufficient historical evidence must not force a signal.
  const insufficient = sandbox.computeMasterCompressed(
    [
      card("BIG / SMALL", "short-a", "BIG", Array(11).fill(true)),
      card("BIG / SMALL", "short-b", "BIG", Array(11).fill(true))
    ],
    [],
    [],
    sequence
  );

  assert.strictEqual(insufficient, null,
    "Insufficient history must return null");

  // RED colour permits even digits; two models must support the same digit.
  const colourAndNumber = sandbox.computeMasterCompressed(
    [
      card("BIG / SMALL", "size-a", "BIG"),
      card("BIG / SMALL", "size-b", "BIG")
    ],
    [
      card("COLOUR", "colour-a", "RED"),
      card("COLOUR", "colour-b", "RED")
    ],
    [
      card("NUMBER (0–9)", "number-a", "8"),
      card("NUMBER (0–9)", "number-b", "8"),
      card("NUMBER (0–9)", "number-c", "7"),
      card("NUMBER (0–9)", "number-d", "7")
    ],
    sequence
  );

  assert.ok(colourAndNumber, "Valid colour/number ensemble should return a result");
  assert.strictEqual(colourAndNumber.col, "RED");
  assert.strictEqual(colourAndNumber.num, "8",
    "RED + BIG must select an even BIG digit with two-model support");

  // Current 4+ streak must only use historical 4+ regime results.
  // Successes in 2-3 streaks must not leak into the 4+ score.
  const bucketSequence = Array.from(
    { length: 60 },
    (_, i) => Math.floor(i / 5) % 2 === 0 ? "SMALL" : "BIG"
  );
  const bucketPassSeq = bucketSequence.map((_, i) => {
    let streak = 0;
    for (
      let j = i - 1;
      j >= 0 && bucketSequence[j] === bucketSequence[i - 1];
      j--
    ) streak++;
    return streak >= 2 && streak <= 3;
  });

  const isolatedRegime = sandbox.computeMasterCompressed(
    [
      card("BIG / SMALL", "bucket-a", "BIG", bucketPassSeq),
      card("BIG / SMALL", "bucket-b", "BIG", bucketPassSeq)
    ],
    [],
    [],
    bucketSequence
  );

  assert.strictEqual(
    isolatedRegime,
    null,
    "4+ regime must not borrow successful 2-3 streak results"
  );

  // One number model alone must not create a number prediction.
  const singleNumberSupport = sandbox.computeMasterCompressed(
    [
      card("BIG / SMALL", "size-a", "BIG"),
      card("BIG / SMALL", "size-b", "BIG")
    ],
    [],
    [card("NUMBER (0–9)", "number-a", "8")],
    sequence
  );

  assert.strictEqual(singleNumberSupport.num, "—",
    "A single number model must not force a digit");

  // Weak colour evidence must not pass the conservative 48% baseline.
  const weakColour = sandbox.computeMasterCompressed(
    [
      card("BIG / SMALL", "size-a", "BIG"),
      card("BIG / SMALL", "size-b", "BIG")
    ],
    [
      card("COLOUR", "weak-colour-a", "RED",
        Array.from({length: 60}, (_, i) => i < 24)),
      card("COLOUR", "weak-colour-b", "RED",
        Array.from({length: 60}, (_, i) => i < 24))
    ],
    [],
    sequence
  );

  assert.ok(weakColour, "Strong B/S result should remain available");
  assert.strictEqual(weakColour.col, "—",
    "Weak colour models must not force a colour prediction");

}


// Number stats must use exact, live-settled prediction outcomes after reset.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = source.indexOf("function normalizeWingoSettlementDigit");
  const end = source.indexOf("\nfunction renderWingoHistory", start);
  assert.ok(start >= 0 && end > start, "Number settlement helpers missing");
  const sandbox = { Number, String, Date, BigInt, Map, Set, Array };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.summarizeWingoNumberLedger = summarizeWingoNumberLedger;", sandbox);
  const resetAt = Date.parse("2026-12-09T10:00:00Z");
  const rows = [
    { period:"101", market:"NUMBER", number:7, actualNumber:7, status:"MATCH",
      evaluatedAt:"2026-12-09T10:01:00Z", settlementRecord:{period:"101",number:7}, settlementSource:"LIVE_WORKER" },
    { period:"102", market:"NUMBER", number:8, actualNumber:1, status:"MISS",
      evaluatedAt:"2026-12-09T10:02:00Z", settlementRecord:{period:"102",number:1}, settlementSource:"CLOUDFLARE_CRON" },
    { period:"103", market:"NUMBER", number:4, actualNumber:4, status:"MATCH",
      evaluatedAt:"2026-12-09T09:59:00Z", createdAt:"2026-12-09T10:03:00Z" },
    { period:"104", market:"NUMBER", number:4, actualNumber:4, status:"MATCH",
      createdAt:"2026-12-09T10:04:00Z" },
    { period:"105", market:"NUMBER", number:4, actualNumber:4, status:"MISS",
      evaluatedAt:"2026-12-09T10:05:00Z" },
    { period:"106", market:"NUMBER", number:4, actualNumber:4, status:"MATCH",
      evaluatedAt:"2026-12-09T10:06:00Z", settlementRecord:{period:"999",number:4} },
    { period:"107", market:"BIG_SMALL", size:"BIG", number:7, actualNumber:7, status:"MATCH",
      evaluatedAt:"2026-12-09T10:07:00Z" },
    { period:"108", market:"NUMBER", number:"7", actualNumber:"7", status:"MATCH",
      evaluatedAt:"2026-12-09T10:08:00Z" },
    { period:"109", market:"NUMBER", number:2, actualNumber:2, status:"MATCH",
      evaluatedAt:"2026-12-09T10:09:00Z" },
    { period:"109", market:"NUMBER", number:2, actualNumber:3, status:"MISS",
      evaluatedAt:"2026-12-09T10:09:00Z" }
  ];
  const summary = sandbox.summarizeWingoNumberLedger(rows, resetAt);
  assert.strictEqual(summary.wins, 2, "Only verified post-reset exact Number wins count");
  assert.strictEqual(summary.losses, 1, "Only verified post-reset exact Number losses count");
  assert.strictEqual(summary.total, 3, "Old, unverified, mismatched and conflicted rows are excluded");
  assert.strictEqual(summary.percent, "66.7", "Win rate must be wins / (wins + losses)");
  assert.ok(!summary.byPeriod.has("109"), "Conflicting duplicate periods must be excluded");
  assert.ok(summary.byPeriod.has("103"), "Older valid settlement remains visible in history, not reset stats");
  assert.ok(!summary.byPeriod.has("104"), "Unverified createdAt-only outcomes must not be shown as live-settled wins");
}
// B/S ledger must count only independent BIG_SMALL calls, never NUMBER-derived size.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = source.indexOf("function summarizeWingoBsLedger");
  const end = source.indexOf("\nfunction renderWingoHistory", start);
  assert.ok(start >= 0 && end > start, "B/S summary helper missing");
  const sandbox = {
    Map, Set, String, Number, Date, BigInt, Array,
    wingoActualNumber: value => Number.isInteger(value) && value >= 0 && value <= 9 ? value : null,
    wingoActualSize: value => Number.isInteger(value) && value >= 0 && value <= 9 ? (value >= 5 ? "BIG" : "SMALL") : ""
  };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.summarizeWingoBsLedger = summarizeWingoBsLedger;", sandbox);
  const rows = [
    { period: "101", market: "BIG_SMALL", size: "BIG", actualNumber: 8, status: "MATCH", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "102", market: "BIG_SMALL", size: "BIG", actualNumber: 2, status: "MISS", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "103", market: "BIG_SMALL", size: "SMALL", actualNumber: 1, status: "MATCH", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "104", market: "BIG_SMALL", size: "BIG", actualNumber: 7, status: "MATCH", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "104", market: "BIG_SMALL", size: "SMALL", actualNumber: 7, status: "MISS", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "105", market: "NUMBER", size: "BIG", number: 8, actualNumber: 1, status: "MISS", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "106", market: "BIG_SMALL", size: "BIG", actualNumber: 2, actualSize: "SMALL", status: "MATCH", evaluatedAt: "2026-12-08T00:00:00Z" },
    { period: "107", market: "BIG_SMALL", size: "BIG", actualNumber: 8, status: "MATCH", createdAt: "2026-12-08T00:00:00Z" },
    { period: "108", market: "BIG_SMALL", size: "BIG", actualNumber: 8, status: "MISS", evaluatedAt: "2026-12-08T00:00:00Z", settlementRecord: { period: "999", number: 8 } }
  ];
  const summary = sandbox.summarizeWingoBsLedger(rows, [], 0);
  assert.strictEqual(summary.wins, 2, "B/S wins must count only valid settled B/S predictions");
  assert.strictEqual(summary.losses, 1, "NUMBER outcomes must not be counted as B/S losses");
  assert.strictEqual(summary.total, 3, "Conflicting duplicate period and NUMBER market must be excluded from B/S total");
  assert.ok(!summary.byPeriod.has("106"), "B/S status must agree with the live actual size");
  assert.ok(!summary.byPeriod.has("107"), "createdAt alone is not proof of settlement time");
  assert.ok(!summary.byPeriod.has("108"), "B/S settlement period must match the prediction period");
  assert.ok(!summary.byPeriod.has("105"), "NUMBER calls must remain outside the independent B/S ledger");
}

// Historical estimates are always recorded; signal approval remains a separate flag.
{
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  assert.match(source, /if \(Number\.isInteger\(modelResult\.number\)/);
  assert.match(source, /typeof item\.signalAllowed !== "boolean"/);
  assert.match(source, /market: "NUMBER"/);
  assert.match(source, /VALIDATED NUMBER LEDGER/);
  assert.match(source, /RESEARCH ONLY · NOT SIGNAL-APPROVED/);
  assert.match(source, /NUMBER PASS \${numPass} · FAIL \${numFail}/);
  assert.match(source, /TOP-3 PASS \${t3Pass} · FAIL \${t3Fail}/);
  assert.match(source, /assertFreshWingoClientRecords\(tf, liveRecords, sourceMeta\)/);
  assert.match(source, /freshnessStatus !== "rounds-advancing"/);
  assert.match(source, /__wingoRefreshQueuedByTimeframe/);
  const worker = fs.readFileSync(path.join(__dirname, "..", "wingo-worker.js"), "utf8");
  assert.match(worker, /raw\.experimental !== true/,
    "Only explicitly marked experimental history estimates may sync as pending records");
  assert.match(source, /getLockedWingoPrediction\(tf, analyticsRecords, trustedLiveRecords\)/);
}
// Strategy card sanitization and paginated history rendering.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const escapeStart = source.indexOf("function escapeHtml(");
  const sanitizeStart = source.indexOf("function __sanitizeCardMetrics(");
  const sanitizeEnd = source.indexOf("\nlet martingaleSimulationCache", sanitizeStart);
  const renderStart = source.indexOf("function renderStratPageHtml(");
  const renderEnd = source.indexOf("\nfunction turnStratPage", renderStart);
  assert.ok(escapeStart >= 0 && sanitizeStart > escapeStart && sanitizeEnd > sanitizeStart,
    "escapeHtml and __sanitizeCardMetrics helpers must exist");
  assert.ok(renderStart >= 0 && renderEnd > renderStart,
    "renderStratPageHtml helper must exist");

  const sandbox = { String, Number, Math, Array, Set, Object };
  vm.runInNewContext(
    source.slice(escapeStart, sanitizeStart) +
    source.slice(sanitizeStart, sanitizeEnd) +
    source.slice(renderStart, renderEnd) +
    "\nthis.sanitize = __sanitizeCardMetrics; this.render = renderStratPageHtml;",
    sandbox
  );

  const clean = sandbox.sanitize({
    name: "  Strategy   One ",
    label: " BIG   / SMALL ",
    wins: 8.8,
    losses: 4.2,
    tested: 99,
    rate: NaN,
    edge: Infinity,
    next: "  small ",
    rawNext: "not-a-signal",
    recentWins: 99,
    recent: [
      { period: "100", signal: "BIG", actual: "BIG", pass: true },
      { period: "101", pred: "SMALL", actual: "BIG", pass: false },
      { period: "101", pred: "BIG", actual: "BIG", pass: true },
      { period: "", signal: "BIG", actual: "BIG", pass: true },
      { period: "102", signal: "<img src=x>", actual: null }
    ]
  });

  assert.strictEqual(clean.name, "Strategy One");
  assert.strictEqual(clean.label, "BIG / SMALL");
  assert.strictEqual(clean.wins, 8);
  assert.strictEqual(clean.losses, 4);
  assert.strictEqual(clean.tested, 3,
    "tested must be bounded by valid unique recent rows and wins + losses");
  assert.strictEqual(clean.rate, 66.67, "invalid rate must fall back to wins / settled");
  assert.strictEqual(clean.edge, 16.67, "invalid edge must fall back to rate - 50");
  assert.strictEqual(clean.next, "SMALL");
  assert.strictEqual(clean.hasModelPick, true, "valid strategy picks must remain eligible for strategy consensus");
  assert.strictEqual(clean.rawNext, "SMALL", "invalid raw pick must inherit the sanitized concrete pick");
  assert.strictEqual(clean.recent.length, 3, "empty and duplicate periods must be removed");
  assert.strictEqual(clean.recent[1].pred, "BIG",
    "duplicate period must preserve the newest row");
  assert.strictEqual(clean.recent[2].pred, "—",
    "invalid prediction must use the safe fallback");
  assert.strictEqual(clean.recent[2].actual, "—",
    "missing actual must use the safe fallback");
  assert.strictEqual(clean.recentWins, 2,
    "recentWins must be reconciled from the last ten unique rows");

  const clamped = sandbox.sanitize({
    wins: 10, losses: 0, tested: 10, rate: 180, edge: -250,
    next: "unexpected", recent: [{ period: "1", signal: "BIG", actual: "BIG", pass: true }]
  });
  assert.strictEqual(clamped.tested, 1);
  assert.strictEqual(clamped.rate, 100);
  assert.strictEqual(clamped.edge, -100);
  assert.strictEqual(clamped.next, "BIG", "invalid strategy pick must receive a concrete safe prior pick");
  assert.strictEqual(clamped.hasModelPick, false, "sanitized fallback picks must not inflate strategy vote counts");

  const rendered = sandbox.render([
    { period: "9", signal: "<script>alert(1)</script>", actual: null },
    { period: "", signal: "BIG", actual: "SMALL", pass: false },
    { period: "10", pred: "RED", actual: "GREEN", pass: false }
  ], 999);
  assert.strictEqual(rendered.cur, 0, "page index must clamp to available pages");
  assert.ok(!rendered.body.includes("<script>"),
    "history table must not inject untrusted HTML");
  assert.ok(rendered.body.includes(">—</td>"),
    "invalid and missing history values must render as em dashes");
  assert.match(source, /window\.__wingoLastCards = cards\.map\(__sanitizeCardMetrics\)/,
    "global strategy cards must be sanitized before exposure");
  assert.match(source, /window\.__strategyCardsCache\[cacheKey\] = window\.__wingoLastCards\.map\(__sanitizeCardMetrics\)/,
    "cached strategy cards must retain sanitized data");
  assert.ok(!rendered.body.includes("period></td>"),
    "invalid-period history rows must be omitted");
  assert.strictEqual(rendered.start, 1);
  assert.strictEqual(rendered.end, 2);
}

// Strategy Ensemble + Behaviour Matrix Tests (A, B, C)
{
  const ensVm = require("vm");
  const ensSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const ensStart = ensSrc.indexOf("// STRATEGY ENSEMBLE + BEHAVIOUR MATRIX");
  assert.ok(ensStart !== -1, "Strategy Ensemble block missing in app.js");
  const ensSandbox = { Math, Array, Object, Number, String, Boolean, Proxy, Reflect, Map, Set, console };
  ensSandbox.window = ensSandbox;
  ensVm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "strategy-algorithms.js"), "utf8"),
    ensSandbox
  );
  ensVm.runInNewContext(
    ensSrc.slice(ensStart) + "\nthis.STRATEGY_REGISTRY = STRATEGY_REGISTRY; this.runStrategyEnsembleAnalyzer = runStrategyEnsembleAnalyzer;",
    ensSandbox
  );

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
    const res = ensSandbox.runStrategyEnsembleAnalyzer(seq, "30s");
    assert.ok(res.holdout.accuracy >= 30 && res.holdout.accuracy <= 70, "Holdout acc sane: " + res.holdout.accuracy);
    if (res.signal === "WAIT: No statistical edge") waitRuns++;
  }
  assert.ok(waitRuns >= 19, "Expected >=95% WAIT on pure random runs, got " + waitRuns + "/20");

  // Test B: Biased sequence P(1 | last=1) = 0.65, P(0 | last=0) = 0.65 -> significant edge detected
  const rndB = makePrng(424242);
  const biasedSeq = [1];
  for (let i = 1; i < 1200; i++) {
    const prev = biasedSeq[i - 1];
    const pSame = 0.72;
    biasedSeq.push(rndB() < pSame ? prev : 1 - prev);
  }
  const resB = ensSandbox.runStrategyEnsembleAnalyzer(biasedSeq, "30s");
  assert.ok(resB.holdout.n === 100, "Validation must use the fixed final 100-round holdout");
  assert.notStrictEqual(resB.signal, "WAIT: No statistical edge", "Biased sequence should detect statistical edge");
  assert.ok(resB.holdout.z > 2, "Holdout z-score should exceed 2 on biased sequence, got " + resB.holdout.z);

  // Test C: Strict no-lookahead check via Proxy
  const baseSeq = Array.from({ length: 100 }, (_, i) => (i % 3 === 0 ? 1 : 0));
  for (const strat of ensSandbox.STRATEGY_REGISTRY) {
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


/* Regression: local-only prediction storage must never be reported as cloud-synced. */
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /cs && cs\.ok && cs\.local[\s\S]*?Local only \(/);
  assert.match(source, /CLOUD AUTHORITATIVE/);
  assert.match(source, /NUMBER LEDGER WIN[\s\S]*?NUMBER LEDGER SETTLED/);
  assert.doesNotMatch(source, /"TOTAL WIN " \+ wins/);
}


 
// Historical archive stays visible on live-feed failure, but cannot enable live signals.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /latestLiveWingoRecordsByTimeframe\[tf\] = liveRecords/);
  assert.match(source, /latestWingoRecordsByTimeframe\[tf\] = analyticsRecords/);
  assert.match(source, /latestLiveWingoRecordsByTimeframe\[tf\] = \[\]/);
  assert.match(source, /Always recover the complete append-only Firebase archive for analysis/);
  assert.match(source, /function fetchWingoArchivedHistory\(tf\)[\s\S]*?FIREBASE_DATABASE_URL[\s\S]*?mergeWingoRecords\(rows\)/,
    "analytics must read the complete Firebase archive, not only the live upstream page");
  assert.match(source, /archivedOnFailure = await settleWithin\(\s*fetchWingoArchivedHistory\(tf\)/);
  assert.match(source, /const retainedHistory = mergeWingoRecords\(\s*archivedOnFailure/);
  assert.match(source, /st\.n - st\.hits/);
  assert.match(source, /<th class="px-2 py-1">Losses<\/th>/);
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  assert.match(worker, /orderBy=%22%24key%22&limitToLast=/);
  assert.match(source, /readCloudSnapshot/);
  assert.match(source, /predictions\/snapshot\?game=/);
  assert.match(source, /window\.__wingoLiveFeedOkByTimeframe\[tf\] = false/);
  assert.match(source, /renderWingoHistory\(retainedHistory\)/);
  assert.doesNotMatch(source, /saveWingoHistory\(tf, trustedLiveRecords\)/);
}

// Cached strategy metadata must not overwrite WAIT while the live feed is stale.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /function applyStrategyMeta\(meta\)[\s\S]*?if \(!liveReady\)[\s\S]*?ESTIMATE ONLY · LIVE ACTION DISABLED/);
  assert.match(source, /FEED STALE · CACHED ESTIMATES · LIVE CALL DISABLED/);
  assert.match(source, /LIVE ANALYSIS PAUSED · FEED STALE/);
  assert.match(source, /const displayPrediction = upcomingPrediction \|\|/);
  assert.match(source, /CACHED EST\./);
  assert.match(source, /function summarizeWingoPerformanceRows/ );
  assert.doesNotMatch(source, /Number\(x\.number\) === Number\(x\.actualNumber\)/);
  assert.match(source, /bsLabel = !bsPrediction \|\| bsPrediction\.status === "EXPIRED"[\s\S]*?"NO CALL"/);
}



// BIG/SMALL, colour and digit predictions must remain separate markets.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /const pickedMarkets = \[bestBS, bestCol\]\.filter\(Boolean\)/);
  assert.doesNotMatch(source, /c\.label === "NUMBER \(0–9\)" && \/\^\[0-9\]\$\/\.test\(String\(c\.next\)\) \? \(Number\(c\.next\) >= 5 \? "BIG" : "SMALL"\)/);
  assert.doesNotMatch(source, /c\.label === "NUMBER \(0–9\)" && \/\^\[0-9\]\$\/\.test\(String\(c\.next\)\) \? \(Number\(c\.next\) === 0/);
  assert.match(source, /c\.label !== "NUMBER \(0–9\)" && !pickedMarkets\.includes\(c\)/);
}



// Cached digit patterns must never publish a BIG/SMALL call while live feed is stale.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /liveFeedReady &&\s*bsAgreement\.source === "STRATEGY SHARE"[\s\S]*?topHist\.next === winSide && curBest\.next === winSide/);
  assert.match(source, /AUTO SITUATION MAP · REGIME-SPECIFIC HISTORICAL HIT RATE \(NOT VOTE SHARE\)/);
  assert.match(source, /const strategyAgreement = calculateWingoConsensusWeightage\(activeDisplayCards, valid\)/);
  assert.match(source, /const cards = normalizedDisplayPool;/, "all strategy analyses must be rendered, including weak and unvalidated entries");
  assert.match(source, /renderWingoConsensusPanel\(activeDisplayCards, valid/);
  assert.match(source, /const activeSignals = activeDisplayCards\.filter/);
  assert.match(source, /all strategy\/market analyses visible/);
  assert.match(source, /\.reverse\(\);\s*\/\/ Analyze the entire append-only archived history/);
  assert.doesNotMatch(source, /\.slice\(-\(tfKey === "1m" \? 1440 : 2880\)\)/);
  assert.match(source, /Always recover the complete append-only Firebase archive for analysis/);
  assert.match(source, /archivedOnFailure = await settleWithin\(\s*fetchWingoArchivedHistory\(tf\)/);


  assert.ok(source.includes("BEST HISTORY PICK: ${winSide || estimatedPicks.size}"));
  assert.ok(source.includes("${formatWingoPct(winningPct)}"));
  assert.ok(source.includes("${winningVotes}/${totalVotes}"));
  assert.ok(source.includes("${liveFeedReady ? \"HISTORICAL EST.\" : \"CACHED EST.\"}"));
  assert.ok(source.includes("Legacy digit-pattern twin removed: it incorrectly inferred BIG/SMALL"));
  assert.doesNotMatch(source, /const digTwin = scanTwin\(nums/);
  assert.doesNotMatch(source, /AI REAL SIGNAL: \\$\{aiRes\.bsLabel\}[^\n]*#\\\$\{aiRes\.digit\}/);
  assert.doesNotMatch(source, /masterRes\.colVotes\)\} · #\\\$\{masterRes\.num\}/);
}

fs.rmSync(tmp, { recursive: true, force: true });

/* Cloud-authoritative Worker ingestion and WingoBot API integration. */
{
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const pwa = fs.readFileSync(path.join(root, "pwa.js"), "utf8");
  assert.match(worker, /data\?\.history/);
  assert.match(worker, /api\.wingobot\.com\/v2\/30-sec-game-history/);
  assert.match(worker, /api\.wingobot\.com\/v2\/1-min-game-history/);
  assert.match(worker, /env\.WINGOBOT_API_KEY/);
  assert.match(worker, /predictions\/sync/);
  assert.match(worker, /predictions\/snapshot/);
  assert.match(worker, /readPredictionSnapshot/);
  assert.match(worker, /function noStoreRequestOptions\(/,
    "Worker fetches must use the portable no-store request wrapper");
  assert.match(worker, /headers\.set\("Cache-Control", "no-cache, no-store"\)/);
  assert.match(worker, /headers\.set\("Pragma", "no-cache"\)/);
  assert.match(worker, /delete requestOptions\.cf/);
  assert.doesNotMatch(worker, /cf\s*:\s*\{/,
    "Cloudflare-specific fetch cache extensions must not be used");
  assert.match(worker, /"Cache-Control": "no-store"/,
    "Every Worker response must prevent storage by intermediaries");
  assert.match(worker, /Access-Control-Allow-Headers.*X-Firebase-ETag.*If-Match/);
  assert.match(worker, /fetchFirebaseReadWithRetry/);
  assert.match(app, /async function fetchWithRetry/);
  assert.match(worker, /Origin not allowed/);
  assert.match(worker, /If-Match/);
  assert.match(worker, /history\/wingo_/,
    "Firebase draw history remains an internal verification ledger, not a UI fallback");
  assert.match(worker, /CLOUD_HISTORY_VERIFIED/);
  assert.match(worker, /market !== "NUMBER"/);
  assert.match(worker, /locked_bs\//);
  assert.match(worker, /incoming\?\.lockedBS/);
  assert.match(worker, /async function syncPredictionLedgerOnce\(/);
  assert.match(worker, /async function syncPredictionLedger\(game, incoming\)[\s\S]*?attempt <= 3[\s\S]*?syncPredictionLedgerOnce\(game, incoming\)/,
    "Concurrent ETag conflicts must retry the complete cloud transaction");


  assert.ok(worker.includes("async function autoPredictAndSettleOnce(game)"));
  assert.ok(worker.includes("retry next cron"), "Scheduled settlement retries ETag conflicts");
  const scheduledRetryStart = worker.indexOf("async function autoPredictAndSettle(game) {");
  const scheduledRetryEnd = worker.indexOf("async function syncPredictionLedgerOnce", scheduledRetryStart);
  assert.notStrictEqual(scheduledRetryStart, -1, "Scheduled settlement retry wrapper missing");
  const scheduledRetrySource = worker.slice(scheduledRetryStart, scheduledRetryEnd);
  assert.match(scheduledRetrySource, /attempt <= 3/);
  assert.match(scheduledRetrySource, /retry next cron/);
  assert.match(scheduledRetrySource, /autoPredictAndSettleOnce/);
  {
    const start = worker.indexOf("async function autoPredictAndSettle(game) {");
    const end = worker.indexOf("async function syncPredictionLedgerOnce", start);
    assert.notStrictEqual(start, -1, "Scheduled settlement retry wrapper missing");
    assert.notStrictEqual(end, -1, "Scheduled settlement retry wrapper boundary missing");
    let attempts = 0;
    const sandbox = {
      setTimeout(callback) { callback(); return 1; },
      Promise, Error, String
    };
    sandbox.autoPredictAndSettleOnce = async () => {
      attempts++;
      if (attempts < 3) throw new Error("Firebase locked ledger changed concurrently; retry next cron");
      return { ok: true, attempts };
    };
    vm.runInNewContext(worker.slice(start, end) +
      ";this.autoPredictAndSettle = autoPredictAndSettle;", sandbox);
    void (async () => {
      const result = await sandbox.autoPredictAndSettle("30s");
      assert.strictEqual(attempts, 3);
      assert.strictEqual(result.ok, true);
    })().catch(error => {
      console.error("Scheduled settlement retry regression failed:", error);
      process.exitCode = 1;
    });
  }

  assert.match(worker, /actualSize/);
  assert.match(worker, /accepted\.status/);
  assert.match(app, /cloudKnownPeriods/);
  assert.match(app, /JSON\.stringify\(\{ locked: cloudCandidates, lockedBS: cloudBsCandidates \}\)/);
  assert.match(app, /snapshot\.bigSmallLocked/);
  assert.match(app, /predictions\/sync\?game=/);
  assert.match(app, /const cloudSyncPromise = syncWingoPredictionCloud\(tf\)/,
    "Live feed must start cloud sync without awaiting it");
  assert.doesNotMatch(app, /const cloudSyncResult = await syncWingoPredictionCloud\(tf\)/,
    "Slow cloud sync must not block live dashboard rendering");

  assert.match(app, /payload && payload\.history/);
  assert.match(app, /cloud sync pending/);
  assert.doesNotMatch(app, /disabled · local only/);
  assert.match(app, /cloudLocked = mergeRows/);
  assert.match(app, /local: false/);
  assert.match(app, /CLOUD AUTHORITATIVE/);
  assert.doesNotMatch(app, /const CLOUD_WRITES_ENABLED = true/);
  // Asset versions must change with dashboard code so clients cannot retain stale JS.
  assert.ok(html.includes("strategy-prediction-history.js?v=20261209-reset1"),
    "Strategy history module must receive a fresh asset version");
  assert.ok(html.includes("app.js?v=20261210-bsexplain1"),
    "Dashboard code must receive a fresh asset version");
  assert.ok(html.includes("pwa.js?v=20261210-bsexplain1"),
    "PWA registration code must receive a fresh asset version");
  assert.ok(pwa.includes("sw.js?v=20261210-bsexplain1"),
    "PWA must register the versioned service worker");
  assert.ok(sw.includes("quantterminal-v44-bsexplain-20261210"),
    "Service worker cache must advance for the reset release");
  assert.match(sw, /fetch\(request, \{ cache: "no-store" \}\)/);
}


/* Worker history route uses Firebase cache only as explicitly stale research fallback. */
{
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.doesNotMatch(worker, /readLastKnownHistory|buildUnavailableHistoryPayload|__wingo_edge_cache/);
  assert.match(worker, /function buildCachedHistoryPayload/);
  assert.ok(worker.includes("readCachedHistoryPayload(game,detail)"));
  assert.ok(worker.includes('"X-Wingo-Feed":"CACHED-STALE"'));
  assert.match(worker, /status:502/);
  assert.match(app, /sourceMeta\.stale === true/);
  assert.match(app, /original feed only · live calls paused/);
  assert.match(app, /latestWingoRecordsByTimeframe\[tf\] = analyticsRecords/);
  assert.match(app, /const retainedHistory = mergeWingoRecords\(\s*archivedOnFailure/);
  assert.doesNotMatch(app, /loadSavedWingoHistory|saveWingoHistory|__fbCache|__wingoStaleUpstreamRecordsByTimeframe/);
}

/* Cached/live history display metrics must use the same newest-first 10-row window. */
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function summarizeWingoHistoryDisplay(");
  const end = source.indexOf("\nfunction renderDashboard(", start);
  assert.ok(start >= 0 && end > start, "Shared Wingo display metrics helper missing");
  const sandbox = { Array, Number, String, Math };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.summarize = summarizeWingoHistoryDisplay;", sandbox);
  const rows = [
    [8, "BIG"], [7, "BIG"], [9, "BIG"], [2, "SMALL"], [8, "BIG"],
    [1, "SMALL"], [8, "BIG"], [4, "SMALL"], [7, "BIG"], [3, "SMALL"],
    [6, "BIG"]
  ].map(([number], index) => ({
    period: String(20261209100000 + 11 - index),
    number
  }));
  const stats = sandbox.summarize(rows);
  assert.strictEqual(stats.recentTen.length, 10);
  assert.strictEqual(stats.big, 6);
  assert.strictEqual(stats.small, 4);
  assert.strictEqual(stats.streakSize, "BIG");
  assert.strictEqual(stats.streakCount, 3);
  assert.strictEqual(stats.numberCounts[8], 3);
  assert.strictEqual(stats.highestFrequency, 3);
  assert.strictEqual(stats.mostFrequentNumbers, "8");
  assert.strictEqual(stats.allNumberCounts.reduce((sum, item) => sum + item.count, 0), 10);
  assert.strictEqual(sandbox.summarize([]).streakCount, 0);
  // Explicit BIG/SMALL labels are authoritative for the binary trend, even
  // when the exact digit would classify to the opposite side.
  const binaryOnly = sandbox.summarize([
    { period: "3", number: 1, size: "BIG" },
    { period: "2", number: 9, size: "SMALL" },
    { period: "1", number: 0, size: "BIG" }
  ]);
  assert.strictEqual(binaryOnly.big, 2);
  assert.strictEqual(binaryOnly.small, 1);
  assert.strictEqual(binaryOnly.streakSize, "BIG");
  assert.strictEqual(binaryOnly.streakCount, 1);
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  assert.match(worker, /size: number >= 5 \? "BIG" : "SMALL"/,
    "Live feed must expose a normalized BIG/SMALL outcome field");
  const sizeStart = source.indexOf("function selectWingoSizePredictionModel(");
  const sizeEnd = source.indexOf("\nfunction getLockedWingoPrediction(", sizeStart);
  assert.ok(sizeStart >= 0 && sizeEnd > sizeStart, "Independent BIG/SMALL model missing");
  const sizeModelSource = source.slice(sizeStart, sizeEnd);
  assert.doesNotMatch(sizeModelSource, /record\.number/,
    "BIG/SMALL model must consume the binary size field, not NUMBER digits");
}


// Historical estimates, crowd consensus shares, colour overlap and offline priors.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = source.indexOf("function estimateWingoHistoricalPicks(");
  const end = source.indexOf("\nfunction __sanitizeCardMetrics(", start);
  assert.ok(start >= 0 && end > start, "Historical estimate and consensus helpers missing");
  const matcherStart = source.indexOf("function colourSignalMatchesNumber(");
  const matcherEnd = source.indexOf("function getWingoColourEventPct", matcherStart);
  assert.ok(matcherStart >= 0 && matcherEnd > matcherStart, "Colour membership helper missing");
  const helperSource = `function colourSignalMatchesNumber(signal, number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n < 0 || n > 9) return false;
    const memberships = n === 0 ? ["RED", "VIOLET"] :
      n === 5 ? ["GREEN", "VIOLET"] : n % 2 === 0 ? ["RED"] : ["GREEN"];
    return String(signal || "").toUpperCase().split("/").map(x => x.trim())
      .some(value => memberships.includes(value));
  }`;
  assert.match(source.slice(matcherStart, matcherEnd), /memberships\.includes\(value\)/);
  const sandbox = { Array, Number, String, Math, BigInt, Map, Set, Object };
  vm.runInNewContext([helperSource, source.slice(start, end),
    "this.estimate = estimateWingoHistoricalPicks; this.consensus = calculateWingoConsensusWeightage; this.colourPct = getWingoColourEventPct; this.colourForNumber = getWingoColourForNumber; this.colourMatches = colourSignalMatchesNumber; this.formatPct = formatWingoPct;"
  ].join(String.fromCharCode(10)), sandbox);
  const records = Array.from({length:120}, (_, i) => ({
    period: String(20261209000000 + i),
    number: [8, 8, 3, 5, 2, 8, 1, 7, 0, 4][i % 10]
  })).reverse();
  const result = sandbox.estimate(records);
  assert.strictEqual(result.sampleSize, 120);
  assert.ok(Number.isInteger(result.number) && result.number >= 0 && result.number <= 9);
  assert.ok(Number.isFinite(result.numberPct) && result.numberPct > 0 && result.numberPct <= 100);
  assert.ok(Number.isFinite(result.sizePct) && result.sizePct >= 0 && result.sizePct <= 100);
  assert.ok(Number.isFinite(result.colourPct) && result.colourPct > 0 && result.colourPct <= 100);
  assert.ok(Math.abs(result.digitPct.reduce((a, b) => a + b, 0) - 100) < 1e-8);
  assert.strictEqual(result.digitPct.length, 10);
  assert.strictEqual(result.topDigits.length, 3);
  assert.ok(Math.abs(sandbox.colourPct("RED/VIOLET", result.digitPct) - [0,2,4,5,6,8].reduce((sum, n) => sum + result.digitPct[n], 0)) < 1e-8,
    "RED/VIOLET event probability must use the union of matching digits, not add overlapping marginals");
  assert.ok(Math.abs(sandbox.colourPct("GREEN/VIOLET", result.digitPct) - [0,1,3,5,7,9].reduce((sum, n) => sum + result.digitPct[n], 0)) < 1e-8,
    "GREEN/VIOLET event probability must use the union of matching digits, not add overlapping marginals");
  assert.strictEqual(sandbox.colourForNumber(0), "RED/VIOLET");
  assert.strictEqual(sandbox.colourForNumber(5), "GREEN/VIOLET");
  assert.strictEqual(sandbox.colourForNumber(8), "RED");
  assert.strictEqual(sandbox.colourForNumber(7), "GREEN");
  assert.strictEqual(sandbox.colourMatches("RED/VIOLET", 0), true);
  assert.strictEqual(sandbox.colourMatches("GREEN/VIOLET", 5), true);
  assert.strictEqual(sandbox.colourMatches("GREEN/VIOLET", 0), true, "Violet overlap must match either 0 or 5");
  assert.strictEqual(sandbox.colourMatches("RED", 5), false);
  assert.strictEqual(sandbox.formatPct(NaN), "50.0%", "invalid percentage must use a labeled neutral fallback");
  assert.strictEqual(sandbox.formatPct(null), "50.0%", "null percentage must not be rendered as 0.0%");
  assert.strictEqual(sandbox.formatPct(""), "50.0%", "empty percentage must not be rendered as 0.0%");
  const empty = sandbox.estimate([]);
  assert.ok(Number.isInteger(empty.number));
  assert.ok(Math.abs(empty.digitPct.reduce((a, b) => a + b, 0) - 100) < 1e-8);
  assert.strictEqual(empty.source, "NEUTRAL PRIOR · NO HISTORY");
  const cards = [];
  for (let i = 0; i < 40; i++) {
    cards.push({ label: "BIG / SMALL", next: i < 25 ? "BIG" : "SMALL" });
    cards.push({ label: "COLOUR", next: i < 20 ? "RED/VIOLET" : "GREEN/VIOLET" });
    cards.push({ label: "NUMBER (0–9)", next: String(i % 10) });
  }
  const crowd = sandbox.consensus(cards, []);
  assert.strictEqual(crowd.bs.counts.BIG, 25);
  assert.strictEqual(crowd.bs.counts.SMALL, 15);
  assert.strictEqual(crowd.bs.total, 40);
  assert.strictEqual(crowd.bs.pct.BIG, 62.5);
  assert.strictEqual(crowd.bs.source, "STRATEGY SHARE");
  assert.strictEqual(crowd.colour.counts.VIOLET, 40, "0/5 overlap must be counted in violet strategy votes");
  assert.strictEqual(crowd.digitTotal, 40);
  assert.ok(crowd.digits.every(item => item.count === 4 && item.pct === 10));
  const sampleShare = sandbox.consensus([], records);
  assert.strictEqual(sampleShare.bs.source, "HISTORICAL SAMPLE SHARE");
  assert.strictEqual(sampleShare.bs.total, 10);
  const priorShare = sandbox.consensus([], []);
  assert.strictEqual(priorShare.bs.source, "PRIOR EST.");
  assert.strictEqual(priorShare.bs.pct.BIG, 50);
  assert.ok(priorShare.digits.every(item => item.pct === 10));
  assert.ok(source.includes("signal.textContent = predictedSize + \" · \" +"));
  assert.ok(source.includes("INDEPENDENT B/S MODEL"), "Signal label must identify the independent BIG/SMALL model");
  assert.ok(source.includes("const predictedColour = getWingoColourForNumber(predictedNumber)"));
  assert.ok(source.includes("RED/VIOLET vs GREEN/VIOLET · HISTORICAL EVENT ESTIMATE"));
  assert.ok(source.includes("colourSignalMatchesNumber(signal, actualNum)"));
  assert.ok(source.includes("ACTIVE MARKET · ${escapeHtml(c.label)}"));
  assert.ok(!source.includes("B/S: ${(bsByName[c.name]?.next)"));
  assert.ok(source.includes("const strategyAgreement = calculateWingoConsensusWeightage(activeDisplayCards, valid)"));
  assert.ok(source.includes("const agreement = strategyAgreement;"));
  assert.ok(source.includes("number.textContent = predictedNumber + \" · \" + formatWingoPct(numberPct)"));
  assert.ok(source.includes("color.textContent = predictedColour + \" · \" + formatWingoPct(colourPct)"));
  assert.ok(source.includes("renderWingoConsensusPanel(activeDisplayCards, valid"));
  assert.ok(source.includes("feedEstimateStatus"));
  assert.ok(source.includes("estimateOnly: true"));
  assert.ok(!source.includes("No number frequency data available"));
  assert.ok(!source.includes("NO SIGNAL · SKIP"));
}

{
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  assert.match(worker, /function buildCachedHistoryPayload/);
  assert.ok(worker.includes("readCachedHistoryPayload(game,detail)"));
  assert.ok(worker.includes('"X-Wingo-Feed":"CACHED-STALE"'));
  assert.match(worker, /status:502/);
  assert.doesNotMatch(worker, /No cached history fallback is used/);
}


// Firebase cache fallback and monotonic snapshot merge behavior.
{
  const vm=require("vm"), source=fs.readFileSync(path.join(root,"wingo-worker.js"),"utf8");
  const ns=source.indexOf("function normalize("), ne=source.indexOf("function getWingoPeriodAgeMs",ns);
  const hs=source.indexOf("function isUpstreamSnapshotMergeable("), he=source.indexOf("async function readCachedHistoryPayload",hs);
  assert.ok(ns>=0&&ne>ns&&hs>=0&&he>hs);
  const sandbox={Array,BigInt,Date,Map,Math,Number,Object,String};
  const ts=source.indexOf("function normalizeWingoTimestamp(");
  assert.ok(ts>=0&&ts<ns,"Worker timestamp normalizer missing from cache test");
  vm.runInNewContext([source.slice(ts,ne),source.slice(hs,he),"this.build=buildCachedHistoryPayload;this.mergeable=isUpstreamSnapshotMergeable"].join(String.fromCharCode(10)),sandbox);
  const cached=sandbox.build("30s",{
    "20261209100000002":{number:"2"},"20261209100000001":{number:"8"}
  },{confirmed:true,lastAdvancedAt:1765248000000},"origin timeout",1765248120000);
  assert.strictEqual(cached.meta.source,"firebase-cache");
  assert.strictEqual(cached.meta.stale,true);
  assert.strictEqual(cached.meta.ageMs,120000);
  assert.strictEqual(cached.meta.signalAllowed,false);
  assert.strictEqual(cached.data.list[0].issueNumber,"20261209100000002");
  assert.strictEqual(cached.meta.returnedRecords,2);
  assert.strictEqual(sandbox.build("1m",null,null,"offline"),null);
  assert.strictEqual(sandbox.mergeable("12",{"11":{number:"1"}}),true);
  assert.strictEqual(sandbox.mergeable("11",{"11":{number:"1"}}),true);
  assert.strictEqual(sandbox.mergeable("10",{"11":{number:"1"}}),false);
}

// Upstream cache busting and freshness validation tests.
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  const start = source.indexOf("function extractRows(");
  const end = source.indexOf("\nfunction buildUpstreamHeaderProfiles", start);
  assert.ok(start >= 0 && end > start, "Worker upstream validation helpers missing");
  const sandbox = { Array, BigInt, Date, Math, Number, Object, String, URL };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.validate = validateWingoPayload; this.cacheBust = buildCacheBustedUrl;",
    sandbox);
  const now = Date.UTC(2026, 11, 9, 0, 0, 0);
  const payload = { data: { list: [
    { issueNumber: "20261208100052572", number: "8" },
    { issueNumber: "20261208100052571", number: "2" }
  ]}};
  const validated = sandbox.validate("30s", payload, now);
  assert.strictEqual(validated.latestPeriod, "20261208100052572");
  assert.strictEqual(validated.records.length, 2);
  assert.strictEqual(validated.stale, true);
  assert.throws(() => sandbox.validate("30s", { data: { list: [] } }, now), /no valid periods/);
  const parsed = new URL(sandbox.cacheBust(
    "https://draw.example/history.json?game=30s&lang=en", 1765248000123, 0.5
  ));
  assert.strictEqual(parsed.searchParams.get("game"), "30s");
  assert.strictEqual(parsed.searchParams.get("lang"), "en");
  assert.strictEqual(parsed.searchParams.get("ts"), "1765248000123");
  assert.strictEqual(parsed.searchParams.get("r"), "5");
  const parsedAgain = new URL(sandbox.cacheBust(
    "https://draw.example/history.json", 1765248000123, 0.75
  ));
  assert.notStrictEqual(parsed.searchParams.get("r"), parsedAgain.searchParams.get("r"),
    "Each upstream attempt must receive a distinct random cache-buster");
  assert.strictEqual(validated.ageMs, null,
    "Opaque WinGo period IDs must not be treated as timestamps");
  assert.strictEqual(validated.ageMinutes, null,
    "Age is supplied only by observed round advancement");
  assert.match(source, /buildCacheBustedUrl\(target\.url, Date\.now\(\)\)/);
  assert.match(source, /const botEndpoint = game === "30s"/);
  assert.match(source, /url: botEndpoint/);
  assert.match(source, /ENDPOINTS\[game\], FALLBACK_ENDPOINTS\[game\]/);
  assert.match(source, /for \(let attempt = 1; attempt <= 3; attempt\+\+\)[\s\S]*?buildCacheBustedUrl\(target\.url, Date\.now\(\)\)/);
  assert.match(source, /"Cache-Control": "no-cache, no-store"/);
  assert.match(source, /"Pragma": "no-cache"/);
  assert.match(source, /cache: "no-store"/);
  assert.doesNotMatch(source, /headers, redirect: "follow", cache: "no-store",\s*cf:\s*\{\s*cacheTtl:\s*0/);
  assert.doesNotMatch(source, /headers: \{ "Accept": "application\/json", "Cache-Control": "no-cache, no-store", "Pragma": "no-cache" \},\s*cf:/);
  assert.match(source, /stale: validation\.stale/);
  assert.match(source, /signalAllowed: !validation\.stale/);
  assert.match(source, /VALID-STALE-UPSTREAM/);
  assert.doesNotMatch(source, /Older Wingo upstream|isUpstreamAtLeastAsNewAsStored/,
    "Firebase history must not veto a newer/original upstream feed");
  assert.match(source, /if \(result\.live === true\)[\s\S]*?autoPredictAndSettle\(game\)[\s\S]*?Upstream payload valid but stale/);
  assert.match(source, /if \(!validation\.stale && typeof autoPredictAndSettle === "function"\)/);
}

/* A valid-but-stale primary must not prevent checking a fresher fallback. */
{
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  assert.match(worker, /let bestStale = null/);
  assert.match(worker, /if \(validation\.stale\)[\s\S]*?bestStale = \{ response, data, validation \}[\s\S]*?break/);
  assert.match(worker, /if \(bestStale\)[\s\S]*?return bestStale/);
  assert.match(worker, /if \(validation\.stale\)[\s\S]*?break;[\s\S]*?return \{ response, data, validation \};/);
}


/* Performance metrics reject empty-to-zero coercion and conflicting duplicate periods. */
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = source.indexOf("function summarizeWingoPerformanceRows(");
  const end = source.indexOf("\nfunction renderWingoPerformanceDashboard", start);
  assert.ok(start >= 0 && end > start, "Strict performance summary helper missing");
  const sandbox = { Array, BigInt, JSON, Map, Number, Set, String };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.summarize = summarizeWingoPerformanceRows;", sandbox);
  const summary = sandbox.summarize([
    { period: "001", market: "NUMBER", signalAllowed: true, number: "", actualNumber: null, status: "MATCH" },
    { period: "2", market: "NUMBER", signalAllowed: true, number: 7, actualNumber: 7, status: "MATCH", top3Numbers: [7, 2, 3], model: "m1" },
    { period: "02", market: "NUMBER", signalAllowed: true, number: 7, actualNumber: 7, status: "MATCH", top3Numbers: [7, 2, 3], model: "m1" },
    { period: "3", market: "NUMBER", signalAllowed: true, number: 1, actualNumber: 2, status: "MISS", top3Numbers: [1, 4, 5], model: "m1" },
    { period: "06", market: "NUMBER", signalAllowed: true, number: 1, actualNumber: 2, status: "MISS", top3Numbers: [1, 2, 3], model: "m1" },
    { period: "6", market: "NUMBER", signalAllowed: true, number: 1, actualNumber: 3, status: "MISS", top3Numbers: [1, 2, 3], model: "m1" },
    { period: "4", market: "NUMBER", signalAllowed: false, number: 5, actualNumber: 5, status: "MATCH", model: "research" },
    { period: "5", market: "NUMBER", signalAllowed: true, number: 9, actualNumber: 9, status: "MISS", model: "bad-status" }
  ]);
  assert.ok(summary.includes("VALIDATED NUMBER LEDGER WIN 1 · LOSS 1"));
  assert.ok(summary.includes("Validated calls: 2"));
  assert.ok(summary.includes("Top-3 PASS 1 · FAIL 1 · 50.0% (2 checked)"));
  assert.ok(summary.includes("RESEARCH ONLY · NOT SIGNAL-APPROVED: 1 settled · WIN 1 · LOSS 0 · 100.0%"));
  assert.ok(summary.includes("Conflicting duplicate periods excluded: 1"));
}

/* A conflicting result for one normalized round must never re-enter the settlement history map. */
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "wingo-worker.js"), "utf8");
  const start = source.indexOf("function workerActualDigit(");
  const end = source.indexOf("\nasync function autoPredictAndSettle", start);
  assert.ok(start >= 0 && end > start, "Worker history-map helpers missing");
  const sandbox = { BigInt, Map, Number, Object, Set, String };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.build = buildWorkerHistoryMap;", sandbox);
  const result = sandbox.build({
    "001": { issueNumber: "001", number: "1" },
    "1": { issueNumber: "1", number: "2" },
    "0001": { issueNumber: "0001", number: "1" },
    "2": { issueNumber: "2", number: "7" },
    "02": { issueNumber: "02", number: "7" }
  });
  assert.strictEqual(result.history.has("1"), false);
  assert.strictEqual(result.conflicts.has("1"), true);
  assert.strictEqual(result.history.get("2"), 7);
}



/* Client must trust the Worker round-advance monitor, never parse opaque period IDs as timestamps. */
{
  const vm = require("vm");
  const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = source.indexOf("function assertFreshWingoClientRecords(");
  const end = source.indexOf("\n\nconst wingoFetchLocks", start);
  assert.ok(start >= 0 && end > start, "Worker-confirmed client freshness validator missing");
  const sandbox = { Array, Number, String, Error };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.assertFresh = assertFreshWingoClientRecords;", sandbox);
  const opaquePeriods = [{ period: "20261208100052814", number: 7 }];
  assert.doesNotThrow(() => sandbox.assertFresh("30s", opaquePeriods, {
    stale: false, live: true, signalAllowed: true,
    freshnessSource: "firebase-period-advance-monitor",
    freshnessStatus: "rounds-advancing", ageMinutes: 0.2
  }));
  assert.throws(() => sandbox.assertFresh("30s", opaquePeriods, {
    stale: true, live: false, signalAllowed: false,
    freshnessSource: "firebase-period-advance-monitor",
    freshnessStatus: "round-not-advancing", ageMinutes: 0.2
  }), /not confirmed|round advancement/i);
  assert.throws(() => sandbox.assertFresh("30s", opaquePeriods, null),
    /metadata missing/i);
  assert.doesNotMatch(source, /getWingoClientPeriodAgeMs/);
}


// Startup restores historical results and settled ledgers even when live feed is stale.
{
  const source = fs.readFileSync("app.js", "utf8");
  assert.match(source, /async function restoreWingoAnalytics\(tf\)/);
  assert.match(source, /Promise\.allSettled\(\[[\s\S]*?fetchWingoArchivedHistory\(tf\)[\s\S]*?syncWingoPredictionCloud\(tf\)/);
  assert.match(source, /restoreWingoAnalytics\("30s"\)/);
  assert.match(source, /restoreWingoAnalytics\("1m"\)/);
  assert.match(source, /item\.market \|\| ""\)\.toUpperCase\(\) !== "BIG_SMALL"/);
}

// Archived Firebase results feed strategy/backtest analytics without becoming live input.
{
  const source = fs.readFileSync("app.js", "utf8");
  assert.match(source, /async function fetchWingoArchivedHistory\(tf\)/);
  assert.match(source, /history\/wingo_" \+ tf \+ "\.json/);
  assert.match(source, /const analyticsRecords = mergeWingoRecords\(archivedRecords, liveRecords\)/);
  assert.match(source, /latestLiveWingoRecordsByTimeframe\[tf\] = liveRecords/);
  assert.match(source, /latestWingoRecordsByTimeframe\[tf\] = analyticsRecords/);
  assert.match(source, /getLockedWingoPrediction\(tf, analyticsRecords, trustedLiveRecords\)/);
  assert.match(source, /const retainedHistory = mergeWingoRecords\(\s*archivedOnFailure/);
}

// Live feed readiness is derived from verified Worker metadata; missing state cannot break dashboard rendering.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function isWingoLiveFeedReady(");
  const end = source.indexOf(String.fromCharCode(10) + "}", start);
  assert.ok(start >= 0 && end > start, "Live feed readiness helper missing");
  const vm = require("vm");
  const sandbox = { Array, Number };
  vm.runInNewContext(source.slice(start, end + 2) + String.fromCharCode(10) + "this.ready = isWingoLiveFeedReady;", sandbox);
  const meta = { stale:false, live:true, signalAllowed:true, freshnessSource:"firebase-period-advance-monitor", freshnessStatus:"rounds-advancing", ageMinutes:0.2, receivedAt:new Date().toISOString() };
  const records = [{ period:"1", number:7 }];
  assert.strictEqual(sandbox.ready("30s", records, meta, { "30s":true }), true);
  assert.strictEqual(sandbox.ready("1m", records, meta, { "1m":true }), true);
  assert.strictEqual(sandbox.ready("30s", [], meta, { "30s":true }), false);
  assert.strictEqual(sandbox.ready("30s", records, { ...meta, stale:true }, { "30s":true }), false);
  assert.strictEqual(sandbox.ready("30s", records, { ...meta, signalAllowed:false }, { "30s":true }), false);
  assert.strictEqual(sandbox.ready("30s", records, { ...meta, ageMinutes:2 }, { "30s":true }), false);
  assert.strictEqual(sandbox.ready("30s", records, { ...meta, ageMinutes:null }, { "30s":true }), false);
  assert.strictEqual(sandbox.ready("30s", records, meta, { "30s":false }), false);
  const dashboard = source.slice(source.indexOf("function renderDashboardNow()"));
  assert.match(dashboard, /const liveFeedReady = isWingoLiveFeedReady/);
  assert.match(source, /LIVE FEED VERIFIED · HISTORICAL ESTIMATE ONLY/);
  assert.match(source, /renderStrategyHistory\(validHistory\)/,
    "Pattern and strategy analysis must use the normalized history used by the dashboard");
  assert.doesNotMatch(source, /renderStrategyHistory\(latestWingoRecordsByTimeframe\[tf\] \|\| validLive\)/,
    "Strategy analysis must not receive a stale empty timeframe array");
  assert.match(source, /NUMBER SETTLED SINCE RESET/);
  assert.match(source, /NO CALL/);
}



// Read-only product surface: no wager controls or stake/strategy prompts remain.
{
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.doesNotMatch(html, /Base stake|Configured next stake|Current strategy|Session settings/);
  assert.doesNotMatch(app, /Stake: ₹|Active call:/);
  assert.match(app, /Analysis estimate:/);
  assert.match(html, /Research-only analysis mode/);
}


// Full-history estimate uses the retained archive and always returns BIG or SMALL.
{
 const vm=require("vm"), source=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
 const start=source.indexOf("function estimateWingoHistoricalPicks(records) {");
 const end=source.indexOf("\nfunction __sanitizeCardMetrics(",start);
 assert.ok(start>=0&&end>start,"Full-history estimate function missing");
 const sandbox={Array,BigInt,Map,Set,Math,Number,Object,String};
 vm.runInNewContext(source.slice(start,end)+"\nthis.estimate=estimateWingoHistoricalPicks;",sandbox);
 const rows=Array.from({length:600},(_,i)=>({period:String(600-i),number:i<300?8:1}));
 const estimate=sandbox.estimate(rows);
 assert.strictEqual(estimate.sampleSize,600);
 assert.ok(["BIG","SMALL"].includes(estimate.size));
 assert.ok(estimate.sizePct>=50&&estimate.sizePct<=100);
 assert.strictEqual(sandbox.estimate([]).size,"BIG");
 assert.strictEqual(sandbox.estimate([]).sizePct,50);
}
// Locked prediction settlements must produce exact PASS/FAIL and keep research estimates separate from live approval.
{
  const vm = require("vm");
  const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
  const start = app.indexOf("function selectWingoSizePredictionModel(");
  const end = app.indexOf("\nwindow.__predHistoryFilter", start);
  assert.ok(start >= 0 && end > start, "Locked prediction function not found");
  const fn = app.slice(start, end);
  const run = actual => {
    const data = { "30s": [{
      period: "261", number: 7, top3Numbers: [7, 8, 9],
      status: "PENDING", signalAllowed: false, market: "NUMBER",
      model: "history-v8-research", createdAt: new Date().toISOString()
    }] };
    const store = new Map([["wingo_locked_predictions_v1", JSON.stringify(data)]]);
    const localStorage = {
      getItem: key => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value))
    };
    const sandbox = {
      Array, BigInt, Date, JSON, Map, Set, Number, String, Math, console,
      localStorage, window: {},
      WINGO_LOCKED_PREDICTIONS_KEY: "wingo_locked_predictions_v1",
      wingoSourceMetaByTimeframe: { "30s": { source: "upstream" } },
      wingoActualNumber: value => Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 9 ? Number(value) : null,
      wingoActualSize: value => Number(value) >= 5 ? "BIG" : "SMALL",
      wingoActualColour: value => Number(value) === 0 ? "RED/VIOLET" : Number(value) === 5 ? "GREEN/VIOLET" : Number(value) % 2 === 0 ? "RED" : "GREEN",
      selectWingoPredictionModel: () => ({
        number: 2, top3: [2, 3, 4], method: "ensemble", tested: 50,
        sizeAccuracy: 55, numberAccuracy: 12, top3Accuracy: 35,
        trainingSizeAccuracy: 52, trainingTestCount: 100, modelStats: {},
        confidence: "UNVERIFIED", confidenceReason: "test", validationScore: 45,
        signalAllowed: false, signalFilterReason: "WAIT: research only"
      })
    };
    vm.runInNewContext(fn + "\nthis.getLocked = getLockedWingoPrediction;", sandbox);
    const history = Array.from({ length: 260 }, (_, i) => ({
      period: String(260 - i), number: (260 - i) % 10
    }));
    return sandbox.getLocked("30s", history, [{ period: "261", number: actual }]);
  };
  const miss = run(3);
  assert.ok(miss.history.some(x => x.period === "261" && x.status === "MISS"),
    "A settled incorrect exact-number prediction must be FAIL/MISS");
  assert.ok(miss.history.some(x => x.period === "262" && x.status === "PENDING" && x.signalAllowed === false),
    "Research-only estimate must still be recorded as pending without signal approval");
  const pass = run(7);
  assert.ok(pass.history.some(x => x.period === "261" && x.status === "MATCH"),
    "A settled correct exact-number prediction must be PASS/MATCH");
  assert.ok(miss.history.some(x => x.period === "262" && x.market === "BIG_SMALL" &&
    x.status === "PENDING" && x.size === "SMALL"),
    "Separate BIG_SMALL pending estimate must be created");
  const bsSeed = { "30s": [
    { period: "261", number: 7, market: "NUMBER", status: "PENDING", signalAllowed: false },
    { period: "261", number: 7, size: "BIG", market: "BIG_SMALL", status: "PENDING",
      signalAllowed: false, model: "size-v1-frequency", createdAt: new Date().toISOString() }
  ] };
  const bsStore = new Map([["wingo_locked_predictions_v1", JSON.stringify(bsSeed)]]);
  const bsSandbox = {
    Array, BigInt, Date, JSON, Map, Set, Number, String, Math, console,
    localStorage: { getItem: k => bsStore.get(k) || null, setItem: (k,v) => bsStore.set(k,String(v)) },
    window: {}, WINGO_LOCKED_PREDICTIONS_KEY: "wingo_locked_predictions_v1",
    wingoSourceMetaByTimeframe: {},
    wingoActualNumber: value => Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 9 ? Number(value) : null,
    wingoActualSize: value => Number(value) >= 5 ? "BIG" : "SMALL",
    wingoActualColour: value => Number(value) === 0 ? "RED/VIOLET" : Number(value) === 5 ? "GREEN/VIOLET" : Number(value) % 2 === 0 ? "RED" : "GREEN",
    selectWingoPredictionModel: () => ({ number: 2, top3: [2,3,4], method: "ensemble",
      tested: 50, sizeAccuracy: 55, numberAccuracy: 12, top3Accuracy: 35,
      trainingSizeAccuracy: 52, trainingTestCount: 100, modelStats: {},
      confidence: "UNVERIFIED", confidenceReason: "test", validationScore: 45,
      signalAllowed: false, signalFilterReason: "research only" })
  };
  vm.runInNewContext(fn + "\nthis.getLocked = getLockedWingoPrediction;", bsSandbox);
  const bsResult = bsSandbox.getLocked("30s",
    Array.from({length:260},(_,i)=>({period:String(260-i),number:(260-i)%10})),
    [{period:"261",number:3}]);
  const settledBs = bsResult.history.find(x => x.period === "261" && x.market === "BIG_SMALL");
  assert.ok(settledBs && ["BIG", "SMALL"].includes(settledBs.size) &&
    settledBs.status === (settledBs.size === "SMALL" ? "MATCH" : "MISS") &&
    settledBs.actualSize === "SMALL" && String(settledBs.model).startsWith("size-v1-"),
    "Independent BIG_SMALL model must settle by size, not exact number");
  assert.match(app, /function selectWingoSizePredictionModel\(records\)/);
  assert.match(app, /selectWingoSizePredictionModel\(valid\)/);
  assert.doesNotMatch(app.slice(app.indexOf("// Separate BIG/SMALL market estimate"), app.indexOf("window.__predHistoryFilter")),
    /selectWingoPredictionModel\(valid\)/);
}
console.log("ALL REGRESSION TESTS PASSED");


// Strategy cards deduplicate by full historical prediction stream and show
// time analysis only when real timestamps span enough days and samples.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /signalSeq/);
  assert.match(source, /c\.signalSeq\.map/);
  assert.match(source, /renderWingoTimeAnalysis\(records, tfKey\)/);
  assert.match(source, /days\.size < 3 \|\| rows\.length < 300/);
  assert.match(source, /Bonferroni-adjusted 99.90% Wilson lower-bound check/);
  assert.match(source, /takeLabel\("BIG \/ SMALL", 40\)/);
  assert.match(source, /takeLabel\("COLOUR", 10\)/);
  assert.match(source, /takeLabel\("NUMBER \(0–9\)", 10\)/);
  assert.match(source, /row\.timestamp \?\? row\.drawTime/);
}


// Real draw timestamps must be explicit, plausible dates or epoch values;
// countdown-like strings and short numeric period fragments are rejected.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function normalizeWingoTimestamp(rawTime)");
  const end = source.indexOf("\nfunction normalizeWingoRecord", start);
  assert.ok(start >= 0 && end > start, "client timestamp normalizer missing");
  const sandbox = { Date, Number, String };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.normalizeWingoTimestamp = normalizeWingoTimestamp;", sandbox);
  assert.strictEqual(sandbox.normalizeWingoTimestamp("30"), null);
  assert.strictEqual(sandbox.normalizeWingoTimestamp("2026"), null);
  assert.strictEqual(sandbox.normalizeWingoTimestamp("00:30"), null);
  assert.strictEqual(sandbox.normalizeWingoTimestamp("2026-12-09T10:30:00Z"),
    Date.parse("2026-12-09T10:30:00Z"));
  assert.strictEqual(sandbox.normalizeWingoTimestamp(1796812200), 1796812200000);
  assert.strictEqual(sandbox.normalizeWingoTimestamp("2001-01-01T00:00:00Z"), null);
  assert.match(source, /const side = bigRate >= 0\.5 \? "BIG" : "SMALL"/);
  assert.match(source, /best\.side/);
  assert.match(source, /either BIG or SMALL/);
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  const workerStart = worker.indexOf("function normalizeWingoTimestamp(rawTime)");
  const workerEnd = worker.indexOf("\nfunction normalize(row)", workerStart);
  assert.ok(workerStart >= 0 && workerEnd > workerStart, "Worker timestamp normalizer missing");
  const workerSandbox = { Date, Number, String };
  vm.runInNewContext(worker.slice(workerStart, workerEnd) +
    "\nthis.normalizeWingoTimestamp = normalizeWingoTimestamp;", workerSandbox);
  assert.strictEqual(workerSandbox.normalizeWingoTimestamp("30"), null);
  assert.strictEqual(workerSandbox.normalizeWingoTimestamp("2026-12-09 10:30:00"),
    Date.parse("2026-12-09 10:30:00"));
  const normalizeStart = source.indexOf("function normalizeWingoRecord(");
  const normalizeEnd = source.indexOf("\nfunction assertFreshWingoClientRecords(", normalizeStart);
  assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart, "client result normalizer missing");
  const clientSandbox = { Date, Number, String, BigInt };
  vm.runInNewContext(source.slice(start, normalizeEnd) +
    "\nthis.normalizeWingoRecord = normalizeWingoRecord;", clientSandbox);
  assert.strictEqual(clientSandbox.normalizeWingoRecord({
    issueNumber: "123", number: "1", size: "BIG"
  }).size, "BIG", "explicit BIG/SMALL live label must be preserved");
}


// B/S summary cards mirror the four Number stats; pending is never presented as a win/loss.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf('const bsStats = document.createElement("div")');
  const end = source.indexOf("stats.appendChild(bsStats);", start);
  assert.ok(start >= 0 && end > start, "B/S four-stat display missing");
  const block = source.slice(start, end);
  assert.match(block, /grid-cols-2 sm:grid-cols-4/);
  assert.match(block, /\["B\/S WIN", bsWins/);
  assert.match(block, /\["B\/S LOSS", bsLosses/);
  assert.match(block, /\["B\/S WIN RATE", bsPercent/);
  assert.match(block, /\["B\/S LOSS RATE", bsLossPercent/);
  assert.doesNotMatch(block, /PENDING|ACCURACY|SETTLED SINCE RESET/);
}

// All market strategy cards require at least 50% and 50 tested samples; no weak fallback.
{
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(source, /const MIN_RATE = \{ "BIG \/ SMALL": 50, "COLOUR": 50, "NUMBER \(0–9\)": 50 \}/);
  const start = source.indexOf("const takeLabel = (label, limit) =>");
  const end = source.indexOf("const activeDisplayCards", start);
  assert.ok(start >= 0 && end > start, "Strategy display gate missing");
  const block = source.slice(start, end);
  assert.match(block, /\(card\.tested \|\| 0\) >= 50/);
  assert.match(block, /return validated\.slice\(0, limit\)/);
  assert.doesNotMatch(block, /validated\.length \? validated : group/);
}


// IndexedDB strategy ledger: signal validation, idempotent save, exact settlement,
// scoreboard windows, CSV escaping, and resolved-only retention.
async function testIndexedDbStrategyHistory() {
  const moduleSource = fs.readFileSync(path.join(root, "strategy-prediction-history.js"), "utf8");
  assert.match(moduleSource, /migrateLegacyFromLocalStorage/,
    "Legacy ledgers must be imported through an explicit, idempotent migration path");
  assert.match(moduleSource, /indexedDB\.open/);
  assert.match(moduleSource, /sourceType: "VERIFIED_LIVE_NEXT_PERIOD"/);
  const fake = (() => {
    const state = { data: new Map(), created: false };
    const clone = value => JSON.parse(JSON.stringify(value));
    const database = {
      objectStoreNames: { contains: name => name === "predictions" && state.created },
      createObjectStore() {
        state.created = true;
        return { createIndex() {} };
      },
      transaction() {
        const tx = { oncomplete: null, onerror: null, onabort: null, error: null,
          _pending: 0, _completeScheduled: false, _completed: false };
        const scheduleComplete = () => {
          if (tx._completeScheduled || tx._completed) return;
          tx._completeScheduled = true;
          setTimeout(() => {
            tx._completeScheduled = false;
            if (tx._pending === 0 && !tx._completed) {
              tx._completed = true;
              if (typeof tx.oncomplete === "function") tx.oncomplete({ target: tx });
            }
          }, 0);
        };
        const request = action => {
          tx._pending++;
          const req = { result: undefined, error: null, onsuccess: null, onerror: null };
          setTimeout(() => {
            try {
              req.result = action();
              if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
            } catch (error) {
              req.error = error;
              tx.error = error;
              if (typeof req.onerror === "function") req.onerror({ target: req });
              if (typeof tx.onerror === "function") tx.onerror({ target: tx });
            } finally {
              tx._pending--;
              scheduleComplete();
            }
          }, 0);
          return req;
        };
        const store = {
          get: key => request(() => state.data.has(key) ? clone(state.data.get(key)) : undefined),
          getAll: () => request(() => [...state.data.values()].map(clone)),
          add: value => request(() => {
            if (state.data.has(value.id)) throw new Error("ConstraintError");
            state.data.set(value.id, clone(value));
            return value.id;
          }),
          put: value => request(() => { state.data.set(value.id, clone(value)); return value.id; }),
          delete: key => request(() => state.data.delete(key)),
          clear: () => request(() => { state.data.clear(); return undefined; })
        };
        tx.objectStore = () => store;
        return tx;
      }
    };
    return {
      state,
      open() {
        const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        setTimeout(() => {
          req.result = database;
          if (!state.created && typeof req.onupgradeneeded === "function") req.onupgradeneeded({ target: req });
          if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
        }, 0);
        return req;
      }
    };
  })();

  const legacyStorage = new Map();
  const sandbox = { indexedDB: fake, console, setTimeout, clearTimeout, Date, Map, Set,
    Number, String, Array, Math, BigInt, Promise, JSON, Blob, URL,
    localStorage: { getItem: key => legacyStorage.has(key) ? legacyStorage.get(key) : null } };
  vm.runInNewContext(moduleSource, sandbox, { filename: "strategy-prediction-history.js" });
  const api = sandbox.WingoStrategyHistory;
  assert.ok(api, "IndexedDB strategy history API must initialize");
  assert.strictEqual(api.canonicalPeriod("000501"), "501");
  assert.strictEqual(api.canonicalPeriod("bad"), "");
  assert.strictEqual(api.normalizeMarket("BIG / SMALL"), "BIG_SMALL");
  assert.strictEqual(api.normalizeMarket("COLOUR"), "COLOUR");
  assert.strictEqual(api.outcomeFor("COLOUR", "VIOLET", 5), true);
  assert.strictEqual(api.outcomeFor("COLOUR", "RED", 5), false);
  assert.strictEqual(api.outcomeFor("NUMBER", "7", 7), true);

  const cards = [
    { name: "Digit Echo", label: "NUMBER (0–9)", next: "7", hasModelPick: true, tested: 80, wins: 48, losses: 32, rate: 60 },
    { name: "Size Trend", label: "BIG / SMALL", next: "BIG", hasModelPick: true, tested: 70, wins: 42, losses: 28, rate: 60 },
    { name: "Colour Cycle", label: "COLOUR", next: "GREEN", hasModelPick: true, tested: 65, wins: 39, losses: 26, rate: 60 },
    { name: "Weak Card", label: "NUMBER (0–9)", next: "4", hasModelPick: true, tested: 49, rate: 90 },
    { name: "Estimate Only", label: "BIG / SMALL", next: "SMALL", hasModelPick: false, estimateOnly: true, tested: 90, rate: 90 }
  ];
  const saved = await api.record("30s", "501", cards);
  assert.strictEqual(saved.saved, 4, "Every real strategy signal is stored, including below-display-threshold samples");
  const duplicate = await api.record("30s", "00501", cards);
  assert.strictEqual(duplicate.saved, 0, "Same timeframe/period/strategy must not duplicate after reload");
  let rows = await api.refresh();
  assert.strictEqual(rows.length, 4, "Saved predictions must reload from IndexedDB");
  assert.ok(rows.every(row => row.status === "PENDING"));

  const settled = await api.settle("30s", [
    { period: "501", number: 7 },
    { period: "00501", number: 7 }
  ]);
  assert.strictEqual(settled.settled, 4, "All strategy predictions must settle on the exact period");
  rows = await api.refresh();
  assert.strictEqual(rows.filter(row => row.status === "HIT").length, 3);
  assert.strictEqual(rows.filter(row => row.status === "MISS").length, 1);
  assert.ok(rows.every(row => row.actualNumber === 7));
  const scoreboard = api.buildScoreboard(rows);
  assert.strictEqual(scoreboard.length, 4);
  assert.ok(scoreboard.every(item => item.total === 1 && item.last20.tested === 1 && item.last50.tested === 1 && item.last100.tested === 1));

  await api.record("30s", "502", [cards[0]]);
  rows = await api.refresh();
  assert.strictEqual(rows.filter(row => row.status === "PENDING").length, 1,
    "New prediction remains pending until exact actual period arrives");
  await api.settle("30s", [{ period: "502", number: 3 }]);
  rows = await api.refresh();
  const missed = rows.find(row => row.period === "502");
  assert.strictEqual(missed.status, "MISS");
  assert.strictEqual(missed.actualNumber, 3);


  // Legacy localStorage/cloud-merged aggregate ledgers are preserved as clearly
  // labelled legacy models, never misrepresented as individual strategy cards.
  legacyStorage.set("wingo_locked_predictions_v1", JSON.stringify({
    "30s": [
      { period: "700", market: "NUMBER", number: 3, model: "markov2", status: "PENDING", createdAt: "2026-12-01T00:00:00.000Z" },
      { period: "701", market: "BIG_SMALL", size: "BIG", model: "bs-momentum", status: "MATCH", actualNumber: 8, createdAt: "2026-12-01T00:01:00.000Z", evaluatedAt: "2026-12-01T00:01:30.000Z" },
      { period: "703", market: "NUMBER", number: 2, model: "conflict-model", status: "PENDING" },
      { period: "703", market: "NUMBER", number: 4, model: "conflict-model", status: "PENDING" }
    ]
  }));
  legacyStorage.set("wingo_performance_history_v1", JSON.stringify([
    { timeframe: "30s", period: "702", market: "NUMBER", number: 9, actualNumber: 8, status: "MISS", model: "frequency" }
  ]));
  const migrated = await api.migrateLegacyFromLocalStorage();
  assert.strictEqual(migrated.imported, 3, "Valid pending and settled legacy rows should migrate; conflicts should not");
  const migrationRows = await api.refresh();
  const legacyRows = migrationRows.filter(row => String(row.sourceType || "").startsWith("LEGACY_"));
  assert.strictEqual(legacyRows.length, 3);
  assert.ok(legacyRows.some(row => row.period === "700" && row.status === "PENDING"));
  assert.ok(legacyRows.some(row => row.period === "701" && row.market === "BIG_SMALL" && row.status === "HIT"));
  assert.ok(legacyRows.some(row => row.period === "702" && row.status === "MISS"));
  assert.ok(legacyRows.every(row => row.strategyName.startsWith("Legacy aggregate")));
  assert.strictEqual((await api.migrateLegacyFromLocalStorage()).imported, 0,
    "Legacy migration must be idempotent");
  assert.ok(!legacyRows.some(row => row.period === "703"),
    "Conflicting legacy predictions must not be imported");


  // A conflicting actual result for one period must not settle any prediction.
  await api.record("30s", "503", [cards[0]]);
  const conflict = await api.settle("30s", [
    { period: "503", number: 2 },
    { period: "00503", number: 3 }
  ]);
  assert.strictEqual(conflict.settled, 0, "Conflicting actuals must be rejected");
  rows = await api.refresh();
  assert.strictEqual(rows.find(row => row.period === "503").status, "PENDING");
  const exact = await api.settle("30s", [{ period: "00503", number: 2 }]);
  assert.strictEqual(exact.settled, 1, "Canonical exact period may settle after conflict is removed");
  rows = await api.refresh();
  assert.strictEqual(rows.find(row => row.period === "503").status, "MISS");

  // The live freshness gate is mandatory for both recording and settlement.
  const beforeUnverified = rows.length;
  await api.process("30s", [{ period: "503", number: 2 }], "504", [cards[0]], false);
  rows = await api.refresh();
  assert.strictEqual(rows.length, beforeUnverified, "Unverified feeds must not create live predictions");
  await api.process("30s", [{ period: "503", number: 2 }], "504", [cards[0]], true);
  rows = await api.refresh();
  assert.ok(rows.some(row => row.period === "504" && row.status === "PENDING"),
    "Verified live period advance should create a next-period prediction");

  const exported = api.csv(rows);
  assert.match(exported, /^timeframe,period,market/);
  assert.match(api.csv([{ ...rows[0], strategyName: 'Name, "quoted"' }]), /"Name, ""quoted"""/);

  // Seed beyond the retention cap; resolved rows trim oldest-first while PENDING survives.
  for (let i = 0; i < 5002; i++) {
    const id = "seed|" + i;
    fake.state.data.set(id, {
      id, timeframe: "1m", period: String(i + 1), strategyId: "seed",
      strategyName: "Seed", market: "NUMBER", predicted: "1", status: "HIT",
      createdAt: new Date(1000 + i).toISOString(), settledAt: new Date(1000 + i).toISOString()
    });
  }
  fake.state.data.set("seed|pending", {
    id: "seed|pending", timeframe: "1m", period: "99999", strategyId: "seed",
    strategyName: "Seed", market: "NUMBER", predicted: "1", status: "PENDING",
    createdAt: new Date().toISOString()
  });
  fake.state.data.set("seed|expired", {
    id: "seed|expired", timeframe: "1m", period: "99998", strategyId: "seed",
    strategyName: "Seed", market: "NUMBER", predicted: "1", status: "EXPIRED",
    createdAt: new Date().toISOString()
  });
  const trimmed = await api.trim();
  assert.strictEqual(trimmed, 2, "Only resolved rows beyond the per-timeframe cap are trimmed");
  assert.strictEqual(fake.state.data.has("seed|pending"), true, "Pending predictions must never be deleted");
  assert.strictEqual(fake.state.data.has("seed|expired"), true, "Expired rows are not HIT/MISS settlements and must not be trimmed");
  assert.strictEqual([...fake.state.data.values()].filter(row => row.timeframe === "1m" && (row.status === "HIT" || row.status === "MISS")).length, 5000);

  // Full session reset must clear the separate IndexedDB strategy ledger.
  assert.strictEqual(typeof api.clear, "function",
    "Strategy history API must expose a reset operation");
  const cleared = await api.clear();
  assert.strictEqual(cleared, true);
  assert.strictEqual((await api.refresh()).length, 0,
    "Reset must remove pending, settled, and expired strategy rows");
  assert.strictEqual(fake.state.data.size, 0,
    "IndexedDB object store must be empty after reset");
}

// App wiring must only create strategy calls from verified live data and must not fabricate old records.
{
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(app, /window\.WingoStrategyHistory\.process\([\s\S]*?liveFeedReady\s*\)/);
  assert.match(app, /async function resetSession\(\)/,
    "Reset must await asynchronous strategy-history cleanup");
  assert.match(app, /await window\.WingoStrategyHistory\.clear\(\)/,
    "Reset must clear IndexedDB strategy history before reload");
  const resetStart = app.indexOf("async function resetSession()");
  const resetEnd = app.indexOf(String.fromCharCode(10) + "function exportState()", resetStart);
  assert.ok(resetStart >= 0 && resetEnd > resetStart, "Reset function boundaries must be testable");
  const resetBlock = app.slice(resetStart, resetEnd);
  assert.ok(resetBlock.includes("WINGO_STATS_RESET_KEY"),
    "Full reset must include the statistics reset marker in its rollback snapshot");
  assert.ok(resetBlock.includes("localStorage.setItem(WINGO_STATS_RESET_KEY, String(Date.now()))"),
    "Full reset must restart the displayed statistics window");
  assert.match(app, /migrateLegacyFromLocalStorage\(\)/);
  assert.match(app, /__wingoStrategyPredictionCandidates = allCards\.filter/);
  assert.doesNotMatch(app, /__wingoStrategyPredictionCandidates = allCards\.filter\([\s\S]{0,300}card\.tested\s*\|\|\s*0\)\s*>=\s*50/);
  assert.match(app, /window\.__wingoStrategyPredictionCandidates\s*=\s*allCards\.filter/);
  const moduleSource = fs.readFileSync(path.join(root, "strategy-prediction-history.js"), "utf8");
  assert.match(moduleSource, /sourceType:\s*"VERIFIED_LIVE_NEXT_PERIOD"/);
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /strategy-prediction-history\.js/);
  assert.match(html, /strategyHistoryExportCsv/);
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(sw, /quantterminal-v44-bsexplain-20261210/);
  assert.match(sw, /strategy-prediction-history\.js/);
}

function testCloudAndBigSmallDisplayRules() {
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.ok(source.includes('["B/S WIN", bsWins'), "B/S stats must start with WIN");
  assert.ok(source.includes('["B/S LOSS", bsLosses'), "B/S stats must include LOSS");
  assert.ok(source.includes('["B/S WIN RATE", bsPercent + "%"'), "B/S stats must include WIN RATE");
  assert.ok(source.includes('["B/S LOSS RATE", bsLossPercent + "%"'), "B/S stats must include LOSS RATE");
  assert.ok(!source.includes('"B/S " + (bsPredictedSize || "—") + " · " + bsLabel'),
    "Active B/S predictions must not display a PENDING badge");
  assert.ok(source.includes('bsLabel === "ACTIVE"'), "Pending B/S predictions should remain visibly identified as active");
  assert.ok(!source.includes('" · PENDING=" + count("PENDING")'),
    "Storage diagnostics should not expose the PENDING label");
  assert.ok(source.includes("const retainedLocked = mergeRows(cloudLocked, locked, false)"),
    "Cloud refresh must retain local-only and pending ledger records");
  assert.ok(source.includes("const retainedPerformance = mergeRows(cloudPerformance, performance, true)"),
    "Cloud refresh must retain locally saved performance rows");
  assert.match(source, /const cloudCandidates = locked[\s\S]*?experimental: item\.experimental === true/,
    "Number prediction sync must forward the experimental flag required by the Worker");
  assert.ok(source.includes('"Cloud sync issue · " + String(error && error.message || error)'),
    "Cloud status must expose the actionable failure reason");
  assert.ok(source.includes("/predictions/snapshot?game="),
    "Browser cloud reads must use the Worker snapshot endpoint, not direct Firebase requests");
  assert.ok(source.includes("async function fetchWithRetry("),
    "Browser cloud requests must retry transient network and server failures");
  assert.ok(source.includes("function syncWingoPredictionCloud(tf)"),
    "Concurrent cloud sync requests must be deduplicated per timeframe");
}


function testLiveFeedFreshness() {
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const start = source.indexOf("function isWingoLiveFeedReady(");
  const end = source.indexOf("\nfunction renderDashboardNow", start);
  assert.notStrictEqual(start, -1, "Live-feed freshness helper missing");
  assert.notStrictEqual(end, -1, "Live-feed freshness helper boundary missing");
  const now = Date.UTC(2026, 11, 10, 0, 0, 0);
  class FixedDate extends Date {
    static now() { return now; }
  }
  const sandbox = { Date: FixedDate, Array, Number, String };
  vm.runInNewContext(source.slice(start, end) +
    "\nthis.isWingoLiveFeedReady = isWingoLiveFeedReady;", sandbox);
  const meta = {
    ageMinutes: 0.1,
    receivedAt: new Date(now - 30000).toISOString(),
    stale: false, live: true, signalAllowed: true,
    freshnessSource: "firebase-period-advance-monitor",
    freshnessStatus: "rounds-advancing"
  };
  const ready = (tf, value = meta) =>
    sandbox.isWingoLiveFeedReady(tf, [{ period: "1", number: 1 }], value, { [tf]: true });
  assert.strictEqual(ready("30s"), true, "A recently received verified 30s feed should be live");
  assert.strictEqual(ready("1m"), true, "A recently received verified 1m feed should be live");
  assert.strictEqual(ready("30s", { ...meta, receivedAt: new Date(now - 91000).toISOString() }), false,
    "A 30s feed must expire after its local freshness window");
  assert.strictEqual(ready("1m", { ...meta, receivedAt: new Date(now - 181000).toISOString() }), false,
    "A 1m feed must expire after its local freshness window");
  assert.strictEqual(ready("30s", { ...meta, receivedAt: "" }), false,
    "A feed without a local receive timestamp must not be live");
  assert.strictEqual(ready("30s", { ...meta, receivedAt: new Date(now + 1000).toISOString() }), false,
    "A future receive timestamp must fail closed");
}

function testWorkerFetchHandler() {
  const worker = fs.readFileSync(path.join(root, "wingo-worker.js"), "utf8");
  assert.match(worker, /export default\s*\{\s*async fetch\(/,
    "Cloudflare Module Worker must expose the required fetch handler");
  assert.doesNotMatch(worker, /export default\s*\{\s*async fetchNoStore\(/,
    "A helper name must not replace the Cloudflare fetch entry point");
  const fast=worker.slice(worker.indexOf('requestUrl.pathname.endsWith("/fast")'),
    worker.indexOf('requestUrl.pathname.endsWith("/predictions/snapshot")'));
  assert.match(fast, /fetchUpstreamWithRetry\(game, env\)/,
    "Fast feed must use the validated upstream and Firebase period-advance monitor");
  assert.match(fast, /live: validation\.live === true && validation\.signalAllowed === true/,
    "Fast feed must not mark non-empty but unconfirmed data as live");
  assert.doesNotMatch(fast, /live: list\.length > 0/,
    "A non-empty payload alone must never bypass freshness verification");
  const deploy=fs.readFileSync(path.join(root,".github/workflows/deploy-worker.yml"),"utf8");
  assert.match(deploy, /base \+ "\/fast\?game=" \+ game/,
    "Worker deployment smoke test must verify the browser fast route for both timeframes");
}

function testPatternMatch() {
  const source = fs.readFileSync(path.join(root, "pattern-match.js"), "utf8");
  const sandbox = { console, Math, Number, String, Array, Map, Set, Object, BigInt };
  vm.runInNewContext(source, sandbox, { filename: "pattern-match.js" });
  const api = sandbox.WingoPatternMatch;
  assert.ok(api, "Pattern match module must initialize");
  const makeRows = numbers => numbers.map((number, index) => ({ period: String(100 + index), number }));
  const exactRows = makeRows([7, 8, 9, 0, 7, 8, 9, 1, 7, 8, 9]);
  const exact = api.analyze(exactRows, "NUMBER", 3);
  assert.strictEqual(exact.status, "OLD");
  assert.strictEqual(exact.exactCount, 2);
  assert.strictEqual(exact.breakdown["0"], 1);
  assert.strictEqual(exact.breakdown["1"], 1);
  assert.strictEqual(exact.sampleSize, 2);
  assert.strictEqual(exact.lowData, true);
  assert.strictEqual(exact.lastOccurrence, "106");

  const fuzzy = api.analyze(makeRows([7, 8, 8, 3, 1, 2, 4, 7, 8, 9]), "NUMBER", 3);
  assert.strictEqual(fuzzy.status, "NEW_WITH_FUZZY");
  assert.strictEqual(fuzzy.exactCount, 0);
  assert.strictEqual(fuzzy.fuzzyCount, 1);
  assert.strictEqual(fuzzy.sampleSize, 1);

  const fresh = api.analyze(makeRows([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), "NUMBER", 3);
  assert.strictEqual(fresh.status, "NEW");
  assert.strictEqual(fresh.exactCount, 0);
  assert.strictEqual(fresh.fuzzyCount, 0);
  assert.strictEqual(fresh.pattern.join(""), "789");

  const lower = api.wilsonLowerBound(10, 10);
  assert.ok(lower > 0.70 && lower < 0.75, "Wilson lower bound should be conservative for 10/10");
  assert.strictEqual(api.wilsonLowerBound(0, 10), 0);

  const conflictRows = [
    { period: "001", number: 1 }, { period: "1", number: 8 },
    { period: "2", number: 2 }, { period: "3", number: 3 }, { period: "4", number: 4 }
  ];
  const conflict = api.analyze(conflictRows, "NUMBER", 3);
  assert.strictEqual(conflict.conflictingPeriods, 1, "Conflicting period duplicates must be excluded");
}

function testStrategyAlgorithms() {
  const source = fs.readFileSync(path.join(root, "strategy-algorithms.js"), "utf8");
  const sandbox = { console, Math, Number, String, Array, Map, Set, Object, Promise };
  vm.runInNewContext(source, sandbox, { filename: "strategy-algorithms.js" });
  const api = sandbox.WingoStrategyAlgorithms;
  assert.ok(api, "Strategy algorithm module must initialize");
  const alternating = Array.from({ length: 80 }, (_, i) => i % 2);
  assert.strictEqual(api.markovOrder(alternating, 2), 0);
  assert.strictEqual(api.variableOrderMarkov(alternating, 5), 0);
  assert.ok([0, 1].includes(api.ppmContext(alternating, 5)));
  assert.ok([0, 1].includes(api.dtwMatch(alternating, 8)));
  assert.ok([0, 1].includes(api.macdSignal(alternating, 12, 26, 9)));
  assert.strictEqual(api.autocorrelationLag(alternating, 1), 0);
  assert.strictEqual(api.periodCycle(
    [1, 0, 1, 0, 1, 0],
    ["100", "101", "102", "103", "104", "105"],
    "106", "parity"
  ), 1);

  const sequence = Array.from({ length: 180 }, (_, i) => ((i * 7 + Math.floor(i / 4)) % 11) > 5 ? 1 : 0);
  for (const name of ["naiveBayesProbability", "decisionStumpProbability",
    "onlinePerceptronProbability", "stackingProbability"]) {
    const predictor = api[name];
    const before = predictor(sequence, 160);
    const after = predictor(sequence.concat([1, 1, 0, 0, 1]), 160);
    assert.ok(Number.isFinite(before) && before >= 0 && before <= 1, name + " must return a probability");
    assert.strictEqual(after, before, name + " must not read future observations");
  }

  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  for (const name of ["Markov 5-Step", "Variable-Order Markov", "PPM Context Model",
    "DTW Sequence Match", "MACD 12/26", "Autocorrelation Lag-1",
    "Period Digit-Sum Cycle", "Period Last-Digit Cycle", "Period Odd/Even Cycle",
    "Walk-Forward Naive Bayes", "Decision Stump", "Online Perceptron",
    "Walk-Forward Stacking Meta-Learner"]) {
    assert.ok(app.includes(name), "Registry should contain " + name);
  }
  assert.match(app, /window\.WingoStrategyRegistry = registryRows/);
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.indexOf("strategy-algorithms.js") < html.indexOf('src="app.js'),
    "Algorithms must load before app.js");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(sw, /strategy-algorithms\.js/);
}

// BIG/SMALL display must use its independent locked market prediction.
{
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(app, /record\.size\s*\|\|\s*""\)\.trim\(\)\.toUpperCase\(\)[\s\S]{0,180}\?\s*String\(record\.size\)/,
    "Normalized history must preserve explicit BIG/SMALL labels");
  assert.match(app, /bigSmallPrediction\?\.size\s*\|\|\s*displayPrediction\.size/,
    "Displayed BIG/SMALL signal must prefer the independent B/S prediction");
  assert.match(app, /market\s*\|\|\s*""\)\.toUpperCase\(\)\s*===\s*"BIG_SMALL"/,
    "B/S prediction must be selected from the BIG_SMALL market ledger");
  assert.match(app, /bigSmallExplain/);
  assert.match(html, /id="bigSmallExplain"/);
  assert.match(html, /<script defer src="https:\/\/cdn\.jsdelivr\.net\/npm\/@tailwindcss\/browser@4(?:\.\d+\.\d+)?"><\/script>/,
    "Tailwind runtime must not block initial HTML parsing");
  assert.match(app, /estimateWingoHistoricalPicks\._cache = new WeakMap\(\)/,
    "Historical estimates should be memoized by immutable history-array identity");
}


function test91WalkForwardAudit() {
  const html = fs.readFileSync(path.join(root, "91.html"), "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "91 page inline prediction engine must exist");
  new vm.Script(match[1], { filename: "91.html" });
  const rs=match[1].indexOf("function reversePrediction("),re=match[1].indexOf("function forecastNext3(",rs);
  assert.ok(rs>=0&&re>rs,"Reverse transform helpers must exist");
  const box={};vm.runInNewContext(match[1].slice(rs,re)+String.fromCharCode(10)+"this.reversePrediction=reversePrediction;this.reverseColourPrediction=reverseColourPrediction;",box);
  const base={call:"SMALL",exact:2,top3:[1,2,3],probs:[.1,.2,.3,.4,.5,.6,.7,.8,.9,1],bsProb:.3,baseBsProb:.3,regimeProb:.4,pattern:{prob:.2},streakModel:{prob:.1},stratList:[{call:0}],topStrat:{call:0}};
  const flipped=box.reversePrediction(base);assert.strictEqual(flipped.call,"BIG");assert.strictEqual(flipped.exact,7);assert.deepStrictEqual(Array.from(flipped.top3),[8,7,6]);assert.strictEqual(flipped.bsProb,.7);assert.deepStrictEqual(Array.from(flipped.probs),base.probs.slice().reverse());
  const colour=box.reverseColourPrediction({base:"RED",red:.8,green:.2,violetCall:false});assert.strictEqual(colour.base,"GREEN");assert.strictEqual(colour.red,.2);assert.strictEqual(colour.violetCall,true);
  assert.match(match[1], /const initialMode=savedModeV2==="local"\?"local":"cloud"/, "91 must default to cloud-backed history so model training does not silently use a tiny device-only sample");
  assert.match(match[1], /localStorage\.setItem\("wingo91_mode_v2",state\.mode\)/, "91 must persist an explicit user-selected history source after migration");
  assert.match(match[1], /const historyReady=state\.mode!=="cloud"\|\|state\.cloudReady\[tf\];/);assert.ok(match[1].includes("const mem=historyReady?updateLearning(rows,bits,learnKey):loadMem(learnKey);"), "91 must not seed cloud self-learning from the small local cache before Firebase history is ready");
  assert.match(match[1], /freshnessStatus:"request-failed",requestError:/, "A failed fast-feed request must clear stale LIVE state and disable signals");
  assert.match(match[1], /m&&m\.stale===false&&m\.live===true&&m\.signalAllowed===true/, "91 must not show LIVE or settle calls unless the Worker explicitly permits signals");
  assert.doesNotMatch(html, /RECENT TOP STRATEGY \(12\/35\)/, "Strategy label must not show a stale hard-coded sample count");
  assert.ok(html.includes('id="sigBS" class="val wait">—</div>'), "Initial B/S placeholder must not imply a WAIT call");
  assert.match(match[1], /function marketRegimeAt\(bits,end\)/, "Self-learning must classify the current market regime using past results only");
  assert.match(match[1], /contextIndices\.push\(j\)/, "Adaptive strategy must collect matching past market regimes");
  assert.match(match[1], /contextBlend=liveLearning&&contextN>=12\?Math\.min\(\.25,contextN\/\(contextN\+36\)\*\.25\):0/, "Same-regime history must be support-gated and shrinkage-weighted");
  assert.match(match[1], /function streakRegimeAt\(bits,end\)/,
    "91 must include a past-only streak continuation model for BIG/SMALL regime changes");
  assert.match(match[1], /streakModel\.weight/,
    "Streak continuation model must be support-gated and softly blended");
  assert.match(html, /Fresh quick-commerce inspired mobile UI refresh/,
    "91 must include the refreshed mobile quick-commerce UI theme");
  assert.match(match[1], /function patternFusionAt\(rows,bits,end\)/,
    "91 must include a multi-family pattern fusion expert");
  assert.match(match[1], /patternRecent.length>=20/,
    "Pattern expert must pass a minimum-sample online reliability gate");
  assert.match(match[1], /const pq=patternFusionAt\(rows,bits,i\)/,
    "Pattern expert outcomes must be learned only after their target settles");
  assert.match(match[1], /pattern:rate\(x=>x.adaptive.pattern.call===/,
    "Pattern expert must be independently measured in walk-forward windows");
  assert.match(match[1], /async function syncForecastCloud\(tf,key,ledger\)/, "91 forecast ledger must sync to Firebase");
  assert.match(match[1], /async function reset91\(\)/, "91 reset must await cloud prediction-ledger deletion");
  assert.match(match[1], /method:"DELETE"/, "91 reset must delete the remote prediction ledger");
  assert.match(match[1], /track\.resetting\|\|track\.resetFailed\|\|track\.busy/, "91 cloud sync must not race or undo a failed remote reset");
  assert.match(match[1], /while\(track\.busy\)await new Promise/, "91 reset must wait for any in-flight cloud write before deletion");
  assert.match(match[1], /Prediction cloud RESET readback not empty/, "91 cloud reset must verify deletion");
  assert.match(match[1], /Prediction cloud PATCH HTTP/, "91 forecast cloud writes must report failed writes");
  assert.match(match[1], /e\.exactHit=e\.exact===act\.number/, "91 settlement must score exact digit separately from B/S");
  assert.ok(match[1].includes('const key=state.tf+"_"+state.mode+(state.reverse?"_reverse":"")'), "RESET 91 must clear the active timeframe, mode and reverse ledger");
  assert.match(match[1], /r40=recent\.slice\(-40\)/, "91 strategy learning must inspect a 40-call loss window");
  assert.match(match[1], /rec\[d\]\/\(end-s20\)\)\*\.60/, "91 digit model must prioritize the latest 20 settled outcomes");
  assert.match(match[1], /baseRegimeWeight=regimeN>=16\?\.28:regimeN>=8\?\.18:0/, "91 B/S model must give the latest 20-round regime a leading blend weight");
  assert.match(match[1], /\.55\*r20/, "91 colour model must prioritize the latest 20 settled outcomes");
  assert.match(match[1], /\.60\*violet20/, "91 violet model must prioritize the latest 20 settled outcomes");
  assert.ok(match[1].includes("violetCall:violet>=.50"), "Violet must require a majority model estimate, not a base-rate threshold near 20%");
  assert.ok(match[1].includes("function settle91(tf,rows,p,liveOk,mem,useLearned=true,reverse=false)"), "Locked forecast generation must support isolated reverse-mode scoring");
  assert.ok(match[1].includes("forecastNext3(rows,rows.map(r=>r.number>=5?1:0),mem||loadMem(tf),useLearned,reverse)"), "Locked forecasts must use the same learner memory, selected model and reverse setting");
  assert.ok(match[1].includes("settle91(mKey,rows,p,liveOk,mem,adaptiveHasEvidence,state.reverse)"), "Render must persist reverse-mode predictions into their own ledger");
  assert.ok(match[1].includes("function reversePrediction(p)"), "Reverse mode must invert exact digit, top-3 and B/S calls");
  assert.ok(match[1].includes("function reverseColourPrediction(p)"), "Reverse mode must invert RED/GREEN and Violet calls");
  assert.match(match[1], /wingo91_reverse_v1/, "Reverse setting must persist across reloads");
  assert.ok(match[1].includes('const learnKey=tf+"_"+state.mode,mKey=learnKey+(state.reverse?"_reverse":"");'), "Reverse and normal ledgers must share the trained model memory");
  assert.match(match[1], /Math\.min\(acc,effective\)-\.50/, "91 must suppress strategies without both recent and current edge");
  assert.match(match[1], /const acc=\.60\*\(\(h12\+3\)\/\(t12\+6\)\)\+\.40\*\(\(h35\+8\.75\)\/\(t35\+17\.5\)\)/,
    "Recent strategy scores must be shrunk toward 50% to reduce small-window overfitting");
  assert.match(match[1], /<td>—<\/td><td>'\+pending\.call\+' · '\+pending\.exact/,
    "Pending forecast rows must not show the predicted digit's colour as an actual result");
  assert.match(match[1], /NO VERIFIED EDGE/,
    "91 must disclose when walk-forward evidence does not validate an edge");
  assert.match(match[1], /win200\.adaptiveBS>win200\.flatBS&&auditEdgeZ>=1\.64/,
    "An edge badge requires both adaptive improvement over flat and a positive significance threshold");
  assert.match(match[1], /const support=Math\.min\(1,r40\.length\/24\)/, "91 must shrink low-sample strategy weights");
  assert.match(match[1], /trailingLosses=0;for\(let j=recent\.length-1;j>=0&&recent\[j\]===0;j--\)trailingLosses\+\+/, "91 must detect consecutive losses for each strategy");
  assert.match(match[1], /support\*streakPenalty/, "91 must rapidly down-weight strategies after consecutive losses");
  assert.match(match[1], /patternStreakPenalty/, "91 must dampen the pattern expert after consecutive misses");
  assert.match(match[1], /streakPressure\/N_STRAT/, "91 must detect collective consecutive-loss pressure across experts");
  assert.match(match[1], /Math\.min\(\.30,baseRegimeWeight\+collectiveLossPressure\*\.18\)/, "91 must softly shift weight toward the recent regime when many experts are cold");
  assert.match(match[1], /const currentTarget=last\?String\(BigInt\(last\.period\)\+1n\):""/, "91 hero must use the locked current target period");
  assert.match(match[1], /textContent=activeP\.exact/, "91 hero digit must match the saved active prediction");
  assert.match(match[1], /textContent=activeP\.call/, "91 hero B/S must match the saved active prediction");
  assert.match(match[1], /Active locked call: <b>"\+activeP\.call\+"<\/b>, Exact <b>"\+activeP\.exact\+"<\/b> \(Top-3: "\+activeP\.top3\.join\(","\)\+"\)\./, "Why This Prediction must describe the same locked active call shown in the hero and forecast table");
  assert.match(match[1], /function forecastNext3\(rows,bits,mem,useLearned=true,reverse=false\)/, "91 forecasts must use the selected adaptive or flat model consistently");
  assert.match(match[1], /adaptiveHasEvidence=Boolean\(win200&&win200\.n>=40&&win200\.adaptiveBS>=win200\.flatBS\)/, "Live adaptive learning must be gated by past-only walk-forward performance against the flat baseline");
  assert.match(match[1], /forecastNext3\(rows,bits,mem,adaptiveHasEvidence,state\.reverse\)/, "All three forecast horizons must use the same evidence-gated model as the active call");
  assert.match(match[1], /Selected model: "\+\(adaptiveHasEvidence\?"ADAPTIVE":"FLAT BASELINE \(adaptive below baseline\)"\)/, "The UI must disclose when the flat baseline is selected");
  assert.match(match[1], /const raw=predictAt\(simRows,simBits,simRows\.length,mem,useLearned\),q=reverse\?reversePrediction\(raw\):raw/, "Every forecast horizon must use the same evidence-selected model as the live call");
  assert.match(match[1], /function settle91\(tf,rows,p,liveOk,mem,useLearned=true,reverse=false\)/, "Saved forecast ledger must accept the selected model");
  assert.match(match[1], /forecastNext3\(rows,rows\.map\(r=>r\.number>=5\?1:0\),mem\|\|loadMem\(tf\),useLearned,reverse\)/, "Saved forecasts must use the same evidence-selected model as the live forecasts");
  assert.match(match[1], /settle91\(mKey,rows,p,liveOk,mem,adaptiveHasEvidence,state\.reverse\)/, "Settlement must persist forecasts using the active model selection");
  assert.match(match[1], /const ledger=settle91\(mKey,rows,p,liveOk,mem,adaptiveHasEvidence\);[\s\S]{0,220}const entry=ledger\[period\],shown=entry\|\|fc/, "Forecast table must render from the same locked ledger, learner memory and selected model as the active prediction");
  assert.match(match[1], /forecasts\.forEach\(\(fc,index\)=>\{const target=String\(BigInt\(rows\[rows\.length-1\]\.period\)\+BigInt\(index\+1\)\)/, "Each forecast horizon must be saved against its own target period");
  assert.match(html, /id="next3Rows"/, "91 must display the upcoming three period forecasts");
  assert.match(match[1], /function buildWalkForwardAudit\(rows,bits,limit=200\)/,
    "91 must expose a dedicated bounded walk-forward audit");
  assert.match(match[1], /warmStart=Math\.max\(5,start-200\)/,
    "Audit warmup must be bounded for mobile performance");
  assert.match(match[1], /predictAt\(rows,bits,i,mem,false,callCache\)/);
  assert.match(match[1], /predictAt\(rows,bits,i,mem,true,callCache\)/,
    "Flat and adaptive models must be compared using the same past-only target window");
  assert.match(match[1], /const liveLearning=useLearned\|\|end===rows\.length;/,
    "Walk-forward adaptive predictions must activate learned weights from prior settled outcomes, while flat predictions remain unlearned");
  assert.match(match[1], /predictColourAt\(rows,i\)/,
    "Colour audit must predict before reading the target result");
  assert.match(match[1], /actualBit:bits\[i\]/,
    "Strategy hit scoring must compare each call to its target outcome");
  assert.match(match[1], /auditWindowRows/);
  assert.match(match[1], /auditStrategyRows/);
  assert.match(match[1], /if\(!map\.has\(kp\)\)map\.set\(kp,/,
    "Duplicate period rows must be collapsed before prediction");
  assert.match(match[1], /if\(!map\[nextP\]\)map\[nextP\]=/,
    "Only one pending prediction may be recorded per target period");
}

function test91StreakRegimeNoFutureLeak() {
  const html=fs.readFileSync(path.join(root,"91.html"),"utf8");
  const inline=html.match(/<script>([\s\S]*?)<\/script>/);
  const start=inline[1].indexOf("function streakRegimeAt(");
  const end=inline[1].indexOf("\nfunction predictAt(",start);
  assert.ok(start>=0&&end>start,"Streak regime helper boundaries must exist");
  const sandbox={Math};
  vm.runInNewContext(inline[1].slice(start,end)+"\nthis.streakRegimeAt=streakRegimeAt;",sandbox);
  const bits=Array.from({length:240},(_,i)=>i%11<6?1:0);
  bits.splice(210,4,1,1,1,1);
  const first=sandbox.streakRegimeAt(bits,214);
  const changed=bits.slice();for(let i=214;i<changed.length;i++)changed[i]=1-changed[i];
  const second=sandbox.streakRegimeAt(changed,214);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(first)),JSON.parse(JSON.stringify(second)),
    "Streak model must not inspect future results");
  assert.ok(first.run>=2&&first.weight>=0&&first.weight<=.30);
  const reversalBits=[];
  for(let i=0;i<24;i++)reversalBits.push(0,0,0,1);
  reversalBits.push(0,0,0);
  const anti=sandbox.streakRegimeAt(reversalBits,reversalBits.length);
  assert.ok(anti.samples>=12&&anti.prob>.80&&anti.weight>.18,
    "Repeated historical reversals after the same SMALL streak must activate the stronger anti-streak expert");
  const followBits=[];
  for(let i=0;i<24;i++)followBits.push(1,1,1,1);
  followBits.push(1,1,1);
  const follow=sandbox.streakRegimeAt(followBits,followBits.length);
  assert.ok(follow.prob>.80&&follow.weight<=.18,
    "The stronger anti-streak weight must not activate when matched history supports continuation");
}

function test91ColourModelNoFutureLeak() {
  const html=fs.readFileSync(path.join(root,"91.html"),"utf8");
  const inline=html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline,"91 inline engine must exist");
  const start=inline[1].indexOf("function predictColourAt(");
  const end=inline[1].indexOf("\nfunction settleColour91(",start);
  assert.ok(start>=0&&end>start,"Colour model helper boundaries must exist");
  const sandbox={Math,
    baseColorOf:n=>n===0||n%2===0?"RED":"GREEN",
    isVioletOf:n=>n===0||n===5,
    colorOf:n=>n===0?"RED/VIOLET":n===5?"GREEN/VIOLET":n%2===0?"RED":"GREEN",
    sizeOf:n=>n>=5?"BIG":"SMALL"
  };
  vm.runInNewContext(inline[1].slice(start,end)+"\nthis.predictColourAt=predictColourAt;",sandbox);
  const nonViolet=Array.from({length:240},(_,i)=>({period:String(i+1),number:1}));
  const noViolet=sandbox.predictColourAt(nonViolet,nonViolet.length);
  assert.strictEqual(noViolet.violetCall,false,"A low Violet base rate must not trigger a Violet prediction");
  const violet=Array.from({length:240},(_,i)=>({period:String(i+1),number:i%2?5:0}));
  const highViolet=sandbox.predictColourAt(violet,violet.length);
  assert.strictEqual(highViolet.violetCall,true,"A strong Violet estimate should remain eligible for a Violet prediction");
  const cutoff=180;
  const changed=nonViolet.map((x,i)=>i<cutoff?x:{period:x.period,number:0});
  const before=sandbox.predictColourAt(nonViolet,cutoff);
  const after=sandbox.predictColourAt(changed,cutoff);
  assert.strictEqual(before.violet,after.violet,"Colour prediction must not inspect future results");
  assert.strictEqual(before.red,after.red,"RED/GREEN prediction must not inspect future results");
}

function test91PredictionModelNoFutureLeak() {
  const html=fs.readFileSync(path.join(root,"91.html"),"utf8");
  const inline=html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline,"91 inline engine must exist");
  const patternStart=inline[1].indexOf("function patternFusionAt(");
  const patternEnd=inline[1].indexOf("\nfunction emptyMem()",patternStart);
  const modelStart=inline[1].indexOf("function streakRegimeAt(");
  const modelEnd=inline[1].indexOf("\nfunction forecastNext3(",modelStart);
  assert.ok(patternStart>=0&&patternEnd>patternStart&&modelStart>=0&&modelEnd>modelStart,
    "Pattern and B/S model helper boundaries must exist");
  const n=60,sandbox={Math,N_STRAT:n,STRATS:Array.from({length:n},(_,i)=>"strategy-"+i),
    sizeOf:x=>x>=5?"BIG":"SMALL",
    stratCallAt:(rows,bits,i,id)=>((rows[i-1].number+id*3+i%5)%10)>=5?1:0
  };
  vm.runInNewContext(inline[1].slice(patternStart,patternEnd)+"\n"+
    inline[1].slice(modelStart,modelEnd)+"\nthis.predictAt=predictAt;",sandbox);
  const rows=Array.from({length:320},(_,i)=>({period:String(i+1),number:(i*7+Math.floor(i/9)*3)%10}));
  const bits=rows.map(x=>x.number>=5?1:0),mem={
    hits:Array(n).fill(24),misses:Array(n).fill(16),
    recent:Array.from({length:n},(_,id)=>Array.from({length:40},(_,i)=>(i+id)%5?1:0)),
    patternHits:28,patternMisses:22,patternRecent:Array.from({length:50},(_,i)=>i%4?1:0)
  };
  const cutoff=270,first=sandbox.predictAt(rows,bits,cutoff,mem,true);
  const changed=rows.map((x,i)=>i<cutoff?x:{period:x.period,number:(x.number+5)%10});
  const second=sandbox.predictAt(changed,changed.map(x=>x.number>=5?1:0),cutoff,mem,true);
  const pick=q=>({call:q.call,exact:q.exact,top3:q.top3,bsProb:q.bsProb,patternProb:q.pattern.prob,
    patternSamples:q.pattern.samples,experts:q.ensemble.activeExperts});
  assert.deepStrictEqual(JSON.parse(JSON.stringify(pick(first))),JSON.parse(JSON.stringify(pick(second))),
    "Full B/S, digit and pattern ensemble must not inspect outcomes after its target cutoff");
}

function test91PatternFusionNoFutureLeak() {
  const html = fs.readFileSync(path.join(root, "91.html"), "utf8");
  const inline = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline, "91 inline engine must exist");
  const start = inline[1].indexOf("function patternFusionAt(");
  const end = inline[1].indexOf("\nfunction emptyMem()", start);
  assert.ok(start >= 0 && end > start, "Pattern Fusion helper boundaries must exist");
  const sandbox = { Math };
  vm.runInNewContext(inline[1].slice(start, end) +
    "\nthis.patternFusionAt = patternFusionAt;", sandbox);
  const rows = Array.from({ length: 500 }, (_, i) => ({
    period: String(i + 1), number: (i * 7 + Math.floor(i / 11) * 3) % 10
  }));
  const bits = rows.map(x => x.number >= 5 ? 1 : 0);
  const cutoff = 420;
  const first = sandbox.patternFusionAt(rows, bits, cutoff);
  const futureRows = rows.map((x, i) => i < cutoff ? x : {
    period: x.period, number: (x.number + 5) % 10
  });
  const futureBits = futureRows.map(x => x.number >= 5 ? 1 : 0);
  const afterFutureChange = sandbox.patternFusionAt(futureRows, futureBits, cutoff);
  assert.strictEqual(first.prob, afterFutureChange.prob,
    "Pattern Fusion prediction must not change when future results are altered");
  assert.strictEqual(first.samples, afterFutureChange.samples,
    "Pattern Fusion support must not read future samples");
  assert.ok(first.prob >= 0 && first.prob <= 1,
    "Pattern Fusion score must remain within probability bounds");
  assert.ok(first.samples > 0,
    "Synthetic history should exercise pattern matches");
}

testIndexedDbStrategyHistory().then(() => {
  testLiveFeedFreshness();
  testStrategyAlgorithms();
  testPatternMatch();
  testCloudAndBigSmallDisplayRules();
  testWorkerFetchHandler();
  test91WalkForwardAudit();
  test91PredictionModelNoFutureLeak();
  test91PatternFusionNoFutureLeak();
  test91StreakRegimeNoFutureLeak();
  test91ColourModelNoFutureLeak();
  console.log("IndexedDB strategy history regression tests passed.");
  console.log("Strategy algorithm, pattern match, cloud retention, B/S UI and 91 walk-forward audit tests passed.");
}).catch(error => {
  console.error("IndexedDB strategy history regression failed:", error);
  process.exitCode = 1;
});
