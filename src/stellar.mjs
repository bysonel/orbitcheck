import {
  Account,
  Contract,
  Networks,
  TransactionBuilder,
  rpc,
  xdr,
  scValToNative,
} from '@stellar/stellar-sdk';
import { createHash } from 'node:crypto';
import { requireThat, validate } from './manifest.mjs';
import { evaluate } from './policy.mjs';

export const endpoint = 'https://soroban-testnet.stellar.org';
export const passphrase = (network) => {
  requireThat(network === 'local' || network === 'testnet', 'Unsupported network');
  return network === 'local' ? Networks.STANDALONE : Networks.TESTNET;
};
export const connect = (network = 'testnet') =>
  network === 'local'
    ? new rpc.Server('http://127.0.0.1:18267/rpc', { allowHttp: true, timeout: 12000 })
    : new rpc.Server(endpoint, { timeout: 12000 });
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const keyOf = (key) => key.toXDR('base64');
export const codeKey = (hex) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hex, 'hex') }));
const instanceKey = (id) => new Contract(id).getFootprint();
const positive = (n) => Number.isSafeInteger(n) && n > 0;

export async function health(server, now = Date.now(), expected = 'testnet') {
  const [network, h] = await Promise.all([server.getNetwork(), server.getHealth()]);
  requireThat(network.passphrase === passphrase(expected), 'Unexpected network passphrase');
  requireThat(
    h.status === 'healthy' &&
      positive(h.latestLedger) &&
      Math.abs(now / 1000 - Number(h.latestLedgerCloseTime)) < 60,
    'Unhealthy or stale RPC',
  );
  return h.latestLedger;
}
export async function batch(server, keys, floor) {
  const distinct = new Map(keys.map((key) => [keyOf(key), key]));
  requireThat(distinct.size > 0 && distinct.size <= 200, 'Invalid ledger batch');
  const { latestLedger, entries } = await server.getLedgerEntries(...distinct.values());
  requireThat(
    positive(latestLedger) && latestLedger >= floor && latestLedger - floor <= 10,
    'Inconsistent ledger window',
  );
  const found = new Map();
  for (const row of entries) {
    const key = keyOf(row.key);
    requireThat(distinct.has(key) && !found.has(key), 'Unexpected or duplicate ledger key');
    requireThat(
      positive(row.lastModifiedLedgerSeq) && row.lastModifiedLedgerSeq <= latestLedger,
      'Invalid modification ledger',
    );
    requireThat(
      Number.isSafeInteger(row.liveUntilLedgerSeq) && row.liveUntilLedgerSeq >= 0,
      'Missing lifetime',
    );
    if (row.key.type === 'contractData') {
      const entry = row.val.contractData;
      requireThat(
        entry?.contract.toXDR('base64') === row.key.contractData.contract.toXDR('base64') &&
          entry.key.type === 'scvLedgerKeyContractInstance' &&
          entry.durability.name === 'persistent',
        'Instance identity mismatch',
      );
      const executable = entry.val.instance.executable;
      requireThat(
        executable.type === 'contractExecutableWasm',
        'Only WASM contracts are supported',
      );
      found.set(key, {
        modified: row.lastModifiedLedgerSeq,
        until: row.liveUntilLedgerSeq,
        hash: Buffer.from(executable.wasmHash.value).toString('hex'),
      });
    } else {
      const hash = Buffer.from(row.key.contractCode.hash.value).toString('hex');
      requireThat(
        sha(row.val.contractCode.code) === hash &&
          Buffer.from(row.val.contractCode.hash.value).toString('hex') === hash,
        'WASM does not match its ledger key',
      );
      found.set(key, { modified: row.lastModifiedLedgerSeq, until: row.liveUntilLedgerSeq, hash });
    }
  }
  return { ledger: latestLedger, get: (key) => found.get(keyOf(key)) };
}
export function invocation(m) {
  const probe = new Contract(m.nodes.find((n) => n.name === 'probe').id);
  const calls = m.nodes.flatMap((n) =>
    n.reads.map((r) =>
      xdr.ScVal.scvVec([new Contract(n.id).address().toScVal(), xdr.ScVal.scvSymbol(r.method)]),
    ),
  );
  return new TransactionBuilder(new Account(m.source, '0'), {
    fee: '100',
    networkPassphrase: passphrase(m.network),
  })
    .addOperation(probe.call('inspect', xdr.ScVal.scvVec(calls)))
    .setTimeout(60)
    .build();
}
export function decodeSimulation(result, calls, ledger) {
  requireThat(
    !result.error && !result.restorePreamble && result.result?.retval,
    'Probe could not simulate a complete read',
  );
  requireThat(
    positive(result.latestLedger) &&
      result.latestLedger >= ledger &&
      result.latestLedger - ledger <= 10,
    'Stale simulation',
  );
  const raw = result.result.retval;
  const [at, values] = scValToNative(raw);
  requireThat(
    raw.type === 'scvVec' &&
      raw.vec.length === 2 &&
      raw.vec[1].type === 'scvVec' &&
      calls.every(
        ([, , target], i) => !target || ['scvAddress', 'scvVoid'].includes(raw.vec[1].vec[i]?.type),
      ),
    'Expected a contract address from each link getter',
  );
  requireThat(
    positive(at) &&
      at >= result.latestLedger &&
      at <= result.latestLedger + 1 &&
      Array.isArray(values) &&
      values.length === calls.length,
    'Incomplete or inconsistent probe response',
  );
  requireThat(
    values.every(
      (v) =>
        v === null ||
        typeof v === 'boolean' ||
        Number.isSafeInteger(v) ||
        (typeof v === 'string' && v.length <= 128),
    ),
    'Unsupported getter type',
  );
  return { at, values };
}
export function verifyFootprint(result, keys) {
  requireThat(
    result.transactionData?.getReadWrite().length === 0 &&
      result.result.auth?.length === 0 &&
      !result.stateChanges?.length,
    'Probe requested authorization or write access',
  );
  const reads = new Set(result.transactionData.getReadOnly().map(keyOf));
  requireThat(
    keys.every((key) => reads.has(keyOf(key))),
    'Incomplete simulation footprint',
  );
  return reads.size;
}
export async function observe(m, server = connect(m.network)) {
  validate(m);
  const evidence = {
    network: m.network,
    recordedAt: new Date().toISOString(),
    ledger: null,
    entries: {},
  };
  try {
    const start = await health(server, Date.now(), m.network);
    const instances = m.nodes.map((n) => instanceKey(n.id));
    const keys = [...instances, ...m.nodes.map((n) => codeKey(n.wasm))];
    async function take(floor) {
      const read = await batch(server, keys, floor);
      evidence.ledger = read.ledger;
      for (const [i, n] of m.nodes.entries()) {
        const item = read.get(instances[i]);
        const code = read.get(codeKey(n.wasm));
        evidence.entries[n.name] = item
          ? {
              wasm: item.hash,
              instanceUntil: item.until,
              modified: item.modified,
              codeModified: code?.modified,
              codeUntil: code?.until ?? null,
              values: {},
            }
          : { missing: true };
      }
    }
    await take(start);
    const eligible = () =>
      m.nodes.every((n) => {
        const e = evidence.entries[n.name];
        return (
          e.wasm === n.wasm &&
          [e.instanceUntil, e.codeUntil].every((x) => x >= evidence.ledger + m.minLedgers)
        );
      });
    if (eligible()) {
      const snapshot = JSON.stringify(evidence.entries);
      const calls = m.nodes.flatMap((n) => n.reads.map((r) => [n.name, r.method, r.target]));
      const sim = await server.simulateTransaction(invocation(m));
      const { at, values } = decodeSimulation(sim, calls, evidence.ledger);
      const readKeys = verifyFootprint(sim, keys);
      const before = evidence.ledger;
      await take(sim.latestLedger);
      requireThat(
        eligible() &&
          snapshot === JSON.stringify(evidence.entries) &&
          evidence.ledger - start <= 10,
        'Release changed during the check',
      );
      evidence.probe = { before, simulation: sim.latestLedger, execution: at, readKeys };
      calls.forEach(([name, method], i) => {
        evidence.entries[name].values[method] = values[i];
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Read failed';
    evidence.error = msg.slice(0, 190);
    for (const n of m.nodes)
      evidence.entries[n.name] = { error: 'No conclusive read. Hold the release.' };
  }
  return { manifest: m, evidence, decision: evaluate(m, evidence) };
}
