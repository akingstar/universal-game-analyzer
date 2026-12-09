const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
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
console.log("ALL REGRESSION TESTS PASSED");
fs.rmSync(tmp, { recursive: true, force: true });
