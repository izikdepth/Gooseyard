// Single backend address for all API calls.
const DEFAULT_BACKEND_URL = "http://localhost:8080";

// The saved setting lives in the storage.js namespace; read it synchronously.
function savedBackendUrl() {
  try {
    const raw = localStorage.getItem("gooseyard:v1:settings.backendUrl");
    if (!raw) return "";
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "string" || !parsed.trim()) return "";
    const url = new URL(parsed.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.toString().replace(/\/+$/, "");
  } catch (_error) {
    return "";
  }
}

function fallback() {
  return savedBackendUrl() || DEFAULT_BACKEND_URL.replace(/\/+$/, "");
}

export function getBackendBaseUrl() {
  const override = new URLSearchParams(window.location.search).get("backend");
  if (!override) return fallback();

  const host = window.location.hostname;
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
    return fallback();
  }

  try {
    const url = new URL(override);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return fallback();
    }
    return url.toString().replace(/\/+$/, "");
  } catch (_error) {
    return fallback();
  }
}
