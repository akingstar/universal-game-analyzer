const fs = require("fs");
const [, , curPath, keysPath, outPath] = process.argv;
const UG = "universal-game-analyzer";

if (!curPath || !keysPath || !outPath) {
  console.error("Usage: node tools/merge.js current.json keys.json output.json");
  process.exit(1);
}

function stripComments(s) {
  let out = "", quoted = false, escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (quoted) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true; out += c;
    } else if (c === "/" && n === "/") {
      while (i < s.length && s[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

const isObj = x => x !== null && typeof x === "object" && !Array.isArray(x);

function readJson(file, label, comments) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return JSON.parse(comments ? stripComments(raw) : raw);
  } catch (e) {
    console.error(label + ": " + e.message);
    process.exit(2);
  }
}

const current = readJson(curPath, "Rules parse error", true);
const keys = readJson(keysPath, "Keys parse error", false);

if (!isObj(current) || !isObj(current.rules) || !isObj(keys)) {
  console.error("Invalid rules/keys structure");
  process.exit(3);
}

const rules = current.rules;
const rootRead = rules[".read"];
const rootWrite = rules[".write"];

if (rootRead !== undefined || rootWrite !== undefined) {
  const names = new Set([
    ...Object.keys(keys),
    ...Object.keys(rules).filter(k => !k.startsWith("."))
  ]);
  names.delete(UG);

  for (const name of names) {
    const node = isObj(rules[name]) ? rules[name] : {};
    if (rootRead !== undefined && node[".read"] === undefined) node[".read"] = rootRead;
    if (rootWrite !== undefined && node[".write"] === undefined) node[".write"] = rootWrite;
    rules[name] = node;
  }
  delete rules[".read"];
  delete rules[".write"];
}

function removeReadWrite(node) {
  if (!isObj(node)) return;
  delete node[".read"];
  delete node[".write"];
  for (const k of Object.keys(node)) {
    if (!k.startsWith(".")) removeReadWrite(node[k]);
  }
}

const ug = isObj(rules[UG]) ? rules[UG] : {};
removeReadWrite(ug);

// Important: RTDB permissions cascade downward.
// Parent .read=false would also deny history, even if history says true.
ug.history = isObj(ug.history) ? ug.history : {};
ug.history[".read"] = true;
rules[UG] = ug;

fs.writeFileSync(outPath, JSON.stringify({ rules }, null, 2) + "\n");
console.log("RULES MERGE PASSED");
console.log("Other app root permissions migrated/preserved.");
console.log("UG parent has no read/write grant; history is public read-only.");
