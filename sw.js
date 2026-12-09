const CACHE = "quantterminal-v38-agent-research-20261209";
const CORE = [
  "/universal-game-analyzer/",
  "/universal-game-analyzer/index.html",
  "/universal-game-analyzer/data/strategy-prediction-history.js",
  "/universal-game-analyzer/data/wingo-data-contract.js",
  "/universal-game-analyzer/engine/strategy-algorithms.js",
  "/universal-game-analyzer/engine/evaluation.js",
  "/universal-game-analyzer/engine/selection-worker.js",
  "/universal-game-analyzer/agents/pattern-match.js",
  "/universal-game-analyzer/agents/agent-engine.js",
  "/universal-game-analyzer/agent-registry.js",
  "/universal-game-analyzer/agent-worker.js",
  "/universal-game-analyzer/agent-orchestrator.js",
  "/universal-game-analyzer/ui/agent-dashboard.js",
  "/universal-game-analyzer/ui/app-shell.js",
  "/universal-game-analyzer/pwa.js"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(CORE).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith("quantterminal-") && key !== CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request)
          .then(hit => hit || caches.match("/universal-game-analyzer/index.html"))
          .then(hit => hit || caches.match("/universal-game-analyzer/")))
    );
    return;
  }

  event.respondWith(
    fetch(request, { cache: "no-store" })
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then(hit => hit || Response.error()))
  );
});
