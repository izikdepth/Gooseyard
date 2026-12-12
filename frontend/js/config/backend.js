// Single backend address for all API calls.
const LOCAL_DEV_BACKEND_URL = "http://localhost:8080";
const STATIC_DEV_PORTS = new Set(["4173", "5173", "3000", "5500"]);

function normalizeHttpUrl(raw, { allowHttp = true } = {}) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    if (!allowHttp && url.protocol !== "https:" && !isLocalHostname(url.hostname)) {
      return "";
    }
    return url.toString().replace(/\/+$/, "");
  } catch (_error) {
    return "";
  }
}

function isLocalHostname(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function isLocalPage() {
  if (typeof window === "undefined" || !window.location) return false;
  return window.location.protocol === "file:" || isLocalHostname(window.location.hostname);
}

function metaBackendUrl() {
  if (typeof document === "undefined") return "";
  try {
    const content = document
      .querySelector('meta[name="gooseyard-backend"]')
      ?.getAttribute("content");
    return normalizeHttpUrl(content);
  } catch (_error) {
    return "";
  }
}

// The saved setting lives in the storage.js namespace; read it synchronously.
function savedBackendUrl() {
  try {
    const raw = localStorage.getItem("gooseyard:v1:settings.backendUrl");
    if (!raw) return "";
    const parsed = JSON.parse(raw);
    return normalizeHttpUrl(parsed, { allowHttp: isLocalPage() });
  } catch (_error) {
    return "";
  }
}

function defaultBackendUrl() {
  if (typeof window === "undefined" || !window.location) {
    return LOCAL_DEV_BACKEND_URL;
  }
  const { protocol, port } = window.location;
  // Static dev servers (e.g. `python3 -m http.server 4173`, Vite 5173) talk to Go on :8080.
  if (protocol === "file:" || STATIC_DEV_PORTS.has(port)) {
    return LOCAL_DEV_BACKEND_URL;
  }
  // When served directly by Gooseyard or hosted behind the same domain, use relative URLs.
  return "";
}

function fallback() {
  return savedBackendUrl() || metaBackendUrl() || defaultBackendUrl();
}

export function getBackendBaseUrl() {
  if (typeof window === "undefined" || !window.location) {
    return fallback();
  }

  const override = new URLSearchParams(window.location.search).get("backend");
  if (!override) return fallback();

  const onLocalhost = isLocalHostname(window.location.hostname);
  return normalizeHttpUrl(override, { allowHttp: onLocalhost }) || fallback();
}
