// Single backend address for all API calls.
export const BACKEND_BASE_URL = "http://localhost:8080";

export function getBackendBaseUrl() {
  const override = new URLSearchParams(window.location.search).get("backend");
  if (!override) return BACKEND_BASE_URL.replace(/\/+$/, "");

  const host = window.location.hostname;
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
    return BACKEND_BASE_URL.replace(/\/+$/, "");
  }

  try {
    const url = new URL(override);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return BACKEND_BASE_URL.replace(/\/+$/, "");
    }
    return url.toString().replace(/\/+$/, "");
  } catch (_error) {
    return BACKEND_BASE_URL.replace(/\/+$/, "");
  }
}
