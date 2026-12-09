(function (root) {
  "use strict";
  const registry = root.WingoAgentRegistry;
  if (!registry || !root.document) return;
  const host = root.document.getElementById("agentLeaderboard");
  const detail = root.document.getElementById("agentDetail");
  const log = root.document.getElementById("agentLog");
  if (!host || !detail) return;

  function writeLog(message) {
    if (!log) return;
    const line = root.document.createElement("div");
    line.textContent = "[" + new Date().toLocaleTimeString() + "] " + message;
    log.prepend(line);
    while (log.childElementCount > 30) log.lastElementChild.remove();
  }

  function openAgent(agent) {
    detail.replaceChildren();
    const title = root.document.createElement("h3");
    title.className = "text-xs font-extrabold text-cyan-300";
    title.textContent = agent.name;
    const status = root.document.createElement("p");
    status.className = "mt-1 text-[10px] text-amber-300";
    status.textContent = "PAUSED · ALGORITHM ADAPTERS NOT YET VALIDATED";
    const methods = root.document.createElement("p");
    methods.className = "mt-2 text-[10px] leading-relaxed text-slate-300";
    methods.textContent = "Registered methods: " + agent.methods.join(" · ");
    const reuse = root.document.createElement("p");
    reuse.className = "mt-2 text-[9px] text-slate-500";
    reuse.textContent = "Existing modules to reuse: " + agent.reuse.join("; ");
    detail.append(title, status, methods, reuse);
    writeLog("Selected " + agent.id + " · no fabricated prediction or accuracy.");
  }

  registry.AGENTS.forEach(agent => {
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = "min-w-0 rounded-lg border border-emerald-900 bg-slate-950 p-2 text-left hover:border-cyan-500";
    const name = root.document.createElement("span");
    name.className = "block truncate text-[10px] font-bold text-emerald-300";
    name.textContent = agent.name;
    const state = root.document.createElement("span");
    state.className = "mt-1 block text-[9px] text-amber-300";
    state.textContent = "PAUSED";
    const record = root.document.createElement("span");
    record.className = "mt-1 block text-[9px] text-slate-500";
    record.textContent = "OOS: no samples";
    button.append(name, state, record);
    button.addEventListener("click", () => openAgent(agent));
    host.appendChild(button);
  });
  openAgent(registry.AGENTS[0]);
  writeLog("10 agents registered · 3 markets · 30s / 1m · worker pool cap 2.");
})(typeof window !== "undefined" ? window : globalThis);
