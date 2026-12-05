from pathlib import Path
from datetime import datetime
import shutil

p = Path("tools/test.js")
s = p.read_text(encoding="utf-8")
anchor = 'console.log("ALL REGRESSION TESTS PASSED");'

if anchor not in s:
    raise SystemExit("ABORT: test runner anchor missing")

if "MASTER ENSEMBLE DEDICATED TESTS" in s:
    raise SystemExit("ABORT: master tests already exist")

test_block = r'''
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
}
'''

backup = Path("tools/test.js.bak_master_tests_" +
              datetime.now().strftime("%Y%m%d_%H%M%S"))
shutil.copy2(p, backup)
p.write_text(s.replace(anchor, test_block + "\n" + anchor), encoding="utf-8")

print("MASTER ENSEMBLE TESTS ADDED")
print("Backup:", backup)
