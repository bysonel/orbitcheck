import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Account, Contract, TransactionBuilder, scValToNative } from '@stellar/stellar-sdk';
import { observe, connect, passphrase } from '../src/stellar.mjs';
import { evaluate } from '../src/policy.mjs';
const folder = resolve(process.argv[2] || 'examples/local');
const read = (name) => JSON.parse(readFileSync(folder + '/' + name + '.json', 'utf8'));
const deployment = read('deployments');
const results = {};
function run(path, status) {
  const p = spawnSync(process.execPath, ['cli.mjs', 'check', path], {
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.equal(p.status, status, p.stderr || p.stdout.slice(-500));
  return JSON.parse(p.stdout);
}
for (const label of ['before', 'candidate', 'fixed']) {
  const result = run(folder + '/' + label + '.json', label === 'candidate' ? 1 : 0);
  const { manifest: m, evidence: e, decision: d } = result;
  assert.equal(deployment.network, m.network);
  assert.equal(deployment.source, m.source);
  const byId = new Set(deployment.transactions.map((t) => t.id));
  assert.ok(m.nodes.every((n) => byId.has(n.id)));
  const ttl = m.nodes.every(
    (n) =>
      Math.min(e.entries[n.name].instanceUntil, e.entries[n.name].codeUntil) >=
      m.minLedgers + e.ledger,
  );
  const hashes = m.nodes.every((n) => n.wasm === e.entries[n.name].wasm);
  const literal = m.nodes.every((n) =>
    n.reads.every((r) => r.target || e.entries[n.name].values[r.method] === r.equals),
  );
  assert.ok(ttl && hashes && literal);
  assert.ok(!e.error);
  assert.deepEqual(evaluate(m, e), d);
  assert.deepEqual(
    d.rows.map((r) => r.state),
    label === 'candidate'
      ? ['ready', 'ready', 'drift', 'blocked', 'blocked']
      : Array(5).fill('ready'),
  );
  console.log(
    m.network,
    label,
    'ledger',
    e.ledger,
    'lifetime',
    ttl,
    'WASM',
    hashes,
    'revision',
    literal,
    'full gate',
    d.ok ? 'PASS' : 'HOLD',
  );
  results[label] = result;
}
assert.equal(
  results.candidate.evidence.entries.router.values.upstream,
  results.before.manifest.nodes[1].id,
);
assert.equal(
  results.fixed.evidence.entries.router.values.upstream,
  results.candidate.manifest.nodes[1].id,
);
const m = read('fixed');
const server = connect(m.network);
const proxy = (replace) => ({
  getHealth: () => server.getHealth(),
  getNetwork: () => server.getNetwork(),
  getLedgerEntries: (...keys) => server.getLedgerEntries(...keys),
  simulateTransaction: (tx) => server.simulateTransaction(tx),
  ...replace,
});
// Compare against direct getter assertions on the same immutable fixtures.
if (m.network === 'local') {
  for (const [label, result] of Object.entries(results)) {
    const plan = result.manifest;
    const ids = new Map(plan.nodes.map((n) => [n.name, n.id]));
    let direct = 0;
    let grouped = 0;
    const mismatches = [];
    for (const node of plan.nodes) {
      for (const read of node.reads) {
        const tx = new TransactionBuilder(new Account(plan.source, '0'), {
          fee: '100',
          networkPassphrase: passphrase(plan.network),
        })
          .addOperation(new Contract(node.id).call(read.method))
          .setTimeout(60)
          .build();
        const response = await server.simulateTransaction(tx);
        direct++;
        assert.ok(response.result?.retval, response.error);
        const actual = scValToNative(response.result.retval);
        const expected = read.target ? ids.get(read.target) : read.equals;
        assert.equal(actual, result.evidence.entries[node.name].values[read.method]);
        if (actual !== expected) mismatches.push(node.name + '.' + read.method);
      }
    }
    const observed = await observe(plan, proxy({
      simulateTransaction: (tx) => {
        grouped++;
        return server.simulateTransaction(tx);
      },
    }));
    assert.deepEqual(mismatches, label === 'candidate' ? ['router.upstream'] : []);
    assert.deepEqual(observed.decision, result.decision);
    assert.equal(observed.decision.ok, mismatches.length === 0);
    assert.equal(direct, 7);
    assert.equal(grouped, 1);
    console.log(label, 'getter simulations', { direct, grouped, mismatches });
  }
}
let count = 0;
const changed = await observe(
  m,
  proxy({
    getLedgerEntries: async (...keys) => {
      const result = await server.getLedgerEntries(...keys);
      if (++count === 2) result.entries[0].liveUntilLedgerSeq++;
      return result;
    },
  }),
);
assert.match(changed.evidence.error, /changed/);
assert.ok(!changed.decision.ok);
const absent = await observe(
  m,
  proxy({
    getLedgerEntries: async (...keys) => {
      const result = await server.getLedgerEntries(...keys);
      result.entries = result.entries.filter(
        (x) => x.key.toXDR('base64') !== keys[2].toXDR('base64'),
      );
      return result;
    },
  }),
);
assert.equal(absent.decision.rows[2].state, 'missing');
assert.ok(!absent.decision.ok);
const incomplete = await observe(
  m,
  proxy({ simulateTransaction: async () => ({ error: 'interrupted' }) }),
);
assert.match(incomplete.evidence.error, /complete/);
assert.ok(!incomplete.decision.ok);
const wrongPin = structuredClone(m);
wrongPin.nodes[2].wasm = '0'.repeat(64);
const pin = await observe(wrongPin, server);
assert.equal(pin.decision.rows[2].state, 'drift');
assert.ok(!pin.decision.ok);
const wrongRead = structuredClone(m);
wrongRead.nodes[2].reads[0].method = 'does_not_exist';
const failedCall = await observe(wrongRead, server);
assert.ok(failedCall.evidence.error);
assert.ok(!failedCall.decision.ok);
console.log(
  'Rejected an invalid pin and an invalid getter. Also rejected injected changes, missing data and an interrupted probe.',
);
writeFileSync('out/integration.json', JSON.stringify(results, null, 2) + '\n');
