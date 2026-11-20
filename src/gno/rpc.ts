import { getConfig } from '../config.js';

type AbciResponse = {
  result?: {
    response?: {
      ResponseBase?: {
        Error?: string | null;
        Data?: string | null;
      };
    };
  };
  error?: { message?: string };
};

function decodeAbciData(value: string | null | undefined): string {
  if (!value) return '';
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch (error) {
    throw new Error(`Failed to decode ABCI response base64 data: ${String(error)}`);
  }
}

async function abciQuery(path: string, data: string, rpcUrl = getConfig().rpcUrl): Promise<string> {
  const requestBody = JSON.stringify({
    jsonrpc: '2.0',
    id: '1',
    method: 'abci_query',
    params: {
      path,
      data: Buffer.from(data, 'utf8').toString('base64')
    }
  });

  const timeoutMs = Number(getConfig().rpcTimeoutMs ?? process.env.GNO_RPC_TIMEOUT_MS ?? '10000');

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'nubia-kit-gno-mcp/1.0.0'
        },
        body: requestBody,
        signal: AbortSignal.timeout(timeoutMs)
      });

      const text = await response.text();
      let parsed: AbciResponse;
      try {
        parsed = JSON.parse(text) as AbciResponse;
      } catch (error) {
        throw new Error(`RPC response was not valid JSON for ${path}: ${text.slice(0, 500)}`);
      }

      if (parsed.error) {
        throw new Error(`RPC error for ${path}: ${parsed.error.message ?? 'unknown error'}`);
      }

      const responseBase = parsed.result?.response?.ResponseBase ?? {};
      const errorMessage = responseBase.Error;
      if (errorMessage) {
        throw new Error(`ABCI query failed on ${path}: ${errorMessage}`);
      }

      const decoded = decodeAbciData(responseBase.Data);
      return decoded;
    } catch (error) {
      if (attempt >= 3) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }

  throw new Error(`ABCI query failed for ${path}: no response`);
}

export async function qrender(realmPath: string, renderPath = ''): Promise<string> {
  return abciQuery('vm/qrender', `${realmPath}:${renderPath}`);
}

export async function qeval(realmPath: string, expression: string): Promise<string> {
  const data = `${realmPath}.${expression}`;
  return abciQuery('vm/qeval', data);
}

export async function qfuncs(realmPath: string): Promise<string> {
  return abciQuery('vm/qfuncs', realmPath);
}

export async function qfile(pkgPath: string): Promise<string> {
  return abciQuery('vm/qfile', pkgPath);
}
