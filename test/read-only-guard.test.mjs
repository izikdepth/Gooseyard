import test from 'node:test';
import assert from 'node:assert/strict';

import { validateAddress, validateEvalExpression } from '../dist/src/config.js';

const writeFuncs = [
  'Issue',
  'Pay',
  'Void',
  'Release',
  'Claim',
  'WithdrawFees',
  'SweepSurplus'
];

for (const fn of writeFuncs) {
  test(`${fn} is rejected before any RPC call`, () => {
    assert.throws(() => validateEvalExpression(`${fn}("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)`), {
      message: new RegExp(`Function '${fn}' is not allowlisted`)
    });
  });
}

test('unknown names are rejected before any RPC call', () => {
  assert.throws(() => validateEvalExpression('BogusFunction("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")'), {
    message: /Function 'BogusFunction' is not allowlisted/
  });
});

test('malformed addresses are rejected', () => {
  assert.throws(() => validateAddress('not-an-address'), /Address 'not-an-address' must match/);
  assert.throws(() => validateAddress('g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqZ'), /Address 'g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqZ' must match/);
});

test('negative ids are rejected by zod validation', () => {
  assert.throws(() => validateEvalExpression('IsOverdue("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", -1)'), /Negative numeric argument '-1' is not allowed/);
});

test('confirmed read-only functions remain allowed', () => {
  const readOnlyAllowed = [
    'IsOverdue("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)',
    'OutstandingFrom("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", "g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'OverdueFrom("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", "g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'HasOverdueFrom("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", "g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'InvoiceInfo("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)',
    'Outstanding("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)',
    'Memo("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)',
    'StatusOf("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)',
    'HasInvoice("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", 1)',
    'OpenOf("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'RecordsOf("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'IssuedOf("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'BalanceOf("g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq")',
    'Address()',
    'Height()',
    'Records()',
    'Issuers()',
    'NextID()',
    'SettledTotal()',
    'FeesAccrued()',
    'Liabilities()',
    'Held()',
    'Surplus()'
  ];

  for (const expression of readOnlyAllowed) {
    assert.doesNotThrow(() => validateEvalExpression(expression));
  }
});
