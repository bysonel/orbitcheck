import { StrKey } from '@stellar/stellar-sdk';

const hash = /^[a-f0-9]{64}$/;
const word = /^[a-z][a-z0-9_]{0,31}$/;
export function requireThat(condition, detail) {
  if (!condition) throw new Error(detail);
}
function shape(obj, keys) {
  requireThat(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => keys.includes(k)),
    'Unexpected manifest field',
  );
}
export function validate(m) {
  shape(m, ['version', 'network', 'source', 'minLedgers', 'nodes']);
  requireThat(
    m.version === 1 && ['testnet', 'local'].includes(m.network),
    'Only testnet and local manifests v1 are accepted',
  );
  requireThat(
    typeof m.source === 'string' && StrKey.isValidEd25519PublicKey(m.source),
    'Expected a public simulation account',
  );
  requireThat(
    Number.isSafeInteger(m.minLedgers) && m.minLedgers > 0 && m.minLedgers <= 10000000,
    'Invalid release window',
  );
  requireThat(
    Array.isArray(m.nodes) && m.nodes.length >= 2 && m.nodes.length <= 25,
    'Supply a probe and 1 to 24 contracts',
  );
  const names = new Set(),
    ids = new Set();
  let count = 0;
  for (const n of m.nodes) {
    shape(n, ['name', 'id', 'wasm', 'reads']);
    requireThat(
      typeof n.name === 'string' &&
        word.test(n.name) &&
        !['constructor', 'prototype'].includes(n.name) &&
        !names.has(n.name),
      'Invalid or duplicate name',
    );
    requireThat(
      typeof n.id === 'string' && StrKey.isValidContract(n.id) && !ids.has(n.id),
      'Invalid or duplicate contract',
    );
    requireThat(typeof n.wasm === 'string' && hash.test(n.wasm), 'Missing WASM pin');
    names.add(n.name);
    ids.add(n.id);
    requireThat(
      Array.isArray(n.reads) && (n.name === 'probe' ? !n.reads.length : n.reads.length > 0),
      'Each target needs assertions',
    );
    const methods = new Set();
    for (const r of n.reads) {
      shape(r, ['method', 'equals', 'target']);
      requireThat(
        typeof r.method === 'string' &&
          /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(r.method) &&
          !['__proto__', 'constructor', 'prototype'].includes(r.method) &&
          !methods.has(r.method),
        'Invalid or duplicate getter',
      );
      methods.add(r.method);
      count++;
      requireThat(
        Object.hasOwn(r, 'target') !== Object.hasOwn(r, 'equals'),
        'Choose one target or literal',
      );
      if (Object.hasOwn(r, 'equals'))
        requireThat(
          Number.isSafeInteger(r.equals) ||
            typeof r.equals === 'boolean' ||
            (typeof r.equals === 'string' && r.equals.length <= 128),
          'Invalid expected scalar',
        );
    }
  }
  requireThat(names.has('probe') && count <= 24, 'A probe and up to 24 getters are required');
  for (const n of m.nodes)
    for (const r of n.reads)
      if ('target' in r)
        requireThat(
          names.has(r.target) && r.target !== n.name && r.target !== 'probe',
          'Unknown or invalid dependency',
        );
  return m;
}
