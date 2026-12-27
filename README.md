# OrbitCheck

Five Soroban contracts are live. Their WASM hashes and version numbers all match the release plan. Checkout still uses the old price feed.

OrbitCheck checks the addresses that contracts actually return before a release. One simulated Soroban call reads the declared getters together. A Node.js command compares those results with a manifest, traces which consumers depend on a failed check, and exits with a status CI can use.

## How to run

Use Node.js 22.12 or newer. From the repository root, run

```sh
npm ci --ignore-scripts && npm run serve
```

Open [the report](http://127.0.0.1:4186/). This replays a Stellar Testnet run at ledger 6,472,043. You need no wallet, credentials or environment variables. To generate a portable HTML file instead, run `npm run demo` and open `out/report.html`.

1. Select **Cutover**. The release pins Quotes v2. Router still returns the address of Quotes v1 from `upstream()`. Two of the three links match. The checker holds Checkout and Receipts.
2. Select **Baseline**. The same router works with the old plan.
3. Select **Repaired**. The replacement chain uses the intended address. All checks pass.
4. Try **RPC timeout** in the replay menu. The report marks the read as unknown. It never interprets a timeout as permission to deploy.

The three plans use nine contracts deployed on Stellar Testnet. The sample contracts model a checkout system. They do not process payments or fetch prices. The fault menu edits a copy of the evidence in your browser. Export JSON includes the selected fault. The report is a teaching example and cannot approve a release.

## Verify the Testnet run

Run `npm run live` to query the deployed contracts again. The checker writes `out/live.html` and prints PASS, HOLD, PASS while the contracts are available. No wallet or signing key is needed.

The [deployment record](examples/testnet/deployments.json) contains two WASM uploads and nine contract creations. Open **Deployment transactions** in the report to inspect each transaction in Horizon. Start with the [probe](https://horizon-testnet.stellar.org/transactions/5e251bc32f04f2d0e63d636aabf7f129e309a05494959dc054e3a9bed26f0967), the [original router](https://horizon-testnet.stellar.org/transactions/43d36c5b6b3843783530e82f51181344b554c72a470d1eaefa19c75dde3c1dbf) and the [replacement router](https://horizon-testnet.stellar.org/transactions/0ec6310d62a6727d056ff651b5f973fea426601f4c556d9be7ecf198affd887b).

The probe contract ID is `CBLWN6KUHMJAF5MQL6I5FYP277OJ3L5ORQQVCFCL7JJL6H4ESLMFEM2V`. Compare the address in [the cutover receipt](examples/testnet/candidate.receipt.json) under `evidence.entries.router.values.upstream` with `quotes_v1` in the deployment record. The [release plan](examples/testnet/candidate.json) calls for `quotes_v2`.

Run `node scripts/verify-testnet.mjs` to check the transaction hashes, source account, ledger numbers and return values against Stellar RPC. Transaction history may age out before the contracts expire. A Testnet reset can also remove them. The saved report remains available offline.

## Repeat the experiment from scratch

With Docker running and port 18267 free, run

```sh
bash scripts/local.sh
```

The script starts an isolated Stellar Quickstart network, uploads the two compiled modules and creates nine contracts. It deploys both routes so the comparison does not depend on which order you inspect them in. It checks the three plans, exercises failure cases and writes `out/live.html`. The container stops on exit. The local account key exists only in memory.

The [integration test](scripts/integration.mjs) also calls each getter directly on the local network. Direct assertions catch the same wrong address. They take seven separate getter simulations per plan. The probe reads all seven values in one simulation and the client traces the two affected consumers. This comparison counts getter simulations only. The checker also makes network, health and ledger requests. For a single link, a direct assertion avoids deploying a probe.

The [saved transactions](examples/local/deployments.json) belong to a disposable local network. The [candidate receipt](examples/local/candidate.receipt.json) includes the returned address. Compare it with the IDs named `quotes_v1` and `quotes_v2` in that log. A fresh deployment will have different IDs.

## Check a release

Copy [the example manifest](examples/local/fixed.json) and supply your own network, public simulation account, deployed probe and contract pins. The only accepted networks are `testnet` and `local`. Local points to Quickstart on port 18267. Testnet uses the [Stellar RPC service](https://soroban-testnet.stellar.org).

```sh
node cli.mjs check release.json > receipt.json
```

Gate the deployment on exit code 0. Code 1 means a check failed or an expected entry was missing. Code 2 means the input or observation failed. Treat every nonzero exit as a hold. Only the check command evaluates your own release. The demo and live commands test whether the three example plans produce the expected sequence, including the deliberate failure.

- Pin the probe and each application contract by address and SHA-256 of its WASM. Review the pins independently of the RPC response.
- Use `equals` for a public zero-argument getter returning a number, boolean or short string. Use `target` for a getter that returns another named contract's address. Each target adds a dependency edge. The probe accepts up to 24 reads.
- Set `minLedgers` to the number of ledgers the release needs. The checker requires both the instance and its code to remain live for that window.

The client checks the network passphrase and freshness, reads instances and code, verifies WASM content, then simulates [Probe.inspect](contracts/probe/src/lib.rs). It rejects incomplete reads, authorization requests and write footprints. A second batch checks the pins and lifetimes again. If a monitored entry changes during the check, the client stops. Public getters that depend on the caller may behave differently inside the probe. Test the getters you plan to rely on.

This is a point-in-time check. It covers declared getters and dependencies. The checker cannot discover an undeclared edge, prove a getter is honest, or prevent a change after the last read. It has no signing key and sends no transaction.

## Testnet and builds

```sh
node scripts/preflight.mjs
```

This asks public Stellar Testnet to simulate each WASM upload and checks the returned hash. The simulation does not publish code. The demo uses the existing deployment linked above.

The separate fixture publisher writes to the network only when explicitly invoked. For a new testnet exercise, run `node scripts/seed.mjs --publish-testnet` once. It uses a new ephemeral account funded with test tokens and records public IDs in `out/testnet`. Never enter a wallet seed. Verify the fixture with `node scripts/integration.mjs out/testnet` and generate a fresh report with `node cli.mjs live out/testnet`. The public network can reset and entries can expire.

To rebuild the bundled modules, use Rust 1.95.0, the wasm32v1-none target and Stellar CLI 30.1.0.

```sh
cargo test --locked -p orbit_probe
stellar contract build --locked
cmp wasm/orbit_probe.wasm target/wasm32v1-none/release/orbit_probe.wasm
cmp wasm/orbit_sample.wasm target/wasm32v1-none/release/orbit_sample.wasm
npm test
npx playwright install chromium
npm run test:ui
```

## Why check the links?

[OracleDesk issue 610](https://github.com/OracleDesk/OracleDesk-SmartContract/issues/610) describes a failed read that can look like an absent contract. [stelfin issue 124](https://github.com/stelfin/stelfin/issues/124) describes a pinned contract checked too late in an integration test. Stopping on a read error is an inexpensive first fix. OrbitCheck also tests the case where every read succeeds but the consumer still points at the wrong instance. The example contracts are original fixtures. Neither project has been tested with or endorsed this integration.

Built with AI assistance for implementation, tests and documentation. [MIT license](LICENSE).
