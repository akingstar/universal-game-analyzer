from pathlib import Path
p = Path("app.js")
s = p.read_text(encoding="utf-8")

def rep(old, new):
    global s
    assert s.count(old) == 1, "not found or not unique: " + old[:70]
    s = s.replace(old, new, 1)

rep('try { renderDashboardNow(); } catch (e) { console.error("renderDashboard failed:", e); }',
    'try { renderDashboardNow(); } catch (e) { console.error("renderDashboard failed:", e); }\n'
    '        try { renderLcgCard(); } catch (e) { console.warn("LCG card:", e); }')

s += '''

// ---- LCG card: X(n+1) = (a*X(n) + c) mod 10 ----
function lcgFit(h) {
    const pairs = h.length - 1;
    let best = -1, ba = 0, bc = 0;
    for (let a = 0; a < 10; a++) {
        for (let c = 0; c < 10; c++) {
            let ok = 0;
            for (let i = 0; i < pairs; i++) {
                if ((a * h[i] + c) % 10 === h[i + 1]) ok++;
            }
            if (ok > best) { best = ok; ba = a; bc = c; }
        }
    }
    return { a: ba, c: bc, ratio: best / pairs };
}

function renderLcgCard() {
    const host = document.getElementById("strategyHistory");
    if (!host || !host.parentNode) return;
    const tf = (globalState && globalState.activeTimeframe) || "30s";
    const recs = (typeof latestWingoRecordsByTimeframe !== "undefined" && latestWingoRecordsByTimeframe[tf]) || [];
    const seq = recs
        .filter(r => r && /^\\d+$/.test(String(r.period)) && /^[0-9]$/.test(String(r.number).trim()))
        .slice()
        .sort((x, y) => { const a = BigInt(x.period), b = BigInt(y.period); return a < b ? -1 : a > b ? 1 : 0; })
        .map(r => Number(r.number));

    let card = document.getElementById("lcgCard");
    if (!card) {
        card = document.createElement("div");
        card.id = "lcgCard";
        card.className = "rounded-lg border border-cyan-900 bg-slate-950 p-3 mb-3";
        host.parentNode.insertBefore(card, host);
    }
    const key = tf + "|" + seq.length + "|" + seq[seq.length - 1];
    if (card.__key === key) return;
    card.__key = key;

    if (seq.length < 41) {
        card.innerHTML = '<strong class="text-sm text-cyan-300">LCG TEST · (a·X + c) mod 10</strong>' +
            '<p class="text-[10px] text-slate-400 mt-1">Kam data (' + seq.length + ' records). Kam se kam 41 chahiye.</p>';
        return;
    }

    const win = seq.slice(-40);
    const f = lcgFit(win);
    const fitPct = f.ratio * 100;
    const hasSignal = f.ratio >= 0.9;
    const next = (f.a * win[win.length - 1] + f.c) % 10;

    let signals = 0, pass = 0;
    for (let i = Math.max(40, seq.length - 300); i < seq.length; i++) {
        const w = seq.slice(i - 40, i);
        const g = lcgFit(w);
        if (g.ratio >= 0.9) {
            signals++;
            if ((g.a * w[39] + g.c) % 10 === seq[i]) pass++;
        }
    }
    const rate = signals ? (pass / signals * 100).toFixed(1) + "%" : "-";

    card.innerHTML =
        '<strong class="text-sm text-cyan-300">LCG TEST · X(n+1) = (a·X(n) + c) mod 10</strong>' +
        '<p class="text-[10px] text-slate-400 mt-1">Aakhri 40 digits par best a, c dhundha. 90%+ pairs fit hon tabhi signal.</p>' +
        '<p class="font-black text-lg mt-1 ' + (hasSignal ? 'text-emerald-400' : 'text-slate-400') + '">' +
            (hasSignal ? ('NEXT # ' + next) : 'NO SIGNAL · SKIP') + '</p>' +
        '<p class="text-[10px] text-slate-300 mt-1">Best fit: a=' + f.a + ', c=' + f.c + ' · ' + fitPct.toFixed(1) + '% pairs match' +
            ' (random digits par ~25-30% normal hai)</p>' +
        '<p class="text-[10px] text-slate-400 mt-1">Pichhle ' + Math.min(300, seq.length - 40) + ' rounds: signals ' + signals +
            ' · PASS ' + pass + ' · hit rate ' + rate + ' (random chance 10%)</p>';
}
'''
p.write_text(s, encoding="utf-8")
print("ok")
