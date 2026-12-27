import { setTimeout as wait } from 'node:timers/promises';

export async function provision(network, source, server, request = fetch, pause = wait) {
  const local = network === 'local';
  if (!local && network !== 'testnet') throw Error('Unexpected network');
  const base = local ? 'http://127.0.0.1:18267/friendbot' : 'https://friendbot.stellar.org/';
  let requested = false;
  for (let i = 0; i < 45; i++) {
    if (i > 0) {
      await pause(1200);
      try {
        await server.getAccount(source);
        return;
      } catch {
        // The submission and its visibility through RPC are separate.
      }
    }
    if (requested) continue;
    const response = await request(base + '?addr=' + source, {
      redirect: 'error',
      signal: AbortSignal.timeout(45000),
    });
    await response.body?.cancel();
    if (response.ok) requested = true;
    else if (!local || ![502, 503, 504].includes(response.status)) {
      throw Error('Faucet failed with HTTP ' + response.status);
    }
  }
  throw Error('The ephemeral account was not visible before the timeout');
}
