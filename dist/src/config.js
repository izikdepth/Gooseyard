export const DEFAULT_RPC_URL = 'https://rpc.onyx.testnets.gno.land:443';
export const DEFAULT_CHAIN_ID = 'onyx-1';
export const DEFAULT_ALLOWED_REALMS = 'gno.land/r/g1ut6uspuh73e02yauxpmyt8g3wwddaq8utagvm3/invoices';
export const DEFAULT_ALLOWED_FUNCS = [
    'IsOverdue',
    'OutstandingFrom',
    'OverdueFrom',
    'HasOverdueFrom',
    'InvoiceInfo',
    'Outstanding',
    'Memo',
    'StatusOf',
    'HasInvoice',
    'OpenOf',
    'RecordsOf',
    'IssuedOf',
    'BalanceOf',
    'Address',
    'Height',
    'Render',
    'Records',
    'Issuers',
    'NextID',
    'SettledTotal',
    'FeesAccrued',
    'Liabilities',
    'Held',
    'Surplus'
];
export const DEFAULT_ALLOWED_FUNCS_CSV = DEFAULT_ALLOWED_FUNCS.join(',');
export const DISALLOWED_WRITE_FUNCS = [
    'Issue',
    'Pay',
    'Void',
    'Release',
    'Claim',
    'WithdrawFees',
    'SweepSurplus'
];
export const ADDRESS_RE = /^g1[a-z0-9]{38}$/;
export function parseCsv(value, fallback) {
    const source = (value ?? fallback).trim();
    if (!source)
        return [];
    return source
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
}
export function getConfig() {
    return {
        rpcUrl: process.env.GNO_RPC_URL ?? DEFAULT_RPC_URL,
        chainId: process.env.GNO_CHAIN_ID ?? DEFAULT_CHAIN_ID,
        rpcTimeoutMs: Number(process.env.GNO_RPC_TIMEOUT_MS ?? '10000'),
        allowedRealms: parseCsv(process.env.GNO_ALLOWED_REALMS, DEFAULT_ALLOWED_REALMS),
        allowedFuncs: parseCsv(process.env.GNO_ALLOWED_FUNCS, DEFAULT_ALLOWED_FUNCS_CSV)
    };
}
export function ensureRealmAllowed(realm) {
    const normalized = realm.trim();
    if (!normalized) {
        throw new Error('realm is required');
    }
    const { allowedRealms } = getConfig();
    if (!allowedRealms.includes(normalized)) {
        throw new Error(`Realm '${normalized}' is not on the allowlist. Allowed: ${allowedRealms.join(', ') || 'none'}`);
    }
    return normalized;
}
export function validateAddress(value) {
    const trimmed = value.trim();
    if (!ADDRESS_RE.test(trimmed)) {
        throw new Error(`Address '${trimmed}' must match ^g1[a-z0-9]{38}$`);
    }
    return trimmed;
}
export function parseFunctionSignature(signature) {
    const trimmed = signature.trim();
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\((.*)\)\s*$/.exec(trimmed);
    if (!match) {
        return { name: null, firstParam: null };
    }
    const [, name, params] = match;
    const firstParam = params
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)[0] ?? null;
    return { name, firstParam };
}
export function validateEvalExpression(expression) {
    const trimmed = expression.trim();
    if (!trimmed) {
        throw new Error('expression is required');
    }
    if (/;|--|\$\{|`/.test(trimmed)) {
        throw new Error('Unsafe expression rejected');
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\((.*)\)\s*$/.exec(trimmed);
    if (!match) {
        throw new Error('expression must look like FunctionName(args)');
    }
    const [, funcName, argsText] = match;
    const args = argsText
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    for (const arg of args) {
        if (/^-\d+(?:\.\d+)?$/.test(arg)) {
            throw new Error(`Negative numeric argument '${arg}' is not allowed in read-only calls.`);
        }
    }
    const { allowedFuncs } = getConfig();
    if (!allowedFuncs.includes(funcName)) {
        throw new Error(`Function '${funcName}' is not allowlisted. Allowed: ${allowedFuncs.join(', ') || 'none'}`);
    }
    return trimmed;
}
export function guardAllowlistAgainstCurRealm(functionSignatures, allowlist = getConfig().allowedFuncs) {
    const allowSet = new Set(allowlist);
    for (const signature of functionSignatures) {
        const parsed = parseFunctionSignature(signature);
        if (!parsed.name || !parsed.firstParam)
            continue;
        if (parsed.firstParam === 'cur realm' && allowSet.has(parsed.name)) {
            throw new Error(`Allowlisted function '${parsed.name}' has a 'cur realm' first parameter and is forbidden.`);
        }
    }
    for (const signature of functionSignatures) {
        const parsed = parseFunctionSignature(signature);
        if (!parsed.name || !parsed.firstParam)
            continue;
        if (parsed.firstParam === 'cur realm' && allowSet.has(parsed.name)) {
            throw new Error(`Function '${parsed.name}' with 'cur realm' is not allowed on the read-only allowlist.`);
        }
    }
}
export function parseGnoFunctionNames(raw) {
    const text = String(raw ?? '').trim();
    if (!text)
        return [];
    try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
            return parsed.flatMap((entry) => parseGnoFunctionNames(String(entry)));
        }
        if (parsed && typeof parsed === 'object') {
            const values = Object.values(parsed);
            return values.flatMap((entry) => parseGnoFunctionNames(String(entry)));
        }
    }
    catch {
        // fall through to regex parsing below
    }
    const matches = [...text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)];
    return matches.map((match) => match[1]);
}
