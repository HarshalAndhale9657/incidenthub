const { describe, test, before, after, beforeEach } = require('node:test');
const { expect } = require('expect');
const {
  app, request, startDb, clearDb, stopDb, auth, registerAdmin, addMember, createService, ingest,
} = require('./helpers');
const Incident = require('../src/models/Incident');
const Service = require('../src/models/Service');
const { runEscalations } = require('../src/jobs/escalation');
const { onCallAt, nextHandoff } = require('../src/services/oncall');

before(startDb);
after(stopDb);
beforeEach(clearDb);

describe('auth', () => {
  test('first user becomes admin, then self sign-up is closed', async () => {
    const first = await registerAdmin();
    expect(first.user.role).toBe('admin');
    expect(first.user.passwordHash).toBeUndefined();

    const res = await request(app).post('/api/auth/register')
      .send({ name: 'Eve', email: 'eve@test.dev', password: 'password123' }).expect(403);
    expect(res.body.error).toMatch(/sign-up is disabled/i);
  });

  test('validates registration input', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ name: 'A', email: 'nope', password: 'short' }).expect(400);
    expect(res.body.details.map((d) => d.path).sort()).toEqual(['email', 'name', 'password']);
  });

  test('login rejects a wrong password without revealing whether the email exists', async () => {
    await registerAdmin();
    const a = await request(app).post('/api/auth/login').send({ email: 'admin@test.dev', password: 'wrongpass' }).expect(401);
    const b = await request(app).post('/api/auth/login').send({ email: 'ghost@test.dev', password: 'wrongpass' }).expect(401);
    expect(a.body.error).toBe(b.body.error);
  });

  test('members cannot perform admin actions', async () => {
    const admin = await registerAdmin();
    const bob = await addMember(admin.token, 'Bob', 'bob@test.dev');
    await request(app).post('/api/users').set(auth(bob.token))
      .send({ name: 'Mallory', email: 'm@test.dev', password: 'password123' }).expect(403);
  });
});

describe('services', () => {
  test('API key is returned once and only its hash is stored', async () => {
    const admin = await registerAdmin();
    const { service, apiKey } = await createService(admin.token);
    expect(apiKey).toMatch(/^ih_/);
    expect(service.apiKeyHash).toBeUndefined();
    const stored = await Service.findById(service._id).select('+apiKeyHash');
    expect(stored.apiKeyHash).not.toContain(apiKey);

    const list = await request(app).get('/api/services').set(auth(admin.token)).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(apiKey);
  });

  test('rotating the key invalidates the old one', async () => {
    const admin = await registerAdmin();
    const { service, apiKey } = await createService(admin.token);
    const res = await request(app).post(`/api/services/${service._id}/rotate-key`).set(auth(admin.token)).expect(200);
    await ingest(apiKey, { title: 'x' }).expect(401);
    await ingest(res.body.apiKey, { title: 'x' }).expect(202);
  });

  test('rejects duplicate names, bad webhooks and unknown on-call users', async () => {
    const admin = await registerAdmin();
    await createService(admin.token);
    const post = (body) => request(app).post('/api/services').set(auth(admin.token)).send(body);
    await post({ name: 'payment-api' }).expect(409);
    await post({ name: 'svc-b', webhook: { url: 'ftp://x', kind: 'slack' } }).expect(400);
    await post({ name: 'svc-c', onCall: ['64b7f0c2a1b2c3d4e5f60718'] }).expect(400);
  });
});

describe('on-call rotation', () => {
  const day = 86400000;
  const start = new Date('2026-01-05T00:00:00Z');
  const service = { onCall: ['a', 'b', 'c'], rotationStart: start, rotationPeriodDays: 7 };

  test('rotates every period and wraps around', () => {
    expect(onCallAt(service, 0, new Date(start.getTime() + 1 * day))).toBe('a');
    expect(onCallAt(service, 0, new Date(start.getTime() + 8 * day))).toBe('b');
    expect(onCallAt(service, 0, new Date(start.getTime() + 22 * day))).toBe('a');
  });

  test('escalation levels walk the rotation', () => {
    const at = new Date(start.getTime() + 8 * day); // b is on call
    expect([0, 1, 2, 3].map((lvl) => onCallAt(service, lvl, at))).toEqual(['b', 'c', 'a', 'b']);
  });

  test('computes the next hand-off and handles empty rotations', () => {
    expect(nextHandoff(service, new Date(start.getTime() + 8 * day))).toEqual(new Date(start.getTime() + 14 * day));
    expect(onCallAt({ onCall: [] })).toBeNull();
  });
});

describe('escalation job', () => {
  test('escalates unacknowledged incidents to the next responder, then stops after the max level', async () => {
    const admin = await registerAdmin();
    const bob = await addMember(admin.token, 'Bob', 'bob@test.dev');
    const { apiKey } = await createService(admin.token, {
      onCall: [admin.user._id, bob.user._id], rotationStart: new Date().toISOString(), ackTimeoutMinutes: 5,
    });
    await ingest(apiKey, { title: 'Queue backlog growing', severity: 'high' });

    let incident = await Incident.findOne();
    expect(String(incident.assignee)).toBe(admin.user._id);

    // Not due yet
    expect(await runEscalations(new Date())).toBe(0);

    // 6 minutes later: escalates to Bob
    const t1 = new Date(Date.now() + 6 * 60000);
    expect(await runEscalations(t1)).toBe(1);
    incident = await Incident.findOne();
    expect(incident.escalationLevel).toBe(1);
    expect(String(incident.assignee)).toBe(bob.user._id);

    // Keep going until the cap (3 levels), then no more escalations.
    await runEscalations(new Date(t1.getTime() + 6 * 60000));
    await runEscalations(new Date(t1.getTime() + 12 * 60000));
    expect(await runEscalations(new Date(t1.getTime() + 60 * 60000))).toBe(0);
    incident = await Incident.findOne();
    expect(incident.escalationLevel).toBe(3);
    expect(incident.nextEscalationAt).toBeUndefined();
  });

  test('acknowledged incidents are never escalated', async () => {
    const admin = await registerAdmin();
    const { apiKey } = await createService(admin.token, { ackTimeoutMinutes: 1 });
    await ingest(apiKey, { title: 'Cert expires soon', severity: 'low' });
    const incident = await Incident.findOne();
    await request(app).post(`/api/incidents/${incident._id}/acknowledge`).set(auth(admin.token)).expect(200);
    expect(await runEscalations(new Date(Date.now() + 10 * 60000))).toBe(0);
  });
});

describe('stats', () => {
  test('computes MTTA, MTTR and noise reduction', async () => {
    const admin = await registerAdmin();
    const { service } = await createService(admin.token);
    const base = new Date(Date.now() - 2 * 3600000);
    const mk = (n, ackMin, resMin, alerts) => ({
      number: n, service: service._id, title: `inc ${n}`, fingerprint: `f${n}`, severity: 'high',
      status: resMin ? 'resolved' : 'triggered', alertCount: alerts, triggeredAt: base,
      acknowledgedAt: ackMin ? new Date(base.getTime() + ackMin * 60000) : undefined,
      resolvedAt: resMin ? new Date(base.getTime() + resMin * 60000) : undefined,
    });
    await Incident.create([mk(1, 2, 30, 10), mk(2, 4, 50, 5), mk(3, null, null, 5)]);

    const res = await request(app).get('/api/stats?days=7&tz=Asia/Kolkata').set(auth(admin.token)).expect(200);
    expect(res.body.window).toMatchObject({ incidents: 3, alerts: 20, resolved: 2, mttaMs: 3 * 60000, mttrMs: 40 * 60000 });
    expect(res.body.window.noiseReduction).toBeCloseTo(0.85);
    expect(res.body.open).toMatchObject({ total: 1, triggered: 1 });
    expect(res.body.perDay).toHaveLength(7);
    expect(res.body.perService[0]).toMatchObject({ name: 'payment-api', incidents: 3 });

    await request(app).get('/api/stats?tz=Mars/Base').set(auth(admin.token)).expect(400);
  });
});
