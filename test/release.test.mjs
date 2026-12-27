import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Networks, xdr } from '@stellar/stellar-sdk';
import { validate } from '../src/manifest.mjs';
import { evaluate } from '../src/policy.mjs';
import {
  batch,
  health,
  observe,
  invocation,
  decodeSimulation,
  codeKey,
  sha,
} from '../src/stellar.mjs';

const load = (label) => JSON.parse(readFileSync('examples/local/' + label + '.json', 'utf8'));
const fixture = () => load('fixed.receipt');
const check = ({ manifest, evidence }) => evaluate(manifest, evidence);
test('all five lifetimes and hashes pass while the candidate fails', () => {
  for (const label of ['before', 'candidate', 'fixed']) {
    const report = load(label + '.receipt');
    const m = validate(load(label));
    assert.deepEqual(m, report.manifest);
    for (const n of m.nodes) {
      const rec = report.evidence.entries[n.name];
      assert.equal(rec.wasm, n.wasm);
      assert.equal(
        n.wasm,
        sha(readFileSync('wasm/orbit_' + (n.name === 'probe' ? 'probe' : 'sample') + '.wasm')),
      );
      assert.ok(
        Math.min(rec.codeUntil, rec.instanceUntil) >= report.evidence.ledger + m.minLedgers,
      );
    }
    assert.deepEqual(check(report), report.decision);
    assert.equal(check(report).ok, label !== 'candidate');
  }
});
test('ledger records explain the observed wrong address', () => {
  const c = load('candidate.receipt');
  const records = load('deployments').transactions;
  const id = (label) => records.find((t) => t.name === label).id;
  assert.equal(c.evidence.entries.router.values.upstream, id('quotes_v1'));
  assert.equal(c.manifest.nodes[1].id, id('quotes_v2'));
  assert.notEqual(id('quotes_v1'), id('quotes_v2'));
  assert.deepEqual(
    check(c).rows.map((n) => n.state),
    ['ready', 'ready', 'drift', 'blocked', 'blocked'],
  );
});
test('the exact window edge passes and one ledger less fails', () => {
  const f = fixture();
  const r = f.evidence.entries.router;
  r.codeUntil = f.evidence.ledger + f.manifest.minLedgers;
  assert.ok(check(f).ok);
  r.codeUntil--;
  assert.equal(check(f).rows[2].state, 'expiring');
});
for (const [name, change, state] of [
  ['archived instance', (r) => (r.instanceUntil = 0), 'archived'],
  ['archived executable', (r) => (r.codeUntil = 0), 'archived'],
  ['missing key', (r) => (r.missing = true), 'missing'],
  ['missing code lifetime', (r) => delete r.codeUntil, 'unknown'],
  ['zero results', (r) => delete r.values, 'unknown'],
  ['failed read', (r) => (r.error = 'HTTP 503'), 'unknown'],
  ['wrong revision', (r) => (r.values.revision = 3), 'drift'],
  ['wrong type', (r) => (r.values.revision = '2'), 'drift'],
  ['wrong binary', (r) => (r.wasm = '0'.repeat(64)), 'drift'],
  ['absent binding', (r) => (r.values.upstream = null), 'drift'],
])
  test(name + ' blocks all dependents', () => {
    const f = fixture();
    change(f.evidence.entries.router);
    const d = check(f);
    assert.ok(!d.ok);
    assert.deepEqual(
      d.rows.map((r) => r.state),
      ['ready', 'ready', state, 'blocked', 'blocked'],
    );
  });
test('cycles terminate and a shared cause appears once', () => {
  const f = fixture();
  f.manifest.nodes[1].reads.push({ method: 'link', target: 'receipts' });
  f.evidence.entries.quotes.values.link = f.manifest.nodes[4].id;
  f.manifest.nodes[4].reads.push({ method: 'direct', target: 'router' });
  f.evidence.entries.receipts.values.direct = f.manifest.nodes[2].id;
  assert.ok(check(f).ok);
  f.evidence.entries.router.error = 'offline';
  assert.deepEqual(check(f).rows[4].upstream, ['router']);
  assert.deepEqual(check(f).rows[1].upstream, ['router']);
});
for (const [label, edit] of [
  ['network', (m) => (m.network = 'mainnet')],
  ['duplicate name', (m) => (m.nodes[1].name = 'probe')],
  ['duplicate id', (m) => (m.nodes[1].id = m.nodes[0].id)],
  ['source', (m) => (m.source = 'invalid')],
  ['pin', (m) => (m.nodes[1].wasm = '')],
  ['window', (m) => (m.minLedgers = 0)],
  ['extra property', (m) => (m.url = 'example')],
  ['duplicate read', (m) => m.nodes[1].reads.push(m.nodes[1].reads[0])],
  ['target', (m) => (m.nodes[2].reads[1].target = 'unknown')],
  ['two expectations', (m) => (m.nodes[1].reads[0].target = 'router')],
  ['unsafe getter', (m) => (m.nodes[1].reads[0].method = '__proto__')],
  ['empty set', (m) => (m.nodes = [])],
])
  test('reject invalid ' + label, () => {
    const m = load('candidate');
    edit(m);
    assert.throws(() => validate(m));
  });
test('exclude incomplete or stale evidence', () => {
  for (const patch of [
    { network: 'mainnet' },
    { ledger: null },
    { probe: null },
    { probe: { execution: 1 } },
    { error: 'failed' },
  ]) {
    const f = fixture();
    Object.assign(f.evidence, patch);
    assert.equal(check(f).ok, false);
  }
});
test('go offline before any ledger request on a network mismatch', async () => {
  const r = await observe(load('fixed'), {
    getNetwork: async () => ({ passphrase: Networks.PUBLIC }),
    getHealth: async () => ({ status: 'healthy' }),
  });
  assert.match(r.evidence.error, /passphrase/);
  assert.equal(r.decision.ok, false);
});
test('fail closed on network errors', async () => {
  for (const msg of ['timeout', 'HTTP 429', 'HTTP 503']) {
    const r = await observe(load('candidate'), {
      getNetwork: async () => {
        throw Error(msg);
      },
      getHealth: async () => ({}),
    });
    assert.equal(r.evidence.error, msg);
    assert.ok(r.decision.rows.every((n) => n.state === 'unknown'));
  }
});
test('stale network clock', async () => {
  const h = {
    getNetwork: async () => ({ passphrase: Networks.TESTNET }),
    getHealth: async () => ({ status: 'healthy', latestLedger: 2, latestLedgerCloseTime: '100' }),
  };
  assert.equal(await health(h, 100000), 2);
  await assert.rejects(() => health(h, 160000));
});
test('code batches reject duplicated rows, incorrect content and a ledger rollback', async () => {
  const code = Buffer.from('wasm'),
    key = codeKey(sha(code));
  const row = {
    key,
    lastModifiedLedgerSeq: 9,
    liveUntilLedgerSeq: 30,
    val: { contractCode: { code, hash: key.contractCode.hash } },
  };
  const mock = (entries, latestLedger = 10) => ({
    getLedgerEntries: async () => ({ latestLedger, entries }),
  });
  assert.equal((await batch(mock([row]), [key, key], 10)).get(key).until, 30);
  await assert.rejects(() => batch(mock([row, row]), [key], 10), /duplicate/);
  await assert.rejects(() => batch(mock([row], 9), [key], 10), /ledger/);
  await assert.rejects(() => batch(mock([row]), [codeKey('0'.repeat(64))], 10), /Unexpected/);
  row.val.contractCode.code = Buffer.from('different');
  await assert.rejects(() => batch(mock([row]), [key], 10), /WASM/);
});
test('one unsigned operation and no partial simulation result', () => {
  const tx = invocation(load('fixed'));
  assert.equal(tx.signatures.length, 0);
  assert.equal(tx.operations.length, 1);
  const raw = {
    latestLedger: 10,
    result: {
      retval: xdr.ScVal.scvVec([xdr.ScVal.scvU32(10), xdr.ScVal.scvVec([xdr.ScVal.scvU32(2)])]),
    },
  };
  assert.deepEqual(decodeSimulation(raw, [['quotes', 'revision']], 10).values, [2]);
  assert.throws(() => decodeSimulation(raw, [['a'], ['b']], 10));
  assert.throws(() => decodeSimulation(raw, [['a', 'b', 'required']], 10));
  assert.throws(() => decodeSimulation({ ...raw, restorePreamble: {} }, [['a']], 10));
  assert.throws(() => decodeSimulation(raw, [['a']], 11));
});
test('invalid CLI input never returns a deployable result', () => {
  for (const args of [
    [],
    ['check'],
    ['check', 'package.json'],
    ['check', 'examples/local/deployments.json'],
  ]) {
    const p = spawnSync(process.execPath, ['cli.mjs', ...args]);
    assert.equal(p.status, 2);
  }
});

test('simulation must read every expected key without auth or writes', async () => {
  const { verifyFootprint } = await import('../src/stellar.mjs');
  const key = codeKey('0'.repeat(64));
  const raw = {
    result: { auth: [] },
    transactionData: { getReadOnly: () => [key], getReadWrite: () => [] },
  };
  assert.equal(verifyFootprint(raw, [key]), 1);
  assert.throws(() => verifyFootprint(raw, [key, codeKey('a'.repeat(64))]));
  raw.result.auth.push('challenge');
  assert.throws(() => verifyFootprint(raw, [key]));
  raw.result.auth = [];
  raw.transactionData.getReadWrite = () => [key];
  assert.throws(() => verifyFootprint(raw, [key]));
});
