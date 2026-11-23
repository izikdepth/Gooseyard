// Encrypts provider API keys only with WebCrypto; decrypted keys stay in memory.
import * as storage from './storage.js';

const VAULT_KEY = 'providers.keyVault';
let passphraseForSession = '';
let sessionUnlocked = false;

async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 250000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function bytesToBase64(bytes) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function base64ToBytes(text) {
  const binary = atob(text);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function enable(passphrase) {
  if (!passphrase) throw new Error('A passphrase is required.');
  passphraseForSession = passphrase;
  sessionUnlocked = true;
  await storage.set('providers.protection', 'passphrase');
}

export async function saveEncryptedKey(providerId, apiKey) {
  if (!sessionUnlocked || !passphraseForSession) throw new Error('Unlock the key vault first.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphraseForSession, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(apiKey));
  const vault = await storage.get(VAULT_KEY, {});
  vault[providerId] = { salt: bytesToBase64(salt), iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) };
  await storage.set(VAULT_KEY, vault);
}

export async function loadEncryptedKey(providerId) {
  if (!sessionUnlocked || !passphraseForSession) return '';
  const vault = await storage.get(VAULT_KEY, {});
  const entry = vault[providerId];
  if (!entry) return '';
  const key = await deriveKey(passphraseForSession, base64ToBytes(entry.salt));
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(entry.iv) }, key, base64ToBytes(entry.ciphertext));
  return new TextDecoder().decode(plaintext);
}

export async function unlock(passphrase) {
  const vault = await storage.get(VAULT_KEY, {});
  const entries = Object.values(vault);
  if (!entries.length) {
    passphraseForSession = passphrase;
    sessionUnlocked = true;
    return true;
  }
  const entry = entries[0];
  const key = await deriveKey(passphrase, base64ToBytes(entry.salt));
  await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(entry.iv) }, key, base64ToBytes(entry.ciphertext));
  passphraseForSession = passphrase;
  sessionUnlocked = true;
  return true;
}

export async function removeEncryptedKeys() {
  await storage.remove(VAULT_KEY);
  passphraseForSession = '';
  sessionUnlocked = false;
}

export function lock() {
  passphraseForSession = '';
  sessionUnlocked = false;
}
