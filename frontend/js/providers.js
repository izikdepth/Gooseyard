// Stores API provider configuration and keeps API keys out of provider metadata.
import * as storage from "./storage.js";

const PROVIDERS_KEY = "providers.list";
const ACTIVE_KEY = "providers.active";
const MODE_KEY = "providers.keyMode";
const AUTO_SWITCH_KEY = "providers.autoSwitch";
const memoryKeys = new Map();
const sessionKeys = new Map();
let syncedPresets = null;
let syncPromise = null;

export const PROVIDER_PRESETS = Object.freeze({
  ollama: {
    baseUrl: "http://localhost:11434",
    model: "qwen2.5-coder:7b",
    models: ["qwen2.5-coder:7b", "qwen2.5-coder:14b", "llama3.1:8b"],
    label: "Ollama (Local · Free)",
    keyOptional: true,
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    models: ["gemini-3-flash-preview", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"],
    label: "Gemini (Google AI)",
    keyOptional: false,
  },
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
    models: ["llama-3.3-70b-versatile", "qwen/qwen3-32b", "moonshotai/kimi-k2-instruct", "openai/gpt-oss-120b", "llama-3.1-8b-instant"],
    label: "Groq",
    keyOptional: false,
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openrouter/free",
    models: ["openrouter/free", "deepseek/deepseek-chat-v3-0324:free", "qwen/qwen3-coder:free", "meta-llama/llama-3.3-70b-instruct:free"],
    label: "OpenRouter",
    keyOptional: false,
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    label: "DeepSeek",
    keyOptional: false,
  },
  quavence: {
    baseUrl: "https://quavence.com/v1",
    model: "qwen/qwen3-vl-8b",
    models: ["qwen/qwen3-vl-8b"],
    label: "Quavence",
    keyOptional: false,
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6.2-sol",
    models: ["gpt-6.2-sol", "gpt-5", "gpt-4.1", "gpt-4o", "gpt-4.1-mini", "gpt-4o-mini"],
    label: "ChatGPT (OpenAI)",
    keyOptional: false,
  },
  claude: {
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-5-5",
    models: ["claude-sonnet-5-5", "claude-opus-4-6", "claude-sonnet-4-6", "claude-sonnet-4-5", "claude-3-7-sonnet-latest", "claude-3-5-haiku-latest"],
    label: "Claude (Anthropic)",
    keyOptional: false,
  },
});

export function parseFallbackModels(input) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\n,]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const trimmed = String(item || "").trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function getPresets() {
  return syncedPresets || PROVIDER_PRESETS;
}

export function getPreset(kind) {
  const key = String(kind || "").trim().toLowerCase();
  return getPresets()[key] || PROVIDER_PRESETS[key] || null;
}

// Sync ranked provider presets & model lists from the Go backend once per
// session so Go (`llm.ProviderPresets`) stays the single source of truth.
export async function syncPresets(force = false) {
  if (syncedPresets && !force) return syncedPresets;
  if (syncPromise && !force) return syncPromise;
  syncPromise = (async () => {
    try {
      const { fetchProviderPresets } = await import("./api.js");
      const data = await fetchProviderPresets();
      const list = Array.isArray(data?.presets) ? data.presets : [];
      if (!list.length) return getPresets();
      const merged = { ...PROVIDER_PRESETS };
      for (const item of list) {
        const k = String(item?.kind || "").trim().toLowerCase();
        if (!k) continue;
        merged[k] = {
          baseUrl: item.base_url || merged[k]?.baseUrl || "",
          model: item.model || merged[k]?.model || "",
          models: Array.isArray(item.models) && item.models.length ? item.models : merged[k]?.models || [],
          label: item.label || merged[k]?.label || k,
          keyOptional: Boolean(item.key_optional),
        };
      }
      syncedPresets = Object.freeze(merged);
      return syncedPresets;
    } catch (_error) {
      return getPresets();
    } finally {
      syncPromise = null;
    }
  })();
  return syncPromise;
}

export function getRankedModels(kind, primaryModel = "", customFallback = []) {
  const normalizedKind = String(kind || "").trim().toLowerCase();
  const presetModels = getPresets()[normalizedKind]?.models || PROVIDER_PRESETS[normalizedKind]?.models || [];
  return parseFallbackModels([
    primaryModel,
    ...(Array.isArray(customFallback) ? customFallback : parseFallbackModels(customFallback)),
    ...presetModels,
  ]);
}

export function isKeyOptionalProvider(kind) {
  const normalized = String(kind || "").trim().toLowerCase();
  return Boolean(getPreset(normalized)?.keyOptional);
}

export async function list() {
  const raw = await storage.get(PROVIDERS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

export async function getActive() {
  const activeId = await storage.get(ACTIVE_KEY, "");
  const providers = await list();
  return (
    providers.find((provider) => provider.id === activeId) ||
    providers[0] ||
    null
  );
}

export async function saveProvider(provider) {
  const providers = [...(await list())];
  const rawKind = String(provider.kind || "ollama").trim().toLowerCase();
  const kind = PROVIDER_PRESETS[rawKind] ? rawKind : String(provider.kind || "openai").trim();
  const preset = PROVIDER_PRESETS[kind];
  const generatedId =
    globalThis.crypto?.randomUUID?.()
      ? `provider-${globalThis.crypto.randomUUID()}`
      : `provider-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const saved = {
    id: provider.id || generatedId,
    label: String(provider.label || preset?.label || "Provider").trim(),
    kind: kind || "openai",
    baseUrl: String(provider.baseUrl || preset?.baseUrl || "").trim(),
    modelId: String(provider.modelId || preset?.model || "").trim(),
    fallbackModels: parseFallbackModels(provider.fallbackModels),
  };
  const index = providers.findIndex((item) => item.id === saved.id);
  if (index >= 0) providers[index] = saved;
  else providers.push(saved);
  await storage.set(PROVIDERS_KEY, providers);
  if (!(await storage.get(ACTIVE_KEY, "")))
    await storage.set(ACTIVE_KEY, saved.id);
  return saved;
}

export async function deleteProvider(id) {
  const providers = (await list()).filter((provider) => provider.id !== id);
  await storage.set(PROVIDERS_KEY, providers);
  await removeKey(id);
  const active = await storage.get(ACTIVE_KEY, "");
  if (active === id) await storage.set(ACTIVE_KEY, providers[0]?.id || "");
}

export async function setActive(id) {
  await storage.set(ACTIVE_KEY, id);
}

export async function moveProvider(id, direction) {
  const providers = [...(await list())];
  const index = providers.findIndex((item) => item.id === id);
  if (index < 0) return providers;
  const delta = direction === "up" ? -1 : direction === "down" ? 1 : 0;
  const targetIndex = index + delta;
  if (delta === 0 || targetIndex < 0 || targetIndex >= providers.length) return providers;
  const [moved] = providers.splice(index, 1);
  providers.splice(targetIndex, 0, moved);
  await storage.set(PROVIDERS_KEY, providers);
  return providers;
}

export async function isAutoSwitchEnabled() {
  const value = await storage.get(AUTO_SWITCH_KEY, true);
  return value !== false;
}

export async function setAutoSwitchEnabled(enabled) {
  await storage.set(AUTO_SWITCH_KEY, Boolean(enabled));
}

export async function buildFailoverPayload({
  primaryId = "",
  primaryKind = "",
  primaryModel = "",
  primaryKey = "",
} = {}) {
  const autoSwitch = await isAutoSwitchEnabled();
  const all = await list();
  const primaryRecord =
    (primaryId && all.find((item) => item.id === primaryId)) ||
    (primaryKind && all.find((item) => item.kind === primaryKind)) ||
    (await getActive());
  const effectiveKind = String(primaryKind || primaryRecord?.kind || "").trim().toLowerCase();
  const effectiveModel = String(primaryModel || primaryRecord?.modelId || "").trim();
  const fallbackModels = autoSwitch
    ? getRankedModels(effectiveKind, effectiveModel, primaryRecord?.fallbackModels || [])
        .filter((m) => m.toLowerCase() !== effectiveModel.toLowerCase())
    : [];

  if (!autoSwitch) {
    return { auto_switch: false };
  }

  const fallbackProviders = [];
  for (const item of all) {
    if (primaryRecord && item.id === primaryRecord.id) continue;
    const itemKey = (await getKey(item.id)) || "";
    if (!itemKey && !isKeyOptionalProvider(item.kind)) continue;
    if (
      item.kind === effectiveKind &&
      itemKey === primaryKey &&
      itemKey !== ""
    ) {
      continue;
    }
    const itemFallbackModels = getRankedModels(item.kind, item.modelId || "", item.fallbackModels || [])
      .filter((m) => m.toLowerCase() !== String(item.modelId || "").trim().toLowerCase());
    fallbackProviders.push({
      provider: item.kind,
      api_key: itemKey,
      model: item.modelId || "",
      ...(itemFallbackModels.length ? { fallback_models: itemFallbackModels } : {}),
      label: item.label || item.kind,
    });
  }

  return {
    auto_switch: true,
    ...(fallbackModels.length ? { fallback_models: fallbackModels } : {}),
    ...(fallbackProviders.length ? { fallback_providers: fallbackProviders } : {}),
  };
}

export async function listConfigured() {
  const providers = await list();
  const ready = [];
  for (const provider of providers) {
    const key = (await getKey(provider.id)) || "";
    if (key || isKeyOptionalProvider(provider.kind)) {
      ready.push({ ...provider, apiKey: key });
    }
  }
  return ready;
}

export async function getConfigurationStatus() {
  const [all, ready] = await Promise.all([list(), listConfigured()]);
  let vaultLocked = false;
  try {
    const mode = await storage.get(MODE_KEY, "session");
    const protection = await storage.get("providers.protection", "session");
    if (all.length && !ready.length && (mode === "passphrase" || protection === "passphrase")) {
      vaultLocked = true;
    }
  } catch (_error) {}
  return {
    totalSaved: all.length,
    readyProviders: ready,
    vaultLocked,
  };
}

export async function setKey(id, apiKey, mode = "session") {
  if (!apiKey) {
    await removeKey(id);
    return;
  }
  if (mode === "session") {
    memoryKeys.delete(id);
    await storage.remove(`provider.key.${id}`);
    await storage.sessionSet(`provider-key:${id}`, apiKey);
    sessionKeys.set(id, apiKey);
  } else {
    try {
      await storage.sessionRemove(`provider-key:${id}`);
    } catch (_error) {}
    memoryKeys.set(id, apiKey);
    sessionKeys.set(id, apiKey);
    await storage.set(`provider.key.${id}`, apiKey);
  }
}

export async function getKey(id) {
  if (sessionKeys.has(id)) return sessionKeys.get(id);
  if (memoryKeys.has(id)) return memoryKeys.get(id);
  try {
    const mode = await storage.get(MODE_KEY, "session");
    const protection = await storage.get("providers.protection", "session");
    if (mode === "passphrase" || protection === "passphrase") {
      const { loadEncryptedKey } = await import("./key-vault.js");
      const vaultKey = await loadEncryptedKey(id);
      if (vaultKey) {
        sessionKeys.set(id, vaultKey);
        return vaultKey;
      }
    }
  } catch (_error) {}
  try {
    const sessionKey = await storage.sessionGet(`provider-key:${id}`, "");
    if (sessionKey) {
      sessionKeys.set(id, sessionKey);
      return sessionKey;
    }
  } catch (_error) {}
  return await storage.get(`provider.key.${id}`, "");
}

export async function removeKey(id) {
  memoryKeys.delete(id);
  sessionKeys.delete(id);
  try {
    await storage.sessionRemove(`provider-key:${id}`);
  } catch (_error) {}
  await storage.remove(`provider.key.${id}`);
}

export async function removeAllKeys() {
  const providers = await list();
  for (const provider of providers) await removeKey(provider.id);
  memoryKeys.clear();
  sessionKeys.clear();
}

export async function setKeyMode(mode) {
  await storage.set(MODE_KEY, mode === "passphrase" ? "passphrase" : "session");
}

export async function getKeyMode() {
  return await storage.get(MODE_KEY, "session");
}

export function maskKey(apiKey) {
  if (!apiKey) return "";
  if (apiKey.length <= 8) return "••••••••";
  return `${apiKey.slice(0, 3)}-...${apiKey.slice(-4)}`;
}

// Populates a provider <select> ONLY with providers that have an API key cached in
// Settings (or key-optional local runtimes), syncs model input, and calls onEmpty
// when no ready provider is configured so callers can direct the user to Settings.
export async function bindProviderPicker({
  selectEl,
  modelInput,
  keyInput,
  keyContainer = keyInput,
  preferredId = "",
  preferredModel = "",
  isAlive = () => true,
  onEmpty = () => {},
} = {}) {
  let readyList = [];
  const syncSelection = async () => {
    const chosen = readyList.find((p) => p.id === selectEl.value) || readyList[0];
    if (!chosen) return null;
    if (modelInput) {
      modelInput.value = chosen.id === preferredId && preferredModel ? preferredModel : chosen.modelId || "";
    }
    if (!isAlive()) return chosen;
    if (keyContainer) keyContainer.hidden = true;
    return chosen;
  };
  const refresh = async () => {
    const [status, active] = await Promise.all([getConfigurationStatus(), getActive()]);
    if (!isAlive()) return [];
    readyList = status.readyProviders;
    selectEl.replaceChildren();
    if (!readyList.length) {
      selectEl.disabled = true;
      if (modelInput) modelInput.disabled = true;
      if (keyContainer) keyContainer.hidden = true;
      const reason = status.vaultLocked
        ? "vault_locked"
        : status.totalSaved > 0
          ? "missing_keys"
          : "no_providers";
      onEmpty({ ...status, reason });
      return readyList;
    }
    selectEl.disabled = false;
    if (modelInput) modelInput.disabled = false;
    const prevId = selectEl.value;
    for (const item of readyList) {
      const opt = document.createElement("option");
      opt.value = item.id;
      const kindLabel = getPreset(item.kind)?.label || PROVIDER_PRESETS[item.kind]?.label || item.kind;
      opt.textContent = item.label && item.label !== kindLabel ? `${item.label} (${kindLabel})` : kindLabel;
      selectEl.append(opt);
    }
    const target =
      readyList.find((p) => p.id === (prevId || preferredId)) ||
      (active && readyList.find((p) => p.id === active.id)) ||
      readyList[0];
    selectEl.value = target.id;
    await syncSelection();
    return readyList;
  };
  selectEl.addEventListener("change", () => {
    syncSelection().catch(() => {});
  });
  await refresh();
  return {
    refresh,
    hasProviders: () => readyList.length > 0,
    async resolveCredentials() {
      const chosen = readyList.find((p) => p.id === selectEl.value) || readyList[0];
      if (!chosen) return null;
      const storedKey = (await getKey(chosen.id)) || chosen.apiKey || "";
      return {
        providerId: chosen.id,
        provider: chosen.kind,
        model: modelInput?.value.trim() || chosen.modelId || "",
        apiKey: storedKey,
        needsKey: !storedKey && !isKeyOptionalProvider(chosen.kind),
      };
    },
  };
}
