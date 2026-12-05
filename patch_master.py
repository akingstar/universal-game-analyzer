from pathlib import Path
from datetime import datetime
import shutil

p = Path("app.js")
s = p.read_text(encoding="utf-8")

start = s.find("function computeMasterCompressed(")
end = s.find("\nfunction renderAiSignalBanner(", start)

if start < 0 or end < 0:
    raise SystemExit("ABORT: function boundaries not found")

old = s[start:end]
if ("const scoreInRegime = (list) =>" not in old
        or "const matchedNum = Object.keys(numVotes)" not in old):
    raise SystemExit("ABORT: function mismatch; no changes made")

new = r'''function computeMasterCompressed(bsAll, colAll, numAll, sequence) {
    if (!sequence || sequence.length < 30 || !bsAll || !bsAll.length) return null;

    const last = sequence[sequence.length - 1];
    let curStreak = 0;
    for (let i = sequence.length - 1; i >= 0 && sequence[i] === last; i--) curStreak++;
    const isTrending = curStreak >= 2;

    const scoreModels = (list, baseline, regimeSequence = null) => {
        const scores = Object.create(null);
        const counts = Object.create(null);
        let eligibleModels = 0;

        for (const c of (list || [])) {
            if (c.next == null || c.next === "WAIT" || c.next === "—") continue;

            const pSeq = Array.isArray(c.passSeq) ? c.passSeq : [];
            const offset = regimeSequence ? regimeSequence.length - pSeq.length : 0;
            const from = Math.max(0, pSeq.length - 120);
            let wins = 0, tested = 0, regimeWins = 0, regimeTested = 0;

            for (let k = from; k < pSeq.length; k++) {
                if (typeof pSeq[k] !== "boolean") continue;
                const weight = Math.pow(0.985, pSeq.length - 1 - k);
                tested += weight;
                if (pSeq[k]) wins += weight;

                if (regimeSequence) {
                    const idx = offset + k;
                    if (idx >= 2 && idx < regimeSequence.length) {
                        const wasTrending =
                            regimeSequence[idx - 1] === regimeSequence[idx - 2];
                        if (wasTrending === isTrending) {
                            regimeTested += weight;
                            if (pSeq[k]) regimeWins += weight;
                        }
                    }
                }
            }

            if (regimeSequence && regimeTested >= 10) {
                tested = regimeTested;
                wins = regimeWins;
            }
            if (tested < 12) continue;

            const posterior = (wins + baseline * 12) / (tested + 12);
            if (posterior <= baseline + 0.005) continue;

            eligibleModels++;
            const edgeWeight = (posterior - baseline) * 100;
            scores[c.next] = (scores[c.next] || 0) + edgeWeight;
            counts[c.next] = (counts[c.next] || 0) + 1;
        }

        const keys = Object.keys(scores).sort((a, b) => scores[b] - scores[a]);
        if (!keys.length || eligibleModels < 2) return null;

        const totalWeight = keys.reduce((sum, key) => sum + scores[key], 0);
        if (!totalWeight) return null;

        const pick = keys[0];
        return {
            pick,
            pct: ((scores[pick] / totalWeight) * 100).toFixed(1),
            votes: (counts[pick] || 0) + "/" + eligibleModels,
            regime: regimeSequence ? (isTrending ? "TREND" : "CHOPPY") : "ALL"
        };
    };

    const bsMaster = scoreModels(bsAll, 0.5, sequence);
    const colMaster = scoreModels(colAll, 0.5);
    if (!bsMaster) return null;

    const wantBig = bsMaster.pick === "BIG";
    const wantCol = colMaster ? colMaster.pick : null;

    const allowedDigits = [0,1,2,3,4,5,6,7,8,9].filter(d => {
        if ((d >= 5) !== wantBig) return false;
        if (!wantCol) return true;
        if (wantCol === "VIOLET") return d === 0 || d === 5;
        if (wantCol === "RED") return d % 2 === 0;
        return d % 2 === 1;
    });

    const numVotes = Object.create(null);
    const numSupport = Object.create(null);

    for (const c of (numAll || [])) {
        const d = Number(c.next);
        if (!Number.isInteger(d) || !allowedDigits.includes(d)) continue;

        const pSeq = Array.isArray(c.passSeq) ? c.passSeq : [];
        const from = Math.max(0, pSeq.length - 120);
        let wins = 0, tested = 0;

        for (let k = from; k < pSeq.length; k++) {
            if (typeof pSeq[k] !== "boolean") continue;
            const weight = Math.pow(0.985, pSeq.length - 1 - k);
            tested += weight;
            if (pSeq[k]) wins += weight;
        }

        if (tested < 12) continue;
        const posterior = (wins + 0.1 * 12) / (tested + 12);
        if (posterior <= 0.105) continue;

        numVotes[d] = (numVotes[d] || 0) + (posterior - 0.1) * 100;
        numSupport[d] = (numSupport[d] || 0) + 1;
    }

    const matchedNum = Object.keys(numVotes)
        .filter(d => numSupport[d] >= 2)
        .sort((a, b) => numVotes[b] - numVotes[a])[0] ?? "—";

    return {
        bs: bsMaster.pick,
        bsPct: bsMaster.pct,
        bsVotes: bsMaster.votes,
        regime: bsMaster.regime,
        col: colMaster ? colMaster.pick : "—",
        colPct: colMaster ? colMaster.pct : "—",
        colVotes: colMaster ? colMaster.votes : "0/0",
        num: matchedNum
    };
}'''

backup = Path("app.js.bak_master_ensemble_" + datetime.now().strftime("%Y%m%d_%H%M%S"))
shutil.copy2(p, backup)
p.write_text(s[:start] + new + s[end:], encoding="utf-8")

print("MASTER ENSEMBLE PATCHED")
print("Backup:", backup)
