import {
  DEFAULT_NETWORK_KEY,
  NETWORKS,
  getNetwork,
  getNetworkByChainId,
} from "./config/networks.js";
import * as storage from "./storage.js";

const STORAGE_NETWORK = "settings.network";
const STORAGE_CONNECTED = "wallet.wasConnected";

async function safeGet(key, fallback) {
  return storage.get(key, fallback);
}

async function safeSet(key, value) {
  await storage.set(key, value);
}

async function safeRemove(key) {
  await storage.remove(key);
}

function readAccount(response) {
  if (!response || typeof response !== "object") return null;
  const data = response.data || response;
  return {
    address: data.address || data.account?.address || "",
    chainId: data.chainId || data.chain_id || data.chainID || "",
    coins: data.coins || data.balance || "",
  };
}

function friendlyError(error, fallback = "The Adena request failed.") {
  if (!error) return fallback;
  const text =
    typeof error === "string"
      ? error
      : error.message || error.error || fallback;
  const lower = String(text).toLowerCase();
  if (
    lower.includes("reject") ||
    lower.includes("cancel") ||
    lower.includes("denied")
  )
    return "You rejected the Adena request.";
  if (lower.includes("lock") || lower.includes("password"))
    return "Adena may be locked. Unlock it and try again.";
  if (lower.includes("not established") || lower.includes("1000"))
    return "Adena is not established for this site. Connect again.";
  if (lower.includes("no account") || lower.includes("account"))
    return "No Adena account is selected.";
  if (lower.includes("network"))
    return "Adena could not switch or add that network.";
  if (lower.includes("timeout")) return "The Adena request timed out.";
  return String(text).slice(0, 300);
}

const state = {
  installed: false,
  connected: false,
  address: "",
  walletChainId: "",
  selectedNetwork: DEFAULT_NETWORK_KEY,
  status: "idle",
  error: "",
};

safeGet(STORAGE_NETWORK, DEFAULT_NETWORK_KEY).then((storedNetwork) => {
  if (NETWORKS[storedNetwork]) setState({ selectedNetwork: storedNetwork });
});

const subscribers = new Set();
let eventHandlersInstalled = false;

function emit() {
  const snapshot = { ...state };
  subscribers.forEach((callback) => {
    try {
      callback(snapshot);
    } catch (_error) {
      /* Do not break wallet state on a UI callback. */
    }
  });
}

function setState(patch) {
  Object.assign(state, patch);
  emit();
}

export async function detect() {
  if (window.adena) {
    setState({
      installed: true,
      status: state.connected ? "connected" : "idle",
    });
    installEvents();
    return true;
  }

  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (window.adena) {
      setState({
        installed: true,
        status: state.connected ? "connected" : "idle",
      });
      installEvents();
      return true;
    }
  }

  setState({ installed: false, status: "missing", error: "" });
  return false;
}

function installEvents() {
  if (!window.adena?.On || eventHandlersInstalled) return;
  eventHandlersInstalled = true;

  try {
    window.adena.On("changedAccount", async (address) => {
      if (!address) {
        setState({
          connected: false,
          address: "",
          status: "disconnected",
          error: "No Adena account is selected.",
        });
        return;
      }
      try {
        const accountResponse = await window.adena.GetAccount();
        const account = readAccount(accountResponse);
        setState({
          connected: Boolean(account?.address),
          address: account?.address || String(address),
          walletChainId: account?.chainId || state.walletChainId,
          status: "connected",
          error: "",
        });
      } catch (_error) {
        setState({
          connected: true,
          address: String(address),
          status: "connected",
          error: "",
        });
      }
    });
  } catch (_error) {
    /* Adena versions differ; GetAccount remains the fallback. */
  }

  try {
    window.adena.On("changedNetwork", (network) => {
      const chainId =
        typeof network === "string"
          ? network
          : network?.chainId || network?.chain_id || "";
      setState({
        walletChainId: chainId,
        status: chainId ? "connected" : state.status,
      });
    });
  } catch (_error) {
    /* Adena versions differ; GetAccount remains the fallback. */
  }
}

export async function connect() {
  if (!(await detect())) {
    setState({ status: "missing", error: "Adena is not installed." });
    return { ok: false, error: "Adena is not installed." };
  }

  setState({ status: "connecting", error: "" });

  try {
    const establish = await window.adena.AddEstablish("Gooseyard");
    const establishFailure = establish && establish.status === "failure";
    const alreadyEstablished =
      establish?.type === "CONNECTION_ALREADY_ESTABLISHED" ||
      /already/i.test(establish?.message || "");
    if (establishFailure && !alreadyEstablished) {
      throw new Error(
        establish.message || "Adena did not establish the site connection.",
      );
    }

    const accountResponse = await window.adena.GetAccount();
    if (accountResponse?.status === "failure")
      throw new Error(
        accountResponse.message || "No Adena account is selected.",
      );

    const account = readAccount(accountResponse);
    if (!account?.address) throw new Error("No Adena account is selected.");

    let chainId = account.chainId;
    const selected = getNetwork(state.selectedNetwork);

    if (chainId !== selected.chainId) {
      let switched = false;
      try {
        if (typeof window.adena.SwitchNetwork === "function") {
          const switchResponse = await window.adena.SwitchNetwork(
            selected.chainId,
          );
          switched =
            switchResponse?.status !== "failure" &&
            (switchResponse?.code === 0 || !switchResponse?.code);
        }
      } catch (_error) {
        switched = false;
      }

      if (!switched && typeof window.adena.AddNetwork === "function") {
        try {
          const addResponse = await window.adena.AddNetwork({
            chainId: selected.chainId,
            chainName: selected.label,
            rpcUrl: selected.rpc,
          });
          if (
            addResponse?.status !== "failure" &&
            typeof window.adena.SwitchNetwork === "function"
          ) {
            const switchResponse = await window.adena.SwitchNetwork(
              selected.chainId,
            );
            switched = switchResponse?.status !== "failure";
          }
        } catch (_error) {
          switched = false;
        }
      }

      if (!switched) {
        const accountAgain = readAccount(await window.adena.GetAccount());
        chainId = accountAgain?.chainId || chainId;
      }

      if (chainId !== selected.chainId) {
        const walletLabel =
          getNetworkByChainId(chainId)?.label ||
          chainId ||
          "an unknown network";
        const message = `Adena is on ${walletLabel}. Switch Adena to ${selected.label} to continue.`;
        setState({
          connected: false,
          address: account.address,
          walletChainId: chainId,
          status: "wrong-network",
          error: message,
        });
        return { ok: false, error: message };
      }
    }

    await safeSet(STORAGE_CONNECTED, "1");


    setState({
      connected: true,
      address: account.address,
      walletChainId: chainId,
      status: "connected",
      error: "",
    });
    return { ok: true, address: account.address, chainId };
  } catch (error) {
    const message = friendlyError(error);
    setState({ status: "error", error: message, connected: false });
    return { ok: false, error: message };
  }
}

export async function disconnect() {
  await safeRemove(STORAGE_CONNECTED);
  setState({
    connected: false,
    address: "",
    walletChainId: "",
    status: "disconnected",
    error: "Disconnected from Adena.",
  });
  return { ok: true, status: "disconnected" };
}

export async function switchNetwork(key) {
  if (!NETWORKS[key]) {
    setState({ error: "Unsupported network." });
    return { ok: false, error: "Unsupported network." };
  }

  const selected = NETWORKS[key];
  setState({ selectedNetwork: key, error: "" });
  await safeSet(STORAGE_NETWORK, key);

  if (!state.connected || !window.adena)
    return { ok: true, selectedNetwork: key };

  try {
    let switched = false;
    if (typeof window.adena.SwitchNetwork === "function") {
      const response = await window.adena.SwitchNetwork(selected.chainId);
      switched = response?.status !== "failure";
    }

    if (!switched && typeof window.adena.AddNetwork === "function") {
      const addResponse = await window.adena.AddNetwork({
        chainId: selected.chainId,
        chainName: selected.label,
        rpcUrl: selected.rpc,
      });
      if (
        addResponse?.status !== "failure" &&
        typeof window.adena.SwitchNetwork === "function"
      ) {
        const switchResponse = await window.adena.SwitchNetwork(
          selected.chainId,
        );
        switched = switchResponse?.status !== "failure";
      }
    }

    const accountResponse = await window.adena.GetAccount();
    const account = readAccount(accountResponse);
    if (account?.chainId !== selected.chainId) {
      const walletLabel =
        getNetworkByChainId(account?.chainId)?.label ||
        account?.chainId ||
        "an unknown network";
      const message = `Adena is on ${walletLabel}. Switch Adena to ${selected.label} to continue.`;
      setState({
        selectedNetwork: account?.chainId
          ? getNetworkByChainId(account.chainId)?.key || key
          : state.selectedNetwork,
        walletChainId: account?.chainId || "",
        status: "wrong-network",
        error: message,
      });
      if (getNetworkByChainId(account?.chainId))
        safeSet(STORAGE_NETWORK, getNetworkByChainId(account.chainId).key);
      return { ok: false, error: message };
    }

    setState({
      walletChainId: account.chainId,
      status: "connected",
      error: "",
    });
    return { ok: true, selectedNetwork: key };
  } catch (error) {
    const message = friendlyError(error, "Adena rejected the network switch.");
    setState({ status: "wrong-network", error: message });
    return { ok: false, error: message };
  }
}

export function getState() {
  return { ...state };
}

export function subscribe(callback) {
  subscribers.add(callback);
  callback({ ...state });
  return () => subscribers.delete(callback);
}

export async function recheckWasConnected() {
  if ((await safeGet(STORAGE_CONNECTED, "")) !== "1") return;
  if (!(await detect())) return;
  try {
    const accountResponse = await window.adena.GetAccount();
    if (accountResponse?.status === "failure") {
      setState({
        connected: false,
        address: "",
        walletChainId: "",
        status: "disconnected",
        error: "",
      });
      return;
    }
    const account = readAccount(accountResponse);
    if (account?.address) {
      setState({
        connected: true,
        address: account.address,
        walletChainId: account.chainId,
        status: "connected",
        error: "",
      });
      installEvents();
    }
  } catch (error) {
    setState({
      connected: false,
      status: "disconnected",
      error: friendlyError(error),
    });
  }
}

export async function signAndBroadcast(messages, opts = {}) {
  const expectedChainId =
    opts.chainId || getNetwork(state.selectedNetwork).chainId;
  const account = await window.adena?.GetAccount?.();
  const current = readAccount(account);

  if (!state.installed)
    return { ok: false, txHash: "", error: "Adena is not installed." };
  if (!state.connected || !state.address)
    return { ok: false, txHash: "", error: "Connect your wallet." };
  if (!current?.chainId || current.chainId !== expectedChainId) {
    const actual = current?.chainId || "";
    setState({
      walletChainId: actual,
      status: "wrong-network",
      error: `Adena is on ${getNetworkByChainId(actual)?.label || actual || "an unknown network"}. Switch Adena to ${getNetworkByChainId(expectedChainId)?.label || expectedChainId}.`,
    });
    return { ok: false, txHash: "", error: "Wallet is on the wrong network." };
  }

  if (typeof window.adena?.DoContract !== "function") {
    return {
      ok: false,
      txHash: "",
      error: "This Adena version does not provide DoContract.",
    };
  }

  const request = {
    messages: Array.isArray(messages) ? messages : [],
    memo: opts.memo || "",
  };
  // Adena may show these as popup fee fields. Never persist or log the payload.
  if (opts.gasWanted) request.gasWanted = String(opts.gasWanted);
  if (opts.gasFee) request.gasFee = String(opts.gasFee);

  let timeoutId;
  try {
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(
        () =>
          reject(new Error("The Adena request timed out after 60 seconds.")),
        60000,
      );
    });
    const response = await Promise.race([
      window.adena.DoContract(request),
      timeout,
    ]);
    clearTimeout(timeoutId);

    if (response?.status === "failure" || response?.code !== 0) {
      return {
        ok: false,
        txHash: "",
        error: response?.message || "Transaction failed.",
      };
    }

    const txHash = response?.data?.hash || response?.hash || "";
    return { ok: true, txHash, error: "" };
  } catch (error) {
    clearTimeout(timeoutId);
    return {
      ok: false,
      txHash: "",
      error: friendlyError(error, "Transaction failed."),
    };
  }
}

// Initialize detection and silent reconnection once, with no wallet popup.
detect().then(() => recheckWasConnected());
