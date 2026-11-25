// Small helpers for stale results and stable finding anchors.
export function sourceHash(source) {
  let hash = 0;
  const text = String(source || "");
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
  }
  return String(hash);
}

export function truncateAddress(address) {
  if (!address) return "Wallet not connected";
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
