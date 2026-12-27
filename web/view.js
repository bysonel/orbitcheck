const $ = (id) => document.getElementById(id);
const show = (id, value) => {
  $(id).textContent = value;
};
const title = (s) => s[0].toUpperCase() + s.slice(1).replaceAll('_', ' ');
const short = (s) => s.slice(0, 6) + '…' + s.slice(-5);
const number = (x) => (Number.isSafeInteger(x) ? x.toLocaleString('en-US') : 'Unavailable');
function add(el, tag, cls, content) {
  const child = document.createElement(tag);
  child.className = cls;
  child.textContent = content;
  el.append(child);
  return child;
}
function fact(parent, label, value) {
  const row = add(parent, 'div', 'fact', '');
  add(row, 'div', 'kicker', label);
  return add(row, 'code', '', value);
}
let plan = 'candidate',
  selected = 'router',
  exported;
const states = {
  ready: 'Ready',
  drift: 'Mismatch',
  unknown: 'Unknown',
  blocked: 'Blocked',
  archived: 'Archived',
  missing: 'Not found',
  expiring: 'Expiring',
};
function render() {
  const { manifest: m, evidence: e } = structuredClone(bundle.series[plan]);
  const fault = $('fault').value;
  const router = e.entries.router;
  if (fault === 'timeout')
    e.entries.router = {
      error: 'The simulated RPC timed out. Retry before changing any deployment.',
    };
  if (fault === 'archived' || fault === 'expiring') {
    router.instanceUntil = fault === 'archived' ? 0 : e.ledger + 10;
    delete router.values;
  }
  const { rows, ok } = evaluate(m, e);
  const simulated = fault !== '';
  const local = m.network === 'local';
  const status = rows.find((r) => r.name === 'router');

  const observed = e.entries.router.values?.upstream;
  const expected = m.nodes.find((n) => n.name === 'quotes').id;
  const stale =
    observed === bundle.series.before.evidence.entries.router.values?.upstream &&
    observed &&
    observed !== expected;
  const label = local ? 'Local Stellar' : 'Stellar Testnet';
  exported = {
    origin: bundle.origin,
    scenario: plan,
    fault: fault || null,
    manifest: m,
    evidence: e,
    decision: { ok, rows },
  };
  for (const tab of document.querySelectorAll('[data-case]'))
    tab.setAttribute('aria-pressed', tab.dataset.case === plan);
  show('network', label + ' / ' + (simulated ? 'Simulated fault' : bundle.origin));
  show('mode', simulated ? 'Simulation' : bundle.origin);
  show('verdict', ok ? 'PASS' : 'HOLD');
  $('verdict').className = ok ? 'good' : '';
  show('ledger', number(e.ledger));
  const headline = ok
    ? plan === 'before'
      ? 'The original path uses Quotes v1.'
      : 'The new path uses Quotes v2.'
    : e.error
      ? 'The network check did not finish.'
      : fault === 'timeout'
        ? 'The router read timed out.'
        : fault === 'archived'
          ? 'The router instance is archived.'
          : fault === 'expiring'
            ? 'The router expires too soon.'
            : stale
              ? 'Router still points to Quotes v1.'
              : 'Check the failed release assertions.';
  show('summary', headline);
  show(
    'reason',
    ok
      ? 'All five WASM pins match. The seven getter results agree with the release plan.'
      : e.error ||
          (stale
            ? 'All five contracts are live. Checkout and Receipts still depend on the old route.'
            : status.faults[0]?.detail || 'Inspect the ledger evidence before proceeding.'),
  );
  const graph = $('graph');
  graph.replaceChildren();
  const nodes = m.nodes.filter((n) => n.name !== 'probe');
  for (const [i, n] of nodes.entries()) {
    const r = rows.find((x) => x.name === n.name);
    if (i) {
      const line = add(graph, 'span', 'connector' + (r.faults.length ? ' cut' : ''), '');
      line.innerHTML =
        '<svg viewBox="0 0 54 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M1 8H49m-6-5 6 5-6 5"/></svg>';
    }
    const button = add(graph, 'button', 'node', '');
    button.dataset.name = n.name;
    button.setAttribute('aria-pressed', n.name === selected);
    add(button, 'b', '', title(n.name) + ' v' + n.reads[0].equals);
    add(button, 'small', '', short(n.id));
    add(button, 'span', 'state ' + r.state, states[r.state]);
    button.onclick = () => {
      selected = n.name;
      render();
      $('graph').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    };
  }
  const controls = $('controls');
  controls.replaceChildren();
  const rules = [
    [
      'Lifetime',
      m.nodes.map((n) => {
        const v = e.entries[n.name];
        return Math.min(v.instanceUntil, v.codeUntil) >= e.ledger + m.minLedgers;
      }),
    ],
    ['WASM pins', m.nodes.map((n) => e.entries[n.name].wasm === n.wasm)],
    ['Revisions', nodes.map((n) => e.entries[n.name].values?.revision === n.reads[0].equals)],
    [
      'Links',
      nodes
        .filter((n) => n.reads.length > 1)
        .map(
          (n) =>
            e.entries[n.name].values?.upstream ===
            m.nodes.find((x) => x.name === n.reads[1].target).id,
        ),
    ],
  ];
  for (const [label, checks] of rules) {
    const valid = checks.filter(Boolean).length;
    add(
      controls,
      'span',
      'state ' + (checks.length === valid ? 'ready' : 'drift'),
      label + ' ' + valid + '/' + checks.length,
    );
  }
  const probe = rows.find((r) => r.name === 'probe');
  $('probe').className = 'state ' + probe.state;
  show('probe', 'Probe / ' + states[probe.state]);
  $('probe').setAttribute('aria-pressed', selected === 'probe');
  const n = m.nodes.find((n) => n.name === selected);
  const seen = e.entries[selected],
    r = rows.find((row) => row.name === selected);
  show('selected', title(n.name) + ' checks');
  $('status').className = 'state ' + r.state;
  show('status', states[r.state]);
  show(
    'explain',
    r.faults.length
      ? r.faults.map((f) => f.detail).join(' ')
      : r.upstream.length
        ? 'This contract passed its own checks. It depends on ' +
          r.upstream.map(title).join(', ') +
          ', which failed verification.'
        : n.name === 'probe'
          ? 'The probe reads all declared getters in one Soroban simulation. The client never submits that invocation.'
          : 'The release assertions for this contract match the observed state.',
  );
  const reads = $('reads');
  reads.replaceChildren();
  for (const read of n.reads) {
    const actual = seen.values?.[read.method];
    const wanted = read.target ? m.nodes.find((a) => a.name === read.target).id : read.equals;
    const bad = actual !== wanted;
    const box = add(reads, 'div', 'read' + (bad ? ' bad' : ''), '');
    add(box, 'h3', 'mono', read.method + '()');
    if (!bad) {
      add(box, 'div', 'kicker', 'Expected and observed');
      add(box, 'code', '', String(actual));
    } else {
      add(box, 'div', 'kicker', 'Expected');
      add(box, 'code', '', String(wanted));
      add(box, 'div', 'kicker', 'Observed');
      add(box, 'code', '', actual === undefined ? 'Unavailable' : String(actual));
    }
  }
  if (selected === 'probe')
    fact(
      reads,
      'Planned getter calls',
      m.nodes.reduce((a, n) => a + n.reads.length, 0),
    );
  const facts = $('facts');
  facts.replaceChildren();
  fact(facts, 'Contract ID', n.id);
  fact(facts, 'Expected WASM hash', n.wasm);
  if (seen.wasm !== n.wasm) fact(facts, 'Observed WASM hash', seen.wasm || 'Unavailable');
  fact(
    facts,
    'Instance expiry / code expiry',
    [seen.instanceUntil, seen.codeUntil].map((v) => (v === 0 ? 'Archived' : number(v))).join(' / '),
  );
  if (e.probe?.readKeys && !simulated)
    fact(facts, 'Simulation footprint', e.probe.readKeys + ' read keys, 0 write keys');
  fact(facts, 'Probe ledger / final read', number(e.probe?.execution) + ' / ' + number(e.ledger));
  show(
    'footer',
    label +
      ' / ' +
      e.recordedAt +
      ' / Minimum lifetime ' +
      number(m.minLedgers) +
      ' ledgers. ' +
      (simulated
        ? 'This replay modifies saved values only.'
        : 'This report is a point-in-time observation. Recheck before deploying.'),
  );
}
for (const el of document.querySelectorAll('[data-case]'))
  el.onclick = () => {
    plan = el.dataset.case;
    selected = 'router';
    $('fault').value = '';
    render();
  };
$('probe').onclick = () => {
  selected = 'probe';
  render();
};
$('fault').onchange = () => {
  selected = 'router';
  render();
};
for (const t of bundle.deployments.transactions) {
  const code = fact($('logs'), title(t.name) + ' / Ledger ' + number(t.ledger), t.tx);
  if (bundle.deployments.network === 'testnet' && /^[0-9a-f]{64}$/.test(t.tx)) {
    code.textContent = '';
    const link = add(code, 'a', '', t.tx);
    link.href = 'https://horizon-testnet.stellar.org/transactions/' + t.tx;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
}
$('export').onclick = () => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.download = 'orbitcheck-' + plan + '.json';
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};
render();
