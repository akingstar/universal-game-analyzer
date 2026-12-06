const fs = require("fs");
const vm = require("vm");

const src = fs.readFileSync("app.js", "utf8");
const start = src.indexOf("function renderStrategyHistory(records, baseBet) {");
const end = src.indexOf("\n}\n\nlet __rdPending", start);
const anchor = '    const bsAll = makeCards("BIG / SMALL", sizeSequence);';

if (start < 0 || end < 0 || !src.includes(anchor)) {
  throw new Error("Strategy section not found");
}

const fn = src.slice(start, end + 2).replace(anchor, `
    globalThis.__auditConfigs = configs;
    return;
${anchor}`);

const ctx = {
  console,
  document: { getElementById: () => ({ innerHTML: "" }) },
  window: { __strategyHtmlCache: {}, __strategyMetaCache: {} },
  globalState: { activeTimeframe: "30s" },
  makeStrategyHistoryCacheKey: () => "audit"
};

vm.createContext(ctx);
vm.runInContext(fn, ctx, { timeout: 10000 });
ctx.renderStrategyHistory([], 10);

const configs = ctx.__auditConfigs;
if (!Array.isArray(configs)) throw new Error("Runtime configs unavailable");

const names = configs.map(x => x?.[0]);
const unique = new Set(names);
const invalid = configs.filter(x =>
  !Array.isArray(x) || typeof x[0] !== "string" ||
  typeof x[1] !== "function"
);
const duplicates = names.filter((n, i) => names.indexOf(n) !== i);

console.log("Runtime strategies:", configs.length);
console.log("Unique names:", unique.size);
console.log("Duplicates:", duplicates);
console.log("Invalid entries:", invalid.length);

if (configs.length !== 208 || unique.size !== configs.length ||
    invalid.length || duplicates.length) {
  process.exit(1);
}

console.log("PASS: All 208 runtime strategy configurations verified.");
