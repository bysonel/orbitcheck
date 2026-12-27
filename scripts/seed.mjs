import { provision } from '../src/faucet.mjs';
// Separate opt-in fixture publisher. The checker never imports this file.
import {
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  scValToNative,
} from '@stellar/stellar-sdk';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { connect, health, passphrase, sha, codeKey, observe } from '../src/stellar.mjs';
import { requireThat } from '../src/manifest.mjs';

const network =
  process.argv[2] === '--local'
    ? 'local'
    : process.argv[2] === '--publish-testnet'
      ? 'testnet'
      : null;
requireThat(network, 'Choose --local or --publish-testnet explicitly');
const root = 'out/' + network;
mkdirSync(root, { recursive: true });
const server = connect(network);
const start = await health(server, Date.now(), network);
const key = Keypair.random();
const source = key.publicKey();
const record = { network, source, start, transactions: [] };
const save = (name, v) =>
  writeFileSync(root + '/' + name + '.json', JSON.stringify(v, null, 2) + '\n');
const binaries = ['probe', 'sample'].map((name) =>
  readFileSync(new URL('../wasm/orbit_' + name + '.wasm', import.meta.url)),
);
console.log('Provisioning an ephemeral ' + network + ' account', source);
await provision(network, source, server);
async function transaction(name, operation) {
  const sender = await server.getAccount(source);
  const tx = new TransactionBuilder(sender, { fee: '1000', networkPassphrase: passphrase(network) })
    .addOperation(operation)
    .setTimeout(90)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(key);
  const sent = await server.sendTransaction(prepared);
  requireThat(
    ['PENDING', 'DUPLICATE'].includes(sent.status),
    'Submission failed for ' + name + ' (' + sent.status + ')',
  );
  for (let i = 0; i < 55; i++) {
    await pause(1050);
    const result = await server.getTransaction(sent.hash);
    if (result.status === 'NOT_FOUND') continue;
    requireThat(result.status === 'SUCCESS', 'Execution failed for ' + name);
    const value = scValToNative(result.returnValue);
    const id = typeof value === 'string' ? value : Buffer.from(value).toString('hex');
    record.transactions.push({ name, tx: sent.hash, ledger: result.ledger, id });
    save('deployments', record);
    console.log(name, result.ledger, id);
    return id;
  }
  throw Error('Transaction not confirmed in time. Check ' + sent.hash);
}
async function upload(name, wasm) {
  const hash = sha(wasm);
  const existing = await server.getLedgerEntries(codeKey(hash));
  if (
    existing.entries.length &&
    existing.entries[0].liveUntilLedgerSeq > existing.latestLedger + 120
  )
    return hash;
  const id = await transaction(name, Operation.uploadContractWasm({ wasm }));
  requireThat(id === hash, 'Upload hash mismatch');
  return hash;
}
const probeHash = await upload('probe_wasm', binaries[0]);
const sampleHash = await upload('sample_wasm', binaries[1]);
const create = (name, hash, args = []) =>
  transaction(
    name,
    Operation.createCustomContract({
      address: new Address(source),
      wasmHash: Buffer.from(hash, 'hex'),
      constructorArgs: args,
    }),
  );
const probe = await create('probe', probeHash);
const sample = (name, version, peer) =>
  create(name, sampleHash, [
    xdr.ScVal.scvU32(version),
    peer ? new Address(peer).toScVal() : xdr.ScVal.scvVoid(),
  ]);
const old = await sample('quotes_v1', 1);
const latest = await sample('quotes_v2', 2);
async function branch(upstream, version) {
  const router = await sample('router_' + version, 2, upstream);
  const checkout = await sample('checkout_' + version, 3, router);
  const receipts = await sample('receipts_' + version, 1, checkout);
  return { router, checkout, receipts };
}
const first = await branch(old, 'a');
const second = await branch(latest, 'b');
function release(id, rev, links) {
  const node = (name, id, equals, target) => ({
    name,
    id,
    wasm: sampleHash,
    reads: [{ method: 'revision', equals }, ...(target ? [{ method: 'upstream', target }] : [])],
  });
  return {
    version: 1,
    network,
    source,
    minLedgers: 120,
    nodes: [
      { name: 'probe', id: probe, wasm: probeHash, reads: [] },
      node('quotes', id, rev),
      node('router', links.router, 2, 'quotes'),
      node('checkout', links.checkout, 3, 'router'),
      node('receipts', links.receipts, 1, 'checkout'),
    ],
  };
}
for (const [label, m] of Object.entries({
  before: release(old, 1, first),
  candidate: release(latest, 2, first),
  fixed: release(latest, 2, second),
})) {
  save(label, m);
  const r = await observe(m);
  save(label + '.receipt', r);
  console.log(
    label,
    r.evidence.ledger,
    r.decision.rows.map((x) => x.state),
    r.evidence.error || '',
  );
}
