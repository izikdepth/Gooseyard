// Stores API provider configuration and keeps API keys out of provider metadata.
import * as storage from "./storage.js";

const PROVIDERS_KEY = "providers.list";
const ACTIVE_KEY = "providers.active";
const MODE_KEY = "providers.keyMode";
const memoryKeys = new Map();
const sessionKeys = new Map();

export const PROVIDER_PRESETS = Object.freeze({
  ollama: { baseUrl: "http://localhost:11434", model: "qwen2.5-coder:7b", label: "Ollama (Local · Free)", keyOptional: true },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash", label: "Gemini (Google AI)", keyOptional: false },
  groq: { baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", label: "Groq", keyOptional: false },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", label: "OpenRouter", keyOptional: false },
  deepseek: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", label: "DeepSeek", keyOptional: false },
  quavence: { baseUrl: "https://quavence.com/v1", model: "qwen/qwen3-vl-8b", label: "Quavence", keyOptional: false },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-6.2-sol", label: "ChatGPT (OpenAI)", keyOptional: false },
  claude: { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5", label: "Claude (Anthropic)", keyOptional: false },
});

export function isKeyOptionalProvider(kind) {
  const normalized = String(kind || "").trim().toLowerCase();
  return Boolean(PROVIDER_PRESETS[normalized]?.keyOptional);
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
  const saved = {
    id: provider.id || `provider-${Date.now()}`,
    label: String(provider.label || preset?.label || "Provider").trim(),
    kind: kind || "openai",
    baseUrl: String(provider.baseUrl || preset?.baseUrl || "").trim(),
    modelId: String(provider.modelId || preset?.model || "").trim(),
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

export async function setKey(id, apiKey, mode = "session") {
  if (!apiKey) {
    await removeKey(id);
    return;
  }
  if (mode === "session") {
    await storage.sessionSet(`provider-key:${id}`, apiKey);
    sessionKeys.set(id, apiKey);
  } else {
    memoryKeys.set(id, apiKey);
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
      const { loadEncryptedKey } = await import("./key-vault.js?v=20261209-v41");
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

// Populates a provider <select>, syncs a model input + optional session key input,
// and returns { refresh(), readSelection() } for modal/bar pickers.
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
  let savedList = [];
  const syncSelection = async () => {
    const chosen = savedList.find((p) => p.id === selectEl.value) || savedList[0];
    if (!chosen) return null;
    if (modelInput) {
      modelInput.value = chosen.id === preferredId && preferredModel ? preferredModel : chosen.modelId || "";
    }
    const savedKey = await getKey(chosen.id);
    if (!isAlive()) return chosen;
    if (keyContainer) keyContainer.hidden = Boolean(savedKey || isKeyOptionalProvider(chosen.kind));
    return chosen;
  };
  const refresh = async () => {
    const [items, active] = await Promise.all([list(), getActive()]);
    if (!isAlive()) return [];
    savedList = items;
    selectEl.replaceChildren();
    if (!savedList.length) {
      selectEl.disabled = true;
      if (modelInput) modelInput.disabled = true;
      if (keyContainer) keyContainer.hidden = true;
      onEmpty();
      return savedList;
    }
    selectEl.disabled = false;
    if (modelInput) modelInput.disabled = false;
    const prevId = selectEl.value;
    for (const item of savedList) {
      const opt = document.createElement("option");
      opt.value = item.id;
      const kindLabel = PROVIDER_PRESETS[item.kind]?.label || item.kind;
      opt.textContent = item.label && item.label !== kindLabel ? `${item.label} (${kindLabel})` : kindLabel;
      selectEl.append(opt);
    }
    const target =
      savedList.find((p) => p.id === (prevId || preferredId)) ||
      active ||
      savedList[0];
    selectEl.value = target.id;
    await syncSelection();
    return savedList;
  };
  selectEl.addEventListener("change", () => {
    syncSelection().catch(() => {});
  });
  await refresh();
  return {
    refresh,
    hasProviders: () => savedList.length > 0,
    async resolveCredentials() {
      const chosen = savedList.find((p) => p.id === selectEl.value) || savedList[0];
      if (!chosen) return null;
      const storedKey = await getKey(chosen.id);
      const sessionKey = keyContainer && !keyContainer.hidden ? keyInput?.value.trim() || "" : "";
      return {
        providerId: chosen.id,
        provider: chosen.kind,
        model: modelInput?.value.trim() || chosen.modelId || "",
        apiKey: sessionKey || storedKey || "",
        needsKey: !storedKey && !sessionKey && !isKeyOptionalProvider(chosen.kind),
      };
    },
  };
}
