(function () {
  var CONFIG = {
    base: "/universal-game-analyzer/",
    manifest: 'manifest.webmanifest',
    sw: true,
    accent: ["#34d399", "#22d3ee"],
    fg: "#030712",
    linkIcon: "/universal-game-analyzer/icon-192.png",
    appleIcon: "/universal-game-analyzer/icon-192.png"
  };

  function addLink(rel, href, extra) {
    var old = document.querySelector('link[rel="' + rel + '"]');
    if (old) {
      if (old.getAttribute("href") === href) return;
      old.parentNode.removeChild(old);
    }
    var link = document.createElement("link");
    link.rel = rel;
    link.href = href;
    if (extra) Object.keys(extra).forEach(function (key) { link.setAttribute(key, extra[key]); });
    document.head.appendChild(link);
  }

  if (CONFIG.manifest) addLink("manifest", CONFIG.base + CONFIG.manifest);
  addLink("apple-touch-icon", CONFIG.appleIcon);
  addLink("icon", CONFIG.linkIcon, { sizes: "192x192", type: "image/png" });

  function addMeta(name, content) {
    if (document.querySelector('meta[name="' + name + '"]')) return;
    var meta = document.createElement("meta");
    meta.name = name;
    meta.content = content;
    document.head.appendChild(meta);
  }
  addMeta("apple-mobile-web-app-capable", "yes");
  addMeta("mobile-web-app-capable", "yes");
  addMeta("apple-mobile-web-app-status-bar-style", "black-translucent");

  if (CONFIG.sw && "serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register(CONFIG.base + "sw.js?v=20261209-prediction-ledger-pass-fail1").catch(function (error) {
        console.warn("Service worker update failed:", error);
      });
    });
  }

})();
