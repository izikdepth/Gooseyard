// All backend communication lives here.
// Change this one value to point the frontend at another Nubia server.
export const DEFAULT_BACKEND_URL = 'http://localhost:8080';

export function getBackendUrl() {
  return (localStorage.getItem('nubai.backendUrl') || DEFAULT_BACKEND_URL).replace(/\/+$/, '');
}

export function setBackendUrl(url) {
  localStorage.setItem('nubai.backendUrl', url.replace(/\/+$/, ''));
}

async function request(path, options = {}) {
  const baseUrl = getBackendUrl();
  let response;

  try {
    response = await fetch(baseUrl + path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
  } catch (_error) {
    throw new Error('Backend unreachable. Check the server URL and make sure the backend is running.');
  }

  const contentType = response.headers.get('content-type') || '';
  let data = null;

  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => '');
  }

  if (!response.ok) {
    const message = typeof data === 'object' && data?.error
      ? data.error
      : typeof data === 'string' && data.trim()
        ? data.trim()
        : `Request failed (${response.status}).`;
    throw new Error(message);
  }

  return data;
}

export function checkBackend() {
  return request('/api/health');
}

export function generateContract(payload) {
  return request('/api/contracts/generate', { method: 'POST', body: JSON.stringify(payload) });
}

export function buildContract(payload) {
  return request('/api/gno/build', { method: 'POST', body: JSON.stringify(payload) });
}

export function testContract(payload) {
  return request('/api/gno/test', { method: 'POST', body: JSON.stringify(payload) });
}

export function deployContract(payload) {
  return request('/api/contracts/deploy', { method: 'POST', body: JSON.stringify(payload) });
}

export function chat(payload) {
  return request('/api/chat', { method: 'POST', body: JSON.stringify(payload) });
}
