const { execFileSync } = require("child_process"); const fs = require("fs"); const assert = require("assert");
function run(rules, keys) {
  fs.writeFileSync("/tmp/fx2/cur.json", typeof rules === "string" ? rules : JSON.stringify(rules));
  fs.writeFileSync("/tmp/fx2/keys.json", JSON.stringify(keys));
  const out = execFileSync("node", ["tools/merge.js", "cur.json", "keys.json", "new.json"], { cwd: "/tmp/fx2" }).toString();
  return { out, rules: JSON.parse(fs.readFileSync("/tmp/fx2/new.json")).rules };
}
const K = { users: true, admin_controls: true, "universal-game-analyzer": true, admin_settings: true, keys: true };

// 1 open test-mode: others keep read/write true, root grant removed, UG locked
let r = run({ rules: { ".read": true, ".write": true } }, K).rules;
assert.equal(r[".read"], undefined); assert.equal(r[".write"], undefined);
for (const k of ["users", "admin_controls", "admin_settings", "keys"]) { assert.equal(r[k][".read"], true); assert.equal(r[k][".write"], true); }
const ug = r["universal-game-analyzer"];
assert.equal(ug[".read"], false); assert.equal(ug[".write"], false); assert.equal(ug.history[".read"], true);

// 2 expiring test mode expression is copied as-is
r = run({ rules: { ".read": "now < 1999999999999", ".write": "now < 1999999999999" } }, K).rules;
assert.equal(r.keys[".write"], "now < 1999999999999");

// 3 granular rules, no root grant: other nodes untouched, only UG added
const gran = { rules: { users: { ".read": "auth != null", ".write": "auth != null" }, keys: { ".read": false, ".write": false } } };
r = run(gran, K).rules;
assert.deepEqual(r.users, gran.rules.users); assert.deepEqual(r.keys, gran.rules.keys);
assert.equal(r.admin_controls, undefined); assert.equal(r["universal-game-analyzer"].history[".read"], true);

// 4 existing UG subtree with nested write grants gets sanitized, keeps .indexOn
r = run({ rules: { ".read": true, "universal-game-analyzer": { ".write": true, history: { "$g": { ".write": true, ".indexOn": ["period"] } } } } }, K).rules;
const u = r["universal-game-analyzer"];
assert.equal(u[".write"], false); assert.equal(u.history.$g[".write"], undefined); assert.deepEqual(u.history.$g[".indexOn"], ["period"]);

// 5 rules with comments parse
r = run('{\n // test mode\n "rules": { ".read": true, /* x */ ".write": true }\n}', K).rules;
assert.equal(r.users[".write"], true);

// 6 child with own rule but no .write inherits root write explicitly
r = run({ rules: { ".read": true, ".write": true, users: { ".read": false } } }, K).rules;
assert.equal(r.users[".read"], false); assert.equal(r.users[".write"], true);

// 7 garbage -> exit code 2
fs.writeFileSync("/tmp/fx2/cur.json", "not json"); fs.writeFileSync("/tmp/fx2/keys.json", "{}");
let code = 0; try { execFileSync("node", ["tools/merge.js", "cur.json", "keys.json", "new.json"], { cwd: "/tmp/fx2", stdio: "pipe" }); } catch (e) { code = e.status; }
assert.equal(code, 2);
console.log("MERGE TESTS PASSED");
