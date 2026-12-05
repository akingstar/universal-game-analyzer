const fs = require("fs");
const file = process.argv[2];
if (!file) process.exit(1);

let s = fs.readFileSync(file, "utf8");
const original = s;
const log = [];

function once(oldText, newText, label, alreadyText) {
    const count = s.split(oldText).length - 1;
    if (count === 1) {
        s = s.replace(oldText, newText);
        log.push(label + ": patched");
    } else if (count === 0 && alreadyText && s.includes(alreadyText)) {
        log.push(label + ": already patched");
    } else {
        console.error("PATCH ABORTED:", label, "expected one match, found", count);
        process.exit(2);
    }
}

once(
    "const CLOUD_WRITES_ENABLED = true;",
    "const CLOUD_WRITES_ENABLED = false;",
    "cloud writes disabled",
    "const CLOUD_WRITES_ENABLED = false;"
);

once(
    "async function syncWingoPredictionCloud(tf) {\n    if (!CLOUD_WRITES_ENABLED) return { ok: true, local: true, timeframe: tf };",
    "async function syncWingoPredictionCloud(tf) {",
    "prediction cloud reads preserved",
    "async function syncWingoPredictionCloud(tf) {\n    if (![\"30s\", \"1m\"].includes(tf))"
);

once(
    "const patchNewRows = async (path, rows, immutable = false) => {\n        const existing = await readRemote(path);",
    "const patchNewRows = async (path, rows, immutable = false) => {\n        if (!CLOUD_WRITES_ENABLED) return 0;\n        const existing = await readRemote(path);",
    "prediction PATCH writes guarded",
    "const patchNewRows = async (path, rows, immutable = false) => {\n        if (!CLOUD_WRITES_ENABLED) return 0;"
);

once(
    "const pruneRemoteLocked = async (path, keepRows) => {\n        const response = await fetch(root + path + \".json\", {",
    "const pruneRemoteLocked = async (path, keepRows) => {\n        if (!CLOUD_WRITES_ENABLED) return 0;\n        const response = await fetch(root + path + \".json\", {",
    "prediction cleanup writes guarded",
    "const pruneRemoteLocked = async (path, keepRows) => {\n        if (!CLOUD_WRITES_ENABLED) return 0;"
);

once(
    "            local: false,\n            timeframe: tf,",
    "            local: !CLOUD_WRITES_ENABLED,\n            timeframe: tf,",
    "local-only sync status",
    "            local: !CLOUD_WRITES_ENABLED,\n            timeframe: tf,"
);

if (!/async function saveWingoHistory\(tf, records\)\s*\{\s*if\s*\(!CLOUD_WRITES_ENABLED\) return;/.test(s)) {
    console.error("PATCH ABORTED: history save guard missing");
    process.exit(3);
}

if (s !== original) fs.writeFileSync(file, s);
console.log(log.join("\n"));
