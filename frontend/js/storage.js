import { ensureTree, validateProject } from './files/model.js?v=20261205-v12';

const PREFIX = 'gooseyard:v1:';
const SCHEMA_KEY = `${PREFIX}schema`;
const CURRENT_SCHEMA_VERSION = 4;
const PROJECT_DB = 'gooseyard:v1:projects';
const PROJECT_STORE = 'projects';
const memory = new Map();
const subscribers = new Set();
let databasePromise = null;
let persistenceRequested = false;
let blockedNoticeShown = false;

function memoryGet(key) {
  return memory.has(key) ? memory.get(key) : undefined;
}

function emitStorageNotice(message) {
  if (blockedNoticeShown) return;
  blockedNoticeShown = true;
  window.dispatchEvent(new CustomEvent('gooseyard:storage-warning', { detail: message }));
}

function friendlyStorageError(error) {
  if (error?.name === 'QuotaExceededError') {
    return 'Browser storage is full. Export or delete local data to free space.';
  }
  return 'Your browser is blocking storage. Changes will be lost when you close this tab.';
}

function reportStorageError(error) {
  emitStorageNotice(friendlyStorageError(error));
}

// Open IndexedDB once and create the projects store if this is the first visit.
function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const request = indexedDB.open(PROJECT_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECT_STORE)) {
        db.createObjectStore(PROJECT_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open IndexedDB'));
  });
  return databasePromise;
}

// Read every project from IndexedDB, with an in-memory fallback.
async function readProjectsFromDb() {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(PROJECT_STORE, 'readonly');
      const request = transaction.objectStore(PROJECT_STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    reportStorageError(error);
    return memoryGet('gooseyard:v1:projects:list') || [];
  }
}

// Persist a project only when the incoming timestamp is not older than the stored version.
async function projectsSave(project) {
  if (!project || !project.id) throw new Error('Project ID is required');
  const saved = { ...project, updatedAt: Number(project.updatedAt || Date.now()) };
  ensureTree(saved);
  const validationError = validateProject(saved);
  if (validationError) throw new Error(validationError);
  try {
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(PROJECT_STORE, 'readwrite');
      const store = transaction.objectStore(PROJECT_STORE);
      const existingRequest = store.get(saved.id);
      existingRequest.onsuccess = () => {
        const existing = existingRequest.result;
        if (existing && Number(existing.updatedAt || 0) > saved.updatedAt) {
          reject({ name: 'GooseyardConflict', existing, incoming: saved });
          return;
        }
        store.put(saved);
      };
      transaction.oncomplete = () => resolve(saved);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (error) {
    if (error?.name === 'GooseyardConflict') throw error;
    reportStorageError(error);
  }

  memory.set(`gooseyard:v1:project:${saved.id}`, saved);
  const prevList = memoryGet('gooseyard:v1:projects:list');
  if (Array.isArray(prevList)) {
    const idx = prevList.findIndex((item) => item?.id === saved.id);
    const nextList = idx >= 0
      ? prevList.map((item, i) => (i === idx ? saved : item))
      : [...prevList, saved];
    memory.set('gooseyard:v1:projects:list', nextList);
  }
  broadcastChange('project-save', saved);
  return saved;
}

async function projectsDelete(id) {
  try {
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(PROJECT_STORE, 'readwrite');
      transaction.objectStore(PROJECT_STORE).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } catch (error) {
    reportStorageError(error);
  }
  memory.delete(`gooseyard:v1:project:${id}`);
  const cachedList = memoryGet('gooseyard:v1:projects:list');
  if (Array.isArray(cachedList)) {
    memory.set('gooseyard:v1:projects:list', cachedList.filter((item) => item?.id !== id));
  }
  broadcastChange('project-delete', { id });
}

export const projects = {
  list: readProjectsFromDb,
  get: async (id) => {
    try {
      const db = await openDatabase();
      return await new Promise((resolve, reject) => {
        const request = db.transaction(PROJECT_STORE, 'readonly').objectStore(PROJECT_STORE).get(id);
        request.onsuccess = () => resolve(request.result || memoryGet(`gooseyard:v1:project:${id}`));
        request.onerror = () => reject(request.error);
      });
    } catch (error) {
      reportStorageError(error);
      return memoryGet(`gooseyard:v1:project:${id}`);
    }
  },
  save: projectsSave,
  delete: projectsDelete,
  versions: async (projectId) => {
    const project = await readProjectsFromDb().then((items) => items.find((item) => item.id === projectId));
    return project?.history || memoryGet(`gooseyard:v1:project:${projectId}`)?.history || [];
  }
};

// Save a small namespaced value to localStorage.
export async function set(key, value) {
  const namespaced = key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
  memory.set(namespaced, value);
  try {
    localStorage.setItem(namespaced, JSON.stringify(value));
    await requestPersistenceOnce();
  } catch (error) {
    reportStorageError(error);
  }
  broadcastChange('set', { key: namespaced, value });
  return value;
}

// Read a namespaced value from localStorage, falling back to memory.
export async function get(key, fallback) {
  const namespaced = key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
  try {
    const raw = localStorage.getItem(namespaced);
    if (raw === null) return memoryGet(namespaced) ?? fallback;
    const value = JSON.parse(raw);
    memory.set(namespaced, value);
    return value;
  } catch (error) {
    reportStorageError(error);
    return memoryGet(namespaced) ?? fallback;
  }
}

// Remove a namespaced value.
export async function remove(key) {
  const namespaced = key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
  memory.delete(namespaced);
  try {
    localStorage.removeItem(namespaced);
  } catch (error) {
    reportStorageError(error);
  }
  broadcastChange('remove', { key: namespaced });
}

// List namespaced keys or values by prefix.
export async function list(prefix = '') {
  const namespacedPrefix = prefix.startsWith(PREFIX) ? prefix : `${PREFIX}${prefix}`;
  const entries = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(namespacedPrefix)) {
        entries.push({ key, value: await get(key) });
      }
    }
  } catch (error) {
    reportStorageError(error);
  }
  return entries;
}

// Ask the browser to protect storage after the first successful save.
export async function requestPersistenceOnce() {
  if (persistenceRequested) return null;
  persistenceRequested = true;
  if (!navigator.storage?.persist) return null;
  try {
    return await navigator.storage.persist();
  } catch (error) {
    reportStorageError(error);
    return false;
  }
}

// Return browser persistence and quota information for the Data and storage screen.
export async function storageStatus() {
  let persisted = null;
  let estimate = { usage: 0, quota: 0 };
  try {
    if (navigator.storage?.persisted) persisted = await navigator.storage.persisted();
    if (navigator.storage?.estimate) estimate = await navigator.storage.estimate();
  } catch (error) {
    reportStorageError(error);
  }
  return { persisted, usage: estimate.usage || 0, quota: estimate.quota || 0 };
}

// Migrate legacy and fake-v0 keys into the v1 namespace.
async function migrateLegacyData() {
  const legacyKeys = ['gooseyard.network', 'gooseyard.wallet', 'gooseyard.wallet.network', 'gooseyard.backendUrl', 'gooseyard.projects'];
  try {
    for (const oldKey of legacyKeys) {
      const oldValue = localStorage.getItem(oldKey);
      if (oldValue === null) continue;
      if (oldKey === 'gooseyard.network' || oldKey === 'gooseyard.wallet.network') {
        await set('settings.network', oldValue);
      } else if (oldKey === 'gooseyard.wallet') {
        await set('wallet.wasConnectedAddress', oldValue);
      } else if (oldKey === 'gooseyard.backendUrl') {
        await remove('settings.backendUrl');
      } else if (oldKey === 'gooseyard.projects') {
        try {
          const oldProjects = JSON.parse(oldValue);
          if (Array.isArray(oldProjects)) {
            for (const project of oldProjects) await projects.save(project);
          }
        } catch (_error) { /* Leave malformed legacy project data untouched. */ }
      }
      localStorage.removeItem(oldKey);
    }
  } catch (error) {
    reportStorageError(error);
  }
}

// Run one startup migration and initialize defaults only once.
export async function initialize() {
  try {
    const rawVersion = localStorage.getItem(SCHEMA_KEY);
    const version = rawVersion ? Number(JSON.parse(rawVersion)) : 0;
    if (version < CURRENT_SCHEMA_VERSION) await migrateLegacyData();
    await set('schema', CURRENT_SCHEMA_VERSION);
  } catch (error) {
    reportStorageError(error);
  }

  try {
    const selected = await get('settings.network', 'testnet');
    if (selected !== 'testnet' && selected !== 'mainnet') await set('settings.network', 'testnet');
  } catch (error) {
    reportStorageError(error);
  }

  installCrossTabListeners();
}

let broadcastChannel = null;
function getBroadcastChannel() {
  if (!('BroadcastChannel' in window)) return null;
  if (!broadcastChannel) broadcastChannel = new BroadcastChannel('gooseyard:v1:changes');
  return broadcastChannel;
}

function broadcastChange(type, payload) {
  getBroadcastChannel()?.postMessage({ type, payload, source: crypto.randomUUID?.() || String(Date.now()) });
}

function installCrossTabListeners() {
  window.addEventListener('storage', (event) => {
    if (!event.key?.startsWith(PREFIX)) return;
    subscribers.forEach((callback) => callback({ type: 'storage', key: event.key, value: event.newValue }));
  });

  getBroadcastChannel()?.addEventListener('message', (event) => {
    subscribers.forEach((callback) => callback(event.data));
  });
}

export function subscribe(callback) {
  subscribers.add(callback);
  return () => subscribers.delete(callback);
}

export const storage = { get, set, remove, list, projects, initialize, storageStatus, subscribe };

// Session storage helpers

export async function sessionSet(key, value) {
  const namespaced = key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
  try { sessionStorage.setItem(namespaced, JSON.stringify(value)); } catch (error) { reportStorageError(error); }
  memory.set(namespaced, value);
}

export async function sessionGet(key, fallback) {
  const namespaced = key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
  try {
    const raw = sessionStorage.getItem(namespaced);
    if (raw !== null) return JSON.parse(raw);
  } catch (error) { reportStorageError(error); }
  return memoryGet(namespaced) ?? fallback;
}

export async function sessionRemove(key) {
  const namespaced = key.startsWith(PREFIX) ? key : `${PREFIX}${key}`;
  memory.delete(namespaced);
  try { sessionStorage.removeItem(namespaced); } catch (error) { reportStorageError(error); }
}
