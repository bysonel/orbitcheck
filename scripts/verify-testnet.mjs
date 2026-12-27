import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Networks, TransactionBuilder, scValToNative } from '@stellar/stellar-sdk';
import { connect, health, sha } from '../src/stellar.mjs';

const folder = process.argv[2] || 'examples/testnet';
const record = JSON.parse(readFileSync(join(folder, 'deployments.json'), 'utf8'));
assert.equal(record.network, 'testnet');
const server = connect('testnet');
const latest = await health(server);
const names = [
  'probe_wasm', 'sample_wasm', 'probe', 'quotes_v1', 'quotes_v2',
  'router_a', 'checkout_a', 'receipts_a', 'router_b', 'checkout_b', 'receipts_b',
];
assert.deepEqual(record.transactions.map((t) => t.name), names);
assert.equal(new Set(record.transactions.map((t) => t.tx)).size, names.length);
for (const t of record.transactions) {
  assert.match(t.tx, /^[0-9a-f]{64}$/);
  const r = await server.getTransaction(t.tx);
  assert.equal(r.status, 'SUCCESS', t.name + ' unavailable or unsuccessful on Stellar Testnet');
  assert.equal(r.txHash, t.tx);
  assert.equal(r.ledger, t.ledger);
  assert.ok(t.ledger >= record.start && t.ledger <= latest);
  const envelope = TransactionBuilder.fromXDR(r.envelopeXdr.toXDR('base64'), Networks.TESTNET);
  assert.equal(Buffer.from(envelope.hash()).toString('hex'), t.tx);
  assert.equal(envelope.source, record.source);
  const value = scValToNative(r.returnValue);
  const id = typeof value === 'string' ? value : Buffer.from(value).toString('hex');
  assert.equal(id, t.id, t.name + ' result mismatch');
  if (t.name.endsWith('_wasm')) {
    const name = t.name.slice(0, -5);
    assert.equal(id, sha(readFileSync(new URL('../wasm/orbit_' + name + '.wasm', import.meta.url))));
  }
  console.log(t.name, r.status, r.ledger, id);
}
console.log('Verified all eleven Testnet transactions at ledger', latest);
