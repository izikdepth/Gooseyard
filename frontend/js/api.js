// All backend communication lives here.
import { getBackendBaseUrl } from "./config/backend.js";

async function request(path, options = {}) {
  const baseUrl = getBackendBaseUrl();
  let response;

  try {
    response = await fetch(baseUrl + path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    const offlineError = new Error("Backend unreachable");
    offlineError.offline = true;
    offlineError.technical = error?.message || String(error);
    throw offlineError;
  }

  const contentType = response.headers.get("content-type") || "";
  let data = null;

  if (contentType.includes("application/json")) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => "");
  }

  if (!response.ok) {
    // Backend structured errors look like {error:{code,message,details?}};
    // other endpoints return plain text. Produce a readable message for both.
    let message = `Request failed (${response.status}).`;
    let code = "";
    if (data && typeof data === "object" && data.error) {
      const backendError = data.error;
      if (typeof backendError === "string") {
        message = backendError;
      } else {
        code = backendError.code || "";
        message = backendError.message || code || message;
        if (Array.isArray(backendError.details) && backendError.details.length)
          message += ` (${backendError.details.join("; ")})`;
      }
    } else if (typeof data === "string" && data.trim()) {
      message = data.trim();
    }
    const error = new Error(message);
    error.status = response.status;
    if (code) error.code = code;
    throw error;
  }

  return data;
}

export function checkBackend() {
  return request("/api/health");
}

export function generateContract(payload) {
  return request("/api/contracts/generate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function buildContract(payload) {
  return request("/api/gno/build", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function testContract(payload) {
  return request("/api/gno/test", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function prepareDeploy(payload) {
  return request("/deploy/prepare", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function estimateFee(payload) {
  return request("/fees/estimate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getChainStatus(network) {
  return request(`/chain/status?network=${encodeURIComponent(network)}`);
}

export function getTx(network, hash) {
  return request(
    `/chain/tx/${encodeURIComponent(hash)}?network=${encodeURIComponent(network)}`,
  );
}

export function getBalance(network, address) {
  return request(
    `/chain/balance/${encodeURIComponent(address)}?network=${encodeURIComponent(network)}`,
  );
}

export function chat(payload) {
  return request("/api/chat", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Fix-with-AI: POST /api/contracts/fix reuses the edit-mode generation
// pipeline with one supplied file plus an audit finding or test failure.
// Returns { proposedSource, explanation } for the review dialog.
export async function requestContractFix(payload) {
  const [{ providers }, storageModule, { getNetwork }] = await Promise.all([
    import("./providers.js"),
    import("./storage.js"),
    import("./config/networks.js"),
  ]);
  const active = await providers.getActive();
  const apiKey = payload.apiKey || (active ? await providers.getKey(active.id) : "");
  if (!apiKey)
    throw new Error(
      "Enter an API key in AI provider settings for this request.",
    );
  const networkKey = await storageModule.get("settings.network", "testnet");
  const response = await request("/api/contracts/fix", {
    method: "POST",
    body: JSON.stringify({
      network: getNetwork(networkKey).chainId,
      package_path: payload.packagePath || "",
      path: payload.path,
      source: payload.fullFile,
      finding: payload.finding
        ? {
            id: payload.finding.id || "finding",
            severity: String(payload.finding.severity || "info"),
            path: payload.path,
            startLine: Number(payload.finding.line) || 0,
            endLine: Number(payload.finding.line) || 0,
            message:
              `${payload.finding.title || ""}: ${payload.finding.description || ""}`.trim() ||
              "Review this code.",
          }
        : null,
      test_failure: payload.testFailure || "",
      provider: payload.provider || active?.kind || "claude",
      api_key: apiKey,
      model: payload.model || active?.modelId || "",
    }),
  });
  const operations = Array.isArray(response.operations) ? response.operations : [];
  const isUpdate = (op) => op.op === "update" || op.op === "create" || op.action === "update";
  const match =
    operations.find((op) => isUpdate(op) && op.path === payload.path) ||
    operations.find(isUpdate);
  if (!match || !match.content)
    throw new Error("The AI returned no proposed fix for this file.");
  return {
    proposedSource: match.content,
    explanation: response.summary || match.reason || "",
  };
}
