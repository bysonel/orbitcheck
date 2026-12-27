import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate } from '../src/policy.mjs';
import { validate } from '../src/manifest.mjs';
import { sha } from '../src/stellar.mjs';

const load = (name) => JSON.parse(readFileSync('examples/testnet/' + name + '.json', 'utf8'));
const deployment = load('deployments');
const results = new Map(deployment.transactions.map((t) => [t.name, t.id]));
const expected = {
  before: ['quotes_v1', 'router_a', 'checkout_a', 'receipts_a'],
  candidate: ['quotes_v2', 'router_a', 'checkout_a', 'receipts_a'],
  fixed: ['quotes_v2', 'router_b', 'checkout_b', 'receipts_b'],
};
for (const [label, names] of Object.entries(expected)) {
  test('bundled Testnet evidence matches the ' + label + ' contracts and build', () => {
    const m = validate(load(label));
    const { manifest, evidence, decision } = load(label + '.receipt');
    assert.deepEqual(manifest, m);
    assert.equal(m.network, 'testnet');
    assert.equal(m.source, deployment.source);
    assert.equal(evidence.network, 'testnet');
    assert.equal(deployment.network, 'testnet');
    assert.deepEqual(m.nodes.map((n) => n.id), ['probe', ...names].map((n) => results.get(n)));
    for (const n of m.nodes) {
      const module = n.name === 'probe' ? 'probe' : 'sample';
      assert.equal(n.wasm, sha(readFileSync('wasm/orbit_' + module + '.wasm')));
      assert.equal(n.wasm, results.get(module + '_wasm'));
    }
    assert.equal(evidence.entries.router.values.upstream,
      results.get(label === 'fixed' ? 'quotes_v2' : 'quotes_v1'));
    assert.deepEqual(evaluate(m, evidence), decision);
    assert.equal(decision.ok, label !== 'candidate');
    assert.deepEqual(decision.rows.map((r) => r.state), label === 'candidate'
      ? ['ready', 'ready', 'drift', 'blocked', 'blocked']
      : Array(5).fill('ready'));
  });
}
