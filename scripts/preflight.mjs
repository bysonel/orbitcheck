import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  scValToNative,
} from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { connect, health, sha } from '../src/stellar.mjs';
import { requireThat } from '../src/manifest.mjs';

const server = connect();
const start = await health(server);
for (const name of ['probe', 'sample']) {
  const wasm = readFileSync(new URL('../wasm/orbit_' + name + '.wasm', import.meta.url));
  const account = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(60)
    .build();
  const r = await server.simulateTransaction(tx);
  requireThat(
    !r.error && !r.restorePreamble && r.latestLedger >= start && r.result?.retval,
    'Testnet rejected the simulation',
  );
  const hash = Buffer.from(scValToNative(r.result.retval)).toString('hex');
  requireThat(hash === sha(wasm), 'Unexpected code hash');
  console.log('Testnet simulation only', name, 'ledger', r.latestLedger, 'WASM', hash);
}
