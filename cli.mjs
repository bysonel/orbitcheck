import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, requireThat } from './src/manifest.mjs';
import { evaluate } from './src/policy.mjs';
import { observe } from './src/stellar.mjs';
const root = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(path, 'utf8');
const json = (path) => JSON.parse(read(path));
const labels = ['before', 'candidate', 'fixed'];
const defaults = existsSync(join(root, 'examples/testnet/candidate.json')) ? 'testnet' : 'local';

function render(series, origin, deployments) {
  const template = read(join(root, 'web/report.html'));
  const script = read(join(root, 'web/view.js'));
  const policy = read(join(root, 'src/policy.mjs')).replace('export function', 'function');
  const data = JSON.stringify({ series, origin, deployments }).replaceAll('<', '\\u003c');
  return template
    .replace('/*LOGIC*/', () => policy + '\n' + script)
    .replace('/*RECEIPTS*/', () => data);
}
async function main([command, path, ...rest]) {
  requireThat(!rest.length, 'Unexpected command arguments');
  if (command === 'check') {
    requireThat(path, 'Supply a manifest path');
    const report = await observe(validate(json(path)));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.evidence.error ? 2 : report.decision.ok ? 0 : 1;
    return;
  }
  requireThat(
    ['demo', 'live', 'serve'].includes(command),
    'Use demo, serve, live [directory] or check <manifest.json>',
  );
  const live = command === 'live';
  const folder = resolve(path || join(root, 'examples', defaults));
  const series = {};
  const deployments = json(join(folder, 'deployments.json'));
  for (const label of labels) {
    const m = validate(json(join(folder, label + '.json')));
    requireThat(
      m.network === deployments.network && m.source === deployments.source,
      'Receipt network or source mismatch',
    );
    if (live) series[label] = await observe(m);
    else {
      const r = json(join(folder, label + '.receipt.json'));
      requireThat(
        JSON.stringify(r.manifest) === JSON.stringify(m) && r.evidence.network === m.network,
        'Receipt manifest mismatch',
      );
      series[label] = { manifest: m, evidence: r.evidence, decision: evaluate(m, r.evidence) };
    }
    const { decision, evidence } = series[label];
    console.log(
      label,
      decision.ok ? 'PASS' : 'HOLD',
      evidence.ledger ?? 'no ledger',
      evidence.error || decision.rows.map((r) => r.name + '=' + r.state).join(' '),
    );
  }
  const html = render(series, live ? 'Fresh read' : 'Saved run', deployments);
  mkdirSync('out', { recursive: true });
  const target = resolve('out', live ? 'live.html' : 'report.html');
  writeFileSync(target, html);
  console.log(target);
  if (command === 'serve') {
    createServer((req, res) => {
      if (req.url !== '/') return res.writeHead(404).end();
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(html);
    }).listen(4186, '127.0.0.1', () => console.log('http://127.0.0.1:4186'));
  }
  const expected =
    series.before.decision.ok &&
    series.fixed.decision.ok &&
    series.candidate.decision.rows.map((r) => r.state).join(',') ===
      'ready,ready,drift,blocked,blocked';
  if (!expected) process.exitCode = 2;
}
main(process.argv.slice(2)).catch((e) => {
  console.error('OrbitCheck stopped. ' + e.message);
  process.exitCode = 2;
});
