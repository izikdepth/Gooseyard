const CLIENT_ID_KEY = "gooseyard:v1:client_id";
const ACTIVE_TABS_KEY = "gooseyard:v1:active_tabs";
const TAB_TTL_MS = 20_000;
export const MAX_ACTIVE_WORKSPACE_TABS = 6;

function safeStorage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function getClientId() {
  const store = safeStorage();
  if (!store) return "";
  let id = store.getItem(CLIENT_ID_KEY);
  if (!id) {
    id = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try { store.setItem(CLIENT_ID_KEY, id); } catch {}
  }
  return id;
}

export function renderBrandLogo({ mini = false, priority = false } = {}) {
  const size = mini ? 18 : 24;
  const loading = priority ? "" : ' loading="eager"';
  const fetchPriority = priority ? ' fetchpriority="high"' : "";
  return `<picture class="brand-picture"><source srcset="assets/gooseyard-logo-128.webp" type="image/webp" /><img src="assets/gooseyard-logo-128.png" alt="" class="brand-logo-img" width="${size}" height="${size}" decoding="async"${loading}${fetchPriority} /></picture>`;
}

/**
 * Detect mobile browsers and small mobile viewports so workspace screens can
 * display a dedicated notice instead of loading the desktop IDE.
 */
export function isMobileDevice(win = typeof window !== "undefined" ? window : null) {
  if (!win) return false;
  const nav = win.navigator || {};
  if (nav.userAgentData?.mobile === true) return true;
  if (/Mobi|Android|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(String(nav.userAgent || ""))) {
    return true;
  }
  const width = Number(win.innerWidth || 0);
  if (width > 0 && width <= 768) return true;
  if (typeof win.matchMedia === "function") {
    try {
      if (win.matchMedia("(max-width: 768px)").matches) return true;
      if (win.matchMedia("(pointer: coarse) and (hover: none)").matches && width < 1024) {
        return true;
      }
    } catch {}
  }
  return false;
}

export function acquireTabGuard(tabId = null) {
  const store = safeStorage();
  if (!store || typeof window === "undefined") {
    return { allowed: true, count: 1, tabId: "single", release() {}, forceTakeOver() {} };
  }
  const id = tabId || (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  let released = false;

  const pruneAndRead = () => {
    const now = Date.now();
    let entries = {};
    try { entries = JSON.parse(store.getItem(ACTIVE_TABS_KEY) || "{}") || {}; } catch { entries = {}; }
    const fresh = {};
    for (const [k, ts] of Object.entries(entries)) {
      if (typeof ts === "number" && now - ts < TAB_TTL_MS) {
        fresh[k] = ts;
      }
    }
    return fresh;
  };

  const writeTabs = (tabs) => {
    try { store.setItem(ACTIVE_TABS_KEY, JSON.stringify(tabs)); } catch {}
  };

  const tabs = pruneAndRead();
  const existingKeys = Object.keys(tabs);
  const allowed = existingKeys.length < MAX_ACTIVE_WORKSPACE_TABS || Boolean(tabs[id]);
  if (allowed) {
    tabs[id] = Date.now();
    writeTabs(tabs);
  }

  let channel = null;
  if (typeof BroadcastChannel !== "undefined") {
    try { channel = new BroadcastChannel("gooseyard:tabs"); } catch {}
  }

  const heartbeat = window.setInterval(() => {
    if (released || document.visibilityState === "hidden") return;
    const current = pruneAndRead();
    if (current[id] || Object.keys(current).length < MAX_ACTIVE_WORKSPACE_TABS) {
      current[id] = Date.now();
      writeTabs(current);
    }
  }, 6000);

  const release = () => {
    if (released) return;
    released = true;
    window.clearInterval(heartbeat);
    channel?.close();
    const current = pruneAndRead();
    delete current[id];
    writeTabs(current);
  };

  const forceTakeOver = () => {
    const current = pruneAndRead();
    current[id] = Date.now();
    writeTabs(current);
    channel?.postMessage({ type: "takeover", tabId: id });
  };

  window.addEventListener("pagehide", release, { once: true });
  return {
    allowed,
    count: Object.keys(tabs).length,
    tabId: id,
    release,
    forceTakeOver,
  };
}
