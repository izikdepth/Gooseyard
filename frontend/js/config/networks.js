// The only Gno networks supported by Gooseyard.
// GnoScan links use each network's chain ID in account URLs and Onyx transaction URLs.
export const NETWORKS = Object.freeze({
  testnet: Object.freeze({
    key: 'testnet',
    label: 'Testnet (Onyx)',
    chainId: 'onyx-1',
    rpc: 'https://rpc.onyx.testnets.gno.land:443',
    explorerTxUrl: 'https://gnoscan.io/transactions/details?chainId=onyx-1&txhash={txHash}',
    explorerAddressUrl: 'https://gnoscan.io/account/{address}?chainId=onyx-1',
    faucetUrl: 'https://faucet.gno.land/'
  }),
  mainnet: Object.freeze({
    key: 'mainnet',
    label: 'Mainnet',
    chainId: 'gnoland-1',
    rpc: 'https://rpc.gno.land:443',
    explorerTxUrl: 'https://gnoscan.io/transactions/details?txhash={txHash}',
    explorerAddressUrl: 'https://gnoscan.io/account/{address}?chainId=gnoland-1',
    faucetUrl: ''
  })
});

export const DEFAULT_NETWORK_KEY = 'testnet';

export function getNetwork(key) {
  return NETWORKS[key] || NETWORKS.testnet;
}

export function getNetworkByChainId(chainId) {
  return Object.values(NETWORKS).find((network) => network.chainId === chainId) || null;
}

export function getTransactionExplorerUrl(networkKey, txHash) {
  const network = getNetwork(networkKey);
  return !network.explorerTxUrl || !txHash
    ? ''
    : network.explorerTxUrl.replace('{txHash}', encodeURIComponent(txHash));
}

export function getAddressExplorerUrl(networkKey, address) {
  const network = getNetwork(networkKey);
  return !network.explorerAddressUrl || !address
    ? ''
    : network.explorerAddressUrl.replace('{address}', encodeURIComponent(address));
}
