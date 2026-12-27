import { test } from 'node:test';
import assert from 'node:assert/strict';
import { provision } from '../src/faucet.mjs';

const tick = async () => {};
function harness(statuses, visible) {
  const urls = [];
  let polls = 0;
  return {
    urls,
    server: {
      async getAccount(source) {
        assert.equal(source, 'GTEST');
        if (++polls < visible) throw Error('Account is not in RPC yet');
        return {};
      },
    },
    async send(url) {
      urls.push(url);
      const status = statuses.shift();
      assert.ok(status, 'unexpected faucet submission');
      return { ok: status === 200, status };
    },
  };
}
test('local startup retries a gateway error only while the account is absent', async () => {
  const h = harness([502, 200], 4);
  await provision('local', 'GTEST', h.server, h.send, tick);
  assert.deepEqual(h.urls, Array(2).fill('http://127.0.0.1:18267/friendbot?addr=GTEST'));
});
test('local startup notices an account created despite a gateway error', async () => {
  const h = harness([504], 1);
  await provision('local', 'GTEST', h.server, h.send, tick);
  assert.equal(h.urls.length, 1);
});
test('a public faucet failure is never retried', async () => {
  const h = harness([502], 2);
  await assert.rejects(provision('testnet', 'GTEST', h.server, h.send, tick), /HTTP 502/);
  assert.deepEqual(h.urls, ['https://friendbot.stellar.org/?addr=GTEST']);
});
test('a successful request with no visible account times out without resubmitting', async () => {
  const h = harness([200], Infinity);
  await assert.rejects(provision('local', 'GTEST', h.server, h.send, tick), /timeout/);
  assert.equal(h.urls.length, 1);
});
test('a mainnet request never reaches the faucet', async () => {
  const h = harness([], 1);
  await assert.rejects(provision('mainnet', 'GTEST', h.server, h.send, tick), /Unexpected network/);
  assert.deepEqual(h.urls, []);
});
