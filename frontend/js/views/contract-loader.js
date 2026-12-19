import { getContractAbi, evalContract, getTx } from "../api.js";
import * as wallet from "../wallet.js";
import { getNetwork, getTransactionExplorerUrl } from "../config/networks.js";

const INT_RE = /^-?\d+$/;
const UINT_RE = /^\d+$/;
const ADDR_RE = /^g1[a-z0-9]{30,60}$/;

// Build a Gno expression literal for vm/qeval from a typed form value.
export function exprLiteral(type, raw) {
  const value = String(raw ?? "").trim();
  if (/^u?int(8|16|32|64)?$/.test(type) || type === "uint" || type === "int") {
    const unsigned = type.startsWith("u");
    if (!(unsigned ? UINT_RE : INT_RE).test(value)) throw new Error(`Expected ${type}`);
    return value;
  }
  if (type === "bool") {
    if (value !== "true" && value !== "false") throw new Error("Expected true or false");
    return value;
  }
  if (type === "address") {
    if (!ADDR_RE.test(value)) throw new Error("Expected a g1… address");
    return `address(${JSON.stringify(value)})`;
  }
  if (type === "string") return JSON.stringify(String(raw ?? ""));
  if (!value) throw new Error(`Expected ${type} expression`);
  return value; // advanced types: raw Gno expression
}

// MsgCall arguments are plain strings.
export function txArg(type, raw) {
  exprLiteral(type, raw); // validate
  return type === "string" ? String(raw ?? "") : String(raw).trim();
}

export function buildCallExpr(fn, values) {
  const args = fn.params.map((p, i) => exprLiteral(p.type, values[i]));
  return `${fn.name}(${args.join(",")})`;
}

export function normalizeAbi(payload) {
  return (payload?.functions || [])
    .map((f) => ({
      name: f.FuncName || f.name || "",
      params: (f.Params || f.params || []).map((p, i) => ({
        name: p.Name || p.name || `arg${i}`,
        type: p.Type || p.type || "string",
      })),
      results: (f.Results || f.results || []).map((p) => p.Type || p.type || ""),
    }))
    .filter((f) => f.name);
}

const READ_HINT = /^(get|render|is|has|list|view|query|balance|owner|total|count|name|symbol|decimals|allowance|read|find|search|show)/i;
const COIN_RE = /^\d+ugnot(,\d+ugnot)*$/;
const RECENT_KEY = "gooseyard.abi.recent";

export function looksReadOnly(name) {
  return READ_HINT.test(name);
}

function loadRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]").filter((x) => typeof x === "string"); } catch (_e) { return []; }
}
function saveRecent(path) {
  try {
    const next = [path, ...loadRecent().filter((p) => p !== path)].slice(0, 8);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch (_e) {}
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function renderFunction(fn, ctx) {
  const readOnly = looksReadOnly(fn.name);
  const card = el("details", "abi-fn");
  card.dataset.name = fn.name.toLowerCase();
  const summary = el("summary", "abi-fn-summary");
  summary.append(
    el("span", `abi-badge ${readOnly ? "read" : "write"}`, readOnly ? "read" : "write"),
    el("strong", "", fn.name),
    el("span", "abi-sig", `(${fn.params.map((p) => `${p.name} ${p.type}`).join(", ")})${fn.results.length ? " → " + fn.results.join(", ") : ""}`),
  );
  const form = el("div", "abi-fn-form");
  const inputs = fn.params.map((p) => {
    const label = el("label", "abi-field");
    label.append(el("span", "", `${p.name} (${p.type})`));
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = p.type;
    input.autocomplete = "off";
    input.spellcheck = false;
    label.appendChild(input);
    form.appendChild(label);
    return input;
  });
  let sendInput = null;
  {
    const label = el("label", "abi-field");
    label.append(el("span", "", "send coins (optional, e.g. 1000000ugnot — transactions only)"));
    sendInput = document.createElement("input");
    sendInput.type = "text";
    sendInput.placeholder = "0ugnot";
    sendInput.autocomplete = "off";
    label.appendChild(sendInput);
    const adv = el("details", "abi-advanced");
    adv.append(el("summary", "", "Advanced"), label);
    form.appendChild(adv);
  }
  const out = el("pre", "abi-output");
  out.hidden = true;
  const show = (text, kind) => {
    out.hidden = false;
    out.textContent = text;
    out.className = `abi-output ${kind || ""}`;
  };
  const values = () => inputs.map((i) => i.value);
  const queryBtn = el("button", `button ${readOnly ? "button-primary" : "button-secondary"} button-small`, "Query (read)");
  queryBtn.type = "button";
  const txBtn = el("button", `button ${readOnly ? "button-secondary" : "button-primary"} button-small`, "Send transaction");
  txBtn.type = "button";
  const copyBtn = el("button", "button button-secondary button-small", "Copy call");
  copyBtn.type = "button";

  async function runQuery() {
    try {
      const expr = buildCallExpr(fn, values());
      queryBtn.disabled = true;
      show("Querying…");
      const res = await evalContract(ctx.network(), ctx.pkgpath(), expr);
      show(res.result || "(empty result)", "ok");
    } catch (error) {
      show(error.message, "abi-error");
    } finally {
      queryBtn.disabled = false;
    }
  }
  queryBtn.addEventListener("click", runQuery);
  inputs.forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") runQuery(); }));

  copyBtn.addEventListener("click", async () => {
    try {
      const expr = buildCallExpr(fn, values());
      await navigator.clipboard.writeText(`${ctx.pkgpath()}.${expr}`);
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy call"; }, 1200);
    } catch (error) {
      show(error.message, "abi-error");
    }
  });

  txBtn.addEventListener("click", async () => {
    try {
      const args = fn.params.map((p, i) => txArg(p.type, values()[i]));
      const send = (sendInput?.value || "").trim().replace(/^0ugnot$/, "");
      if (send && !COIN_RE.test(send)) throw new Error("Send coins must look like 1000000ugnot.");
      const selected = getNetwork(ctx.networkKey());
      txBtn.disabled = true;
      show("Connecting wallet…");
      if (!wallet.getState().connected || !wallet.getState().address) {
        const conn = await wallet.connect();
        if (!conn.ok) throw new Error(conn.error || "Connect your Adena wallet.");
      }
      if (wallet.getState().walletChainId !== selected.chainId) {
        const sw = await wallet.switchNetwork(selected.key);
        if (!sw.ok || wallet.getState().walletChainId !== selected.chainId) throw new Error(sw.error || `Switch Adena to ${selected.label}.`);
      }
      show("Waiting for Adena approval…");
      const res = await wallet.signAndBroadcast(
        [{ type: "/vm.m_call", value: { caller: wallet.getState().address, send, pkg_path: ctx.pkgpath(), func: fn.name, args } }],
        { chainId: selected.chainId, memo: "gooseyard", gasWanted: "10000000", gasFee: "1000000ugnot" },
      );
      if (!res.ok) throw new Error(res.error);
      const url = getTransactionExplorerUrl(selected.key, res.txHash);
      const base = `Submitted. Tx: ${res.txHash || "unknown"}${url ? "\n" + url : ""}`;
      show(`${base}\nConfirming…`, "ok");
      for (let i = 0; i < 20 && res.txHash; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const t = await getTx(ctx.network(), res.txHash);
          if (t.status === "confirmed") {
            const r = t.transaction?.tx_result || t.transaction?.result || {};
            const failed = r.ResponseBase?.Error || r.error;
            show(`${base}\n${failed ? "Failed on-chain: " + (r.ResponseBase?.Log || r.log || "see explorer") : "Confirmed ✓"}`, failed ? "abi-error" : "ok");
            return;
          }
        } catch (_e) {}
      }
      if (res.txHash) show(`${base}\nStill pending — check the explorer.`, "ok");
    } catch (error) {
      show(error.message, "abi-error");
    } finally {
      txBtn.disabled = false;
    }
  });

  const actions = el("div", "abi-actions");
  actions.append(queryBtn, txBtn, copyBtn);
  form.append(actions, out);
  card.append(summary, form);
  // Parameterless read functions open straight away for one-click use.
  return card;
}

// Mounts a "Load contract" panel into `root`.
export function mountContractLoader(root, { getNetworkKey, initialPath = "" }) {
  root.innerHTML = "";
  const heading = el("h3", "", "Load contract");
  const note = el("small", "field-note", "Load a deployed realm's live on-chain ABI and interact with its exported functions.");
  const row = el("div", "abi-load-row");
  const pathInput = document.createElement("input");
  pathInput.type = "text";
  pathInput.id = "abi-package-path";
  pathInput.placeholder = "gno.land/r/<namespace>/<realm>";
  pathInput.value = initialPath;
  pathInput.setAttribute("aria-label", "Realm package path");
  pathInput.setAttribute("list", "abi-recent");
  pathInput.autocomplete = "off";
  const recent = document.createElement("datalist");
  recent.id = "abi-recent";
  const fillRecent = () => { recent.replaceChildren(...loadRecent().map((p) => { const o = document.createElement("option"); o.value = p; return o; })); };
  fillRecent();
  const loadBtn = el("button", "button button-secondary", "Load");
  loadBtn.type = "button";
  row.append(pathInput, recent, loadBtn);
  const status = el("p", "field-note abi-status");
  status.setAttribute("role", "status");
  const tools = el("div", "abi-tools");
  tools.hidden = true;
  const filter = document.createElement("input");
  filter.type = "search";
  filter.placeholder = "Filter functions…";
  filter.setAttribute("aria-label", "Filter functions");
  const links = el("span", "abi-links");
  const copyAbi = el("button", "button button-secondary button-small", "Copy ABI JSON");
  copyAbi.type = "button";
  tools.append(filter, copyAbi, links);
  const list = el("div", "abi-list");
  root.append(heading, note, row, status, tools, list);

  let loadedPath = "";
  let loadedNet = "";
  let lastPayload = null;
  const chainId = () => (getNetworkKey() === "mainnet" ? "gnoland-1" : "onyx-1");
  const ctx = { network: () => loadedNet || chainId(), networkKey: () => (loadedNet === "gnoland-1" ? "mainnet" : "testnet"), pkgpath: () => loadedPath };

  filter.addEventListener("input", () => {
    const q = filter.value.trim().toLowerCase();
    list.querySelectorAll(".abi-fn").forEach((n) => { n.hidden = q && !n.dataset.name.includes(q); });
  });
  copyAbi.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(lastPayload, null, 2));
      copyAbi.textContent = "Copied";
      setTimeout(() => { copyAbi.textContent = "Copy ABI JSON"; }, 1200);
    } catch (_e) {}
  });

  let seq = 0;
  async function load() {
    const path = pathInput.value.trim().replace(/^https?:\/\/gno\.land\//, "gno.land/").replace(/\/+$/, "");
    pathInput.value = path;
    list.replaceChildren();
    tools.hidden = true;
    if (!/^gno\.land\/[rp]\/[\w./-]+$/.test(path)) { status.textContent = "Enter a path like gno.land/r/<namespace>/<realm>."; return; }
    const mine = ++seq;
    loadBtn.disabled = true;
    status.textContent = `Loading ABI from ${chainId()}…`;
    try {
      const net = chainId();
      const payload = await getContractAbi(net, path);
      if (mine !== seq) return;
      const fns = normalizeAbi(payload);
      loadedPath = path;
      loadedNet = net;
      lastPayload = payload;
      saveRecent(path);
      fillRecent();
      status.textContent = fns.length
        ? `${fns.length} exported function${fns.length === 1 ? "" : "s"} · ${net}`
        : "No exported functions found.";
      // reads first, then writes; alphabetical within each group
      fns.sort((a, b) => Number(looksReadOnly(b.name)) - Number(looksReadOnly(a.name)) || a.name.localeCompare(b.name));
      fns.forEach((fn) => list.appendChild(renderFunction(fn, ctx)));
      filter.value = "";
      tools.hidden = !fns.length;
      links.replaceChildren();
      const web = el("a", "", "View on gno.land ↗");
      web.href = `https://${net === "gnoland-1" ? "gno.land" : "onyx.testnets.gno.land"}/${path.replace(/^gno\.land\//, "")}`;
      web.target = "_blank";
      web.rel = "noopener noreferrer";
      links.appendChild(web);
    } catch (error) {
      if (mine !== seq) return;
      loadedPath = "";
      status.textContent = /not found|does not exist|unknown package/i.test(error.message)
        ? `No package found at ${path} on ${chainId()}. Check the path and selected network.`
        : error.message || "Could not load contract.";
    } finally {
      if (mine === seq) loadBtn.disabled = false;
    }
  }
  loadBtn.addEventListener("click", load);
  pathInput.addEventListener("keydown", (e) => { if (e.key === "Enter") load(); });
  return {
    load,
    setPath(path, { autoload = false } = {}) { pathInput.value = path; if (autoload) load(); },
    onNetworkChange() { if (pathInput.value.trim() && loadedPath) load(); },
  };
}
