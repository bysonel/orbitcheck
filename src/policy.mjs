// Pure policy shared by the command line and the portable report.
export function evaluate(manifest, evidence) {
  const byName = new Map();
  const rows = manifest.nodes.map((n) => {
    const seen = evidence.entries[n.name] || {};
    const faults = [];
    const fail = (kind, detail) => faults.push({ kind, detail });
    if (seen.error) fail('unknown', seen.error);
    else if (seen.missing) fail('missing', 'No instance returned. Check the network and address.');
    else {
      if (seen.wasm !== n.wasm) fail('drift', 'The executable differs from the release pin.');
      for (const [what, until] of [
        ['Instance', seen.instanceUntil],
        ['Code', seen.codeUntil],
      ]) {
        if (until === 0)
          fail('archived', what + ' is archived. Review restoration before retrying.');
        else if (!Number.isSafeInteger(until) || until < evidence.ledger)
          fail('unknown', what + ' lifetime is missing or stale.');
        else if (until - evidence.ledger < manifest.minLedgers)
          fail('expiring', what + ' expires inside the release window.');
      }
      if (n.name !== 'probe' && faults.length === 0) {
        for (const read of n.reads) {
          const actual = seen.values?.[read.method];
          const expected = read.target
            ? manifest.nodes.find((x) => x.name === read.target).id
            : read.equals;
          if (actual === undefined) fail('unknown', 'No verified value for ' + read.method + '().');
          else if (actual !== expected)
            fail(
              'drift',
              read.method +
                '() returned a different ' +
                (read.target ? 'contract address.' : 'value.'),
            );
        }
      }
    }
    const row = { name: n.name, faults, upstream: [], state: faults[0]?.kind || 'ready' };
    byName.set(n.name, row);
    return row;
  });
  // Propagate original failures, even through cycles and diamond-shaped graphs.
  for (const root of rows.filter((r) => r.faults.length)) {
    const blocked = new Set([root.name]);
    for (const name of blocked)
      for (const n of manifest.nodes) {
        if (!blocked.has(n.name) && (name === 'probe' || n.reads.some((r) => r.target === name))) {
          blocked.add(n.name);
          const row = byName.get(n.name);
          row.upstream.push(root.name);
          if (!row.faults.length) row.state = 'blocked';
        }
      }
  }
  const ok =
    manifest.network === evidence.network &&
    Number.isSafeInteger(evidence.probe?.execution) &&
    evidence.probe.execution <= evidence.ledger + 1 &&
    evidence.probe.execution >= evidence.ledger - 10 &&
    rows.length > 0 &&
    rows.every((r) => r.state === 'ready') &&
    Number.isSafeInteger(evidence.ledger) &&
    evidence.ledger > 0 &&
    !evidence.error;
  return { ok, rows };
}
