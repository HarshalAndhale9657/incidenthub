#!/usr/bin/env node
/**
 * Alert simulator: plays a realistic outage against a service's integration endpoint,
 * the way a monitoring tool would, so you can watch deduplication, auto-assignment,
 * escalation and auto-resolve happen live.
 *
 *   node scripts/simulate.js --key <SERVICE_API_KEY> [--url http://localhost:5000] [--resolve-after 30] [--fast]
 */
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};

const KEY = opt('key', process.env.INCIDENTHUB_KEY);
const BASE = opt('url', process.env.INCIDENTHUB_URL || 'http://localhost:5000').replace(/\/$/, '');
const RESOLVE_AFTER = Number(opt('resolve-after', '20'));
const FAST = args.includes('--fast');

if (!KEY) {
  console.error('Usage: node scripts/simulate.js --key <SERVICE_API_KEY> [--url http://localhost:5000] [--resolve-after 20] [--fast]');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, FAST ? 0 : ms));

async function send(body) {
  const res = await fetch(`${BASE}/api/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': KEY },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${data.error || 'request failed'}`);
  return data;
}

// The outage: a bad deploy makes checkout fail; error-rate alerts fire repeatedly from the same pod,
// latency alerts follow, and the database starts to struggle.
const ERRORS = { title: 'High 5xx rate on POST /checkout', severity: 'warning', source: 'checkout-pod-1', details: { errorRate: '6.1%' } };
const LATENCY = { title: 'p99 latency above 2s on /checkout', severity: 'high', source: 'checkout-pod-1', details: { p99: '2.4s' } };
const DB = { title: 'Database connection pool exhausted', severity: 'critical', source: 'orders-db-1', dedupKey: 'orders-db-pool' };

async function main() {
  console.log(`Simulating an outage against ${BASE}\n`);
  let sent = 0;
  const incidents = new Map();
  const track = (summary) => {
    for (const i of summary.incidents) incidents.set(String(i.id), i.number);
  };

  for (let i = 0; i < 12; i += 1) {
    // Severity escalates as the outage worsens: warning -> critical.
    const sev = i < 6 ? 'warning' : 'critical';
    const r = await send({ ...ERRORS, severity: sev, details: { errorRate: `${(6 + i * 1.3).toFixed(1)}%` } });
    sent += 1;
    track(r);
    console.log(`  alert ${String(sent).padStart(2)} -> ${r.created ? 'NEW incident' : 'deduplicated'} #${r.incidents[0].number} (${ERRORS.title}, ${sev})`);
    await sleep(400);
    if (i % 3 === 2) {
      const l = await send(LATENCY);
      sent += 1;
      track(l);
      console.log(`  alert ${String(sent).padStart(2)} -> ${l.created ? 'NEW incident' : 'deduplicated'} #${l.incidents[0].number} (${LATENCY.title})`);
    }
  }
  const batch = await send({ events: [DB, DB, DB, DB] });
  sent += 4;
  track(batch);
  console.log(`  alerts ${sent - 3}-${sent} (batch) -> ${batch.created} new, ${batch.deduplicated} deduplicated (${DB.title})`);

  console.log(`\n${sent} alerts sent -> ${incidents.size} incidents (${Math.round((1 - incidents.size / sent) * 100)}% noise reduction)`);
  console.log('Open the dashboard to see them. Acknowledge one, leave another to escalate.\n');

  if (RESOLVE_AFTER > 0) {
    console.log(`Monitoring will report recovery in ${RESOLVE_AFTER}s (use --resolve-after 0 to skip)…`);
    await sleep(RESOLVE_AFTER * 1000);
    const r = await send({ events: [{ ...ERRORS, action: 'resolve' }, { ...LATENCY, action: 'resolve' }] });
    console.log(`Recovery sent -> ${r.resolved} incident(s) auto-resolved, ${r.ignored} already closed.`);
    console.log('The database incident stays open - it needs a human to resolve it and write a post-mortem.');
  }
}

main().catch((err) => {
  console.error(`Simulation failed: ${err.message}`);
  if (err.cause && err.cause.code === 'ECONNREFUSED') console.error(`Is the API running at ${BASE}?`);
  process.exit(1);
});
