const { describe, test, before, after, beforeEach } = require('node:test');
const { expect } = require('expect');
const { startDb, clearDb, stopDb, registerAdmin, createService, ingest } = require('./helpers');
const Incident = require('../src/models/Incident');
const Event = require('../src/models/Event');

let apiKey;
let admin;

before(startDb);
after(stopDb);
beforeEach(async () => {
  await clearDb();
  admin = await registerAdmin();
  ({ apiKey } = await createService(admin.token, { onCall: [admin.user._id] }));
});

const cpuAlert = { title: 'CPU above 90%', severity: 'warning', source: 'api-1' };

describe('POST /api/ingest - authentication & validation', () => {
  test('rejects missing and invalid API keys', async () => {
    const { request, app } = require('./helpers');
    await request(app).post('/api/ingest').send(cpuAlert).expect(401);
    await ingest('ih_wrong', cpuAlert).expect(401);
  });

  test('rejects an alert without a title', async () => {
    const res = await ingest(apiKey, { severity: 'critical' }).expect(400);
    expect(res.body.error).toBe('Invalid alert payload');
  });

  test('rejects non-object bodies', async () => {
    await ingest(apiKey, [1, 2]).expect(400);
  });
});

describe('deduplication', () => {
  test('creates an incident for the first alert and assigns the on-call responder', async () => {
    const res = await ingest(apiKey, cpuAlert).expect(202);
    expect(res.body).toMatchObject({ received: 1, created: 1, deduplicated: 0 });

    const incident = await Incident.findOne();
    expect(incident).toMatchObject({ number: 1, status: 'triggered', severity: 'medium', alertCount: 1 });
    expect(String(incident.assignee)).toBe(admin.user._id);
    expect(await Event.countDocuments({ type: 'triggered' })).toBe(1);
  });

  test('groups repeated alerts into one incident', async () => {
    for (let i = 0; i < 5; i += 1) await ingest(apiKey, cpuAlert).expect(202);
    const incidents = await Incident.find();
    expect(incidents).toHaveLength(1);
    expect(incidents[0].alertCount).toBe(5);
    expect(incidents[0].recentAlerts).toHaveLength(5);
  });

  test('fingerprint ignores case/whitespace of the title but respects the source', async () => {
    await ingest(apiKey, cpuAlert);
    await ingest(apiKey, { ...cpuAlert, title: '  cpu ABOVE 90%  ' });
    await ingest(apiKey, { ...cpuAlert, source: 'api-2' });
    expect(await Incident.countDocuments()).toBe(2);
  });

  test('an explicit dedupKey groups alerts with different titles', async () => {
    await ingest(apiKey, { title: 'Checkout latency 2s', dedupKey: 'checkout-slo' });
    await ingest(apiKey, { title: 'Checkout latency 3s', dedupKey: 'checkout-slo' });
    expect(await Incident.countDocuments()).toBe(1);
  });

  test('concurrent duplicate alerts still produce exactly one incident', async () => {
    await Promise.all(Array.from({ length: 15 }, () => ingest(apiKey, cpuAlert)));
    const incidents = await Incident.find();
    expect(incidents).toHaveLength(1);
    expect(incidents[0].alertCount).toBe(15);
  });

  test('a higher-severity duplicate raises severity, a lower one does not lower it', async () => {
    await ingest(apiKey, { ...cpuAlert, severity: 'warning' });
    await ingest(apiKey, { ...cpuAlert, severity: 'critical' });
    await ingest(apiKey, { ...cpuAlert, severity: 'info' });
    const incident = await Incident.findOne();
    expect(incident.severity).toBe('critical');
    expect(await Event.countDocuments({ type: 'severity_changed' })).toBe(1);
  });

  // Regression for a Code0 finding: concurrent raises could leave the lower severity in place.
  test('concurrent severity raises always end at the highest severity', async () => {
    await ingest(apiKey, { ...cpuAlert, severity: 'low' });
    await Promise.all(['medium', 'high', 'critical', 'high', 'medium']
      .map((severity) => ingest(apiKey, { ...cpuAlert, severity })));
    expect((await Incident.findOne()).severity).toBe('critical');
  });

  test('after an incident is resolved, the same alert opens a new incident', async () => {
    await ingest(apiKey, cpuAlert);
    await ingest(apiKey, { ...cpuAlert, action: 'resolve' }).expect(202);
    const res = await ingest(apiKey, cpuAlert);
    expect(res.body.created).toBe(1);
    const incidents = await Incident.find().sort({ number: 1 });
    expect(incidents.map((i) => [i.number, i.status])).toEqual([[1, 'resolved'], [2, 'triggered']]);
  });
});

describe('resolve events', () => {
  test('auto-resolves the matching open incident', async () => {
    await ingest(apiKey, cpuAlert);
    const res = await ingest(apiKey, { ...cpuAlert, action: 'resolve' });
    expect(res.body.resolved).toBe(1);
    const incident = await Incident.findOne();
    expect(incident).toMatchObject({ status: 'resolved', autoResolved: true });
    expect(incident.resolvedAt).toBeInstanceOf(Date);
  });

  test('a resolve with no matching open incident is ignored', async () => {
    const res = await ingest(apiKey, { ...cpuAlert, action: 'resolve' }).expect(202);
    expect(res.body.ignored).toBe(1);
    expect(await Incident.countDocuments()).toBe(0);
  });
});

describe('batch and Alertmanager payloads', () => {
  test('accepts a native batch of events', async () => {
    const res = await ingest(apiKey, {
      events: [cpuAlert, cpuAlert, { title: 'Disk full', severity: 'critical', source: 'db-1' }],
    }).expect(202);
    expect(res.body).toMatchObject({ received: 3, created: 2, deduplicated: 1 });
  });

  test('reports the index of the invalid event in a batch', async () => {
    const res = await ingest(apiKey, { events: [cpuAlert, { severity: 'low' }] }).expect(400);
    expect(res.body.details[0].path).toMatch(/^events\.1/);
  });

  test('understands Prometheus Alertmanager webhooks (firing then resolved)', async () => {
    const alert = {
      labels: { alertname: 'HighErrorRate', severity: 'critical', instance: 'checkout-7f9' },
      annotations: { summary: 'Checkout 5xx rate above 5%', description: 'Error rate 7.2% for 5m' },
      fingerprint: 'a1b2c3d4',
    };
    await ingest(apiKey, { version: '4', status: 'firing', alerts: [{ ...alert, status: 'firing' }] }).expect(202);
    let incident = await Incident.findOne();
    expect(incident).toMatchObject({
      title: 'Checkout 5xx rate above 5%', severity: 'critical', source: 'checkout-7f9', status: 'triggered',
    });

    await ingest(apiKey, { version: '4', status: 'resolved', alerts: [{ ...alert, status: 'resolved' }] }).expect(202);
    incident = await Incident.findOne();
    expect(incident.status).toBe('resolved');
  });
});
