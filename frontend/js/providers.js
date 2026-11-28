// Stores API provider configuration and keeps API keys out of provider metadata.
import * as storage from "./storage.js";

const PROVIDERS_KEY = "providers.list";
const ACTIVE_KEY = "providers.active";
const MODE_KEY = "providers.keyMode";
const memoryKeys = new Map();
const sessionKeys = new Map();

export async function list() {
  return await storage.get(PROVIDERS_KEY, []);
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
  const providers = await list();
  const saved = {
    id: provider.id || `provider-${Date.now()}`,
    label: String(provider.label || "Provider").trim(),
    kind: String(provider.kind || "openai").trim(),
    baseUrl: String(provider.baseUrl || "").trim(),
    modelId: String(provider.modelId || "").trim(),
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
    if ((await storage.get(MODE_KEY, "session")) === "passphrase") {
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
