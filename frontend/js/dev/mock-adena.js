// Loaded only by app.js when ?mockwallet=1.
// This mock exists only for frontend testing and is never loaded in normal use.

let accountIndex = 0;
let chainId = 'onyx-1';
const accounts = [
  'g1mockaddress1234567890abcdef',
  'g1mockaddress0987654321fedcba'
];
const listeners = new Map();

function response(type, status, data = {}, message = '') {
  return {
    code: status === 'success' ? 0 : 4000,
    status,
    type,
    message,
    data
  };
}

window.adena = {
  async AddEstablish(name) {
    return response('CONNECTION_SUCCESS', 'success', {}, `Connection established for ${name}.`);
  },
  async GetAccount() {
    return response('GET_ACCOUNT', 'success', {
      address: accounts[accountIndex],
      chainId,
      coins: '1250000ugnot'
    }, 'Get account.');
  },
  async AddNetwork(network) {
    return response('ADD_NETWORK_SUCCESS', 'success', network, 'The mock network was added.');
  },
  async SwitchNetwork(nextChainId) {
    chainId = nextChainId;
    for (const callback of listeners.get('changedNetwork') || []) callback(nextChainId);
    return response('SWITCH_NETWORK_SUCCESS', 'success', { chainId: nextChainId }, 'The mock network changed.');
  },
  async DoContract(request) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    return response('TRANSACTION_SENT', 'success', {
      hash: `MOCK${Date.now()}TX`,
      height: '12345'
    }, 'The mock transaction was submitted.');
  },
  On(key, callback) {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(callback);
  },
  Off(key, callback) {
    listeners.get(key)?.delete(callback);
  },
  mockChangeAccount() {
    accountIndex = (accountIndex + 1) % accounts.length;
    for (const callback of listeners.get('changedAccount') || []) callback(accounts[accountIndex]);
  }
};
