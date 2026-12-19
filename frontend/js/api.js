// All backend communication lives here.
import { getBackendBaseUrl } from "./config/backend.js";
import { getClientId } from "./tab-guard.js";

function clientHeaders() {
  const cid = getClientId();
  return cid ? { "X-Gooseyard-Client": cid } : {};
}

async function request(path, options = {}) {
  const baseUrl = getBackendBaseUrl();
  let response;

  try {
    response = await fetch(baseUrl + path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...clientHeaders(),
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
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
      const trimmed = data.trim();
      if ((response.status === 502 || response.status === 504) && /^upstream (error|request timeout)$/i.test(trimmed)) {
        message = `Upstream gateway timed out or failed (${response.status}). Please retry or switch provider/model in Settings.`;
      } else {
        message = trimmed;
      }
    }
    const error = new Error(message);
    error.status = response.status;
    if (code) error.code = code;
    if (data && typeof data === "object") error.data = data;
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

// Consume text/event-stream safely across split network chunks. TextDecoder
// keeps split UTF-8 sequences intact, and the buffer parser waits for complete
// SSE blank-line boundaries rather than assuming one chunk equals one line.
export async function generateContractStream(payload, handlers = {}) {
  const baseUrl = getBackendBaseUrl();
  const controller = new AbortController();
  handlers.controller = controller;
  handlers.onController?.(controller);
  let response;
  try {
    response = await fetch(baseUrl + "/api/contracts/generate?stream=1", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...clientHeaders() },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) throw new DOMException("Generation cancelled", "AbortError");
    throw new Error("Backend unreachable", { cause: error });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = `Request failed (${response.status}).`;
    try { const data = JSON.parse(text); message = data?.error?.message || data?.message || message; } catch {}
    throw new Error(message);
  }
  if (!response.body) throw new Error("The provider stream is unavailable.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let buffer = "";
  let doneSeen = false;
  let errorSeen = false;
  const consume = (block) => {
    let event = "message";
    const dataLines = [];
    for (const line of block.replace(/\r/g, "").split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    let data;
    try { data = JSON.parse(dataLines.join("\n")); } catch { errorSeen = true; handlers.onError?.({ code: "malformed_output", message: "The backend received malformed stream protocol data." }); return; }
    if (event === "chunk") handlers.onChunk?.(data);
    if (event === "status") handlers.onStatus?.(data);
    if (event === "done") { doneSeen = true; handlers.onDone?.(data); }
    if (event === "error") { errorSeen = true; handlers.onError?.(data); }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.search(/\n\n|\r\n\r\n/)) >= 0) {
        const size = buffer.slice(0, boundary).endsWith("\r") ? 1 : 0;
        const block = buffer.slice(0, boundary + size).replace(/\r\n/g, "\n");
        buffer = buffer.slice(boundary + (buffer.slice(boundary, boundary + 4).startsWith("\r") ? 4 : 2));
        consume(block);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw new DOMException("Generation cancelled", "AbortError");
    throw new Error("The provider stream disconnected unexpectedly.", { cause: error });
  }
  if (buffer.trim()) consume(buffer);
  if (!doneSeen && !errorSeen) handlers.onError?.({ code: "early_stream_end", message: "The stream ended before generation completed." });
  return { abort: () => controller.abort(), doneSeen };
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

export function fetchProviderPresets() {
  return request("/api/providers/presets");
}

export function fetchProviderModels({ provider, apiKey, baseUrl = "" }) {
  return request("/api/providers/models", {
    method: "POST",
    body: JSON.stringify({ provider, api_key: apiKey, base_url: baseUrl }),
  });
}

export function runStaticAudit({ pkgPath = "", path = "", source = "", files = undefined }) {
  return request("/api/contracts/static-audit", {
    method: "POST",
    body: JSON.stringify({
      pkg_path: pkgPath,
      path,
      source,
      ...(files ? { files } : {}),
    }),
  });
}

// Fix-with-AI: POST /api/contracts/fix reuses the edit-mode generation
// pipeline with one supplied file plus an audit finding or test failure.
// Returns { proposedSource, explanation } for the review dialog.
export async function requestContractFix(payload, { signal } = {}) {
  const [providersModule, storageModule, { getNetwork }] = await Promise.all([
    import("./providers.js"),
    import("./storage.js"),
    import("./config/networks.js"),
  ]);
  const readyList = await providersModule.listConfigured();
  const savedList = readyList.length ? readyList : await providersModule.list();
  const active =
    (payload.providerId && savedList.find((p) => p.id === payload.providerId)) ||
    (payload.provider && savedList.find((p) => p.kind === payload.provider)) ||
    readyList[0] ||
    (await providersModule.getActive());
  const providerKind = payload.provider || active?.kind || "claude";
  const apiKey = payload.apiKey || (active ? await providersModule.getKey(active.id) : "");
  if (!apiKey && !providersModule.isKeyOptionalProvider(providerKind))
    throw new Error(
      "Add a provider API key in Settings to use AI fixes.",
    );
  const modelId = payload.model || active?.modelId || "";
  const failover = providersModule.buildFailoverPayload
    ? await providersModule.buildFailoverPayload({
        primaryId: active?.id,
        primaryKind: providerKind,
        primaryModel: modelId,
        primaryKey: apiKey,
      })
    : {};
  const networkKey = await storageModule.get("settings.network", "testnet");
  const response = await request("/api/contracts/fix", {
    method: "POST",
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      network: getNetwork(networkKey).chainId,
      package_path: payload.packagePath || "",
      path: payload.path,
      source: payload.fullFile,
      affected_code: payload.affectedCode || "",
      start_line: Number(payload.startLine) || 0,
      end_line: Number(payload.endLine) || 0,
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
      instruction: payload.instruction || "",
      provider: providerKind,
      api_key: apiKey,
      model: modelId,
      ...failover,
    }),
  });
  const operations = Array.isArray(response.operations) ? response.operations : [];
  const isUpdate = (op) => op && (op.op === "update" || op.op === "create" || op.action === "update");
  const isModuleMeta = (path) => {
    const lower = String(path || "").trim().toLowerCase();
    return lower === "gnomod.toml" || lower.endsWith("/gnomod.toml");
  };
  const isTargetOp = (op) => isUpdate(op) && !isModuleMeta(op.path) && typeof op.content === "string" && op.content.trim().length > 0;
  const targetBase = String(payload.path || "").split("/").pop();
  const match =
    operations.find((op) => isTargetOp(op) && op.path === payload.path) ||
    operations.find((op) => isTargetOp(op) && targetBase && String(op.path || "").split("/").pop() === targetBase) ||
    operations.find((op) => isTargetOp(op) && String(op.path || "").toLowerCase().endsWith(".gno")) ||
    operations.find(isTargetOp);
  const proposedSource = match?.content || (typeof response.source === "string" && response.source.trim() ? response.source : "");
  if (!proposedSource)
    throw new Error("The AI returned no proposed fix for this file.");
  return {
    proposedSource,
    explanation: response.summary || match?.reason || "",
  };
}

export function getContractAbi(network, pkgpath) {
  return request(
    `/chain/abi?network=${encodeURIComponent(network)}&pkgpath=${encodeURIComponent(pkgpath)}`,
  );
}

export function evalContract(network, pkgpath, expr) {
  return request(
    `/chain/eval?network=${encodeURIComponent(network)}&pkgpath=${encodeURIComponent(pkgpath)}&expr=${encodeURIComponent(expr)}`,
  );
}
