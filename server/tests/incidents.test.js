const { describe, test, before, after, beforeEach } = require('node:test');
const { expect } = require('expect');
const {
  app, request, startDb, clearDb, stopDb, auth, registerAdmin, addMember, createService, ingest,
} = require('./helpers');
const Incident = require('../src/models/Incident');
const Event = require('../src/models/Event');

let admin;
let apiKey;
let incidentId;

before(startDb);
after(stopDb);
beforeEach(async () => {
  await clearDb();
  admin = await registerAdmin();
  ({ apiKey } = await createService(admin.token));
  await ingest(apiKey, { title: 'DB connections exhausted', severity: 'critical', source: 'db-primary' });
  incidentId = String((await Incident.findOne())._id);
});

const post = (path, token, body) => request(app).post(path).set(auth(token)).send(body);

test('incident endpoints require authentication', async () => {
  await request(app).get('/api/incidents').expect(401);
  await request(app).get('/api/incidents').set(auth('garbage')).expect(401);
});

test('acknowledge -> resolve happy path records who did what', async () => {
  const ack = await post(`/api/incidents/${incidentId}/acknowledge`, admin.token).expect(200);
  expect(ack.body.incident.status).toBe('acknowledged');
  expect(ack.body.incident.acknowledgedBy.name).toBe('Asha Admin');
  // Acknowledging an unassigned incident assigns it to you.
  expect(ack.body.incident.assignee.name).toBe('Asha Admin');

  const res = await post(`/api/incidents/${incidentId}/resolve`, admin.token, { note: 'Raised pool size' }).expect(200);
  expect(res.body.incident.status).toBe('resolved');
  const types = res.body.events.map((e) => e.type);
  expect(types).toEqual(['triggered', 'acknowledged', 'resolved']);
  expect(res.body.events[2].message).toContain('Raised pool size');
});

test('invalid transitions return 409', async () => {
  await post(`/api/incidents/${incidentId}/resolve`, admin.token).expect(200);
  const res = await post(`/api/incidents/${incidentId}/acknowledge`, admin.token).expect(409);
  expect(res.body.error).toBe('Cannot acknowledge an incident that is resolved');
  await post(`/api/incidents/${incidentId}/resolve`, admin.token).expect(409);
});

// Stronger version suggested by Code0: also checks the database and timeline, not just status codes.
test('only one of two simultaneous acknowledgements wins', async () => {
  const bob = await addMember(admin.token, 'Bob', 'bob@test.dev');
  const responders = [admin, bob];
  const results = await Promise.all(
    responders.map((r) => post(`/api/incidents/${incidentId}/acknowledge`, r.token)),
  );

  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const winnerIdx = results.findIndex((r) => r.status === 200);
  const winner = responders[winnerIdx];

  // The winner is the acknowledger and, since the incident was unassigned, its owner.
  expect(results[winnerIdx].body.incident).toMatchObject({
    status: 'acknowledged',
    acknowledgedBy: { name: winner.user.name },
    assignee: { name: winner.user.name },
  });
  // The loser gets the state-machine error, not a generic failure.
  expect(results[1 - winnerIdx].body.error).toBe('Cannot acknowledge an incident that is acknowledged');

  // The database agrees, and the timeline has exactly one acknowledgement.
  const stored = await Incident.findById(incidentId);
  expect(String(stored.acknowledgedBy)).toBe(String(winner.user._id));
  expect(await Event.countDocuments({ incident: incidentId, type: 'acknowledged' })).toBe(1);
});

test('reopen restores deduplication for the incident', async () => {
  await post(`/api/incidents/${incidentId}/resolve`, admin.token);
  await post(`/api/incidents/${incidentId}/reopen`, admin.token).expect(200);
  const res = await ingest(apiKey, { title: 'DB connections exhausted', severity: 'critical', source: 'db-primary' });
  expect(res.body.deduplicated).toBe(1);
  expect(await Incident.countDocuments()).toBe(1);
});

test('reopen is refused if the same alert already opened a new incident', async () => {
  await post(`/api/incidents/${incidentId}/resolve`, admin.token);
  await ingest(apiKey, { title: 'DB connections exhausted', severity: 'critical', source: 'db-primary' });
  const res = await post(`/api/incidents/${incidentId}/reopen`, admin.token).expect(409);
  expect(res.body.error).toMatch(/#2 is already open/);
});

test('assign, change severity and add notes', async () => {
  const bob = await addMember(admin.token, 'Bob', 'bob@test.dev');
  const res = await request(app)
    .patch(`/api/incidents/${incidentId}`)
    .set(auth(admin.token))
    .send({ assignee: bob.user._id, severity: 'high' })
    .expect(200);
  expect(res.body.incident).toMatchObject({ severity: 'high', assignee: { name: 'Bob' } });

  await post(`/api/incidents/${incidentId}/notes`, bob.token, { message: '' }).expect(400);
  const noted = await post(`/api/incidents/${incidentId}/notes`, bob.token, { message: 'Looking at pgbouncer' }).expect(201);
  expect(noted.body.events.at(-1)).toMatchObject({ type: 'note', message: 'Looking at pgbouncer', actor: { name: 'Bob' } });
});

test('post-mortem is only allowed on resolved incidents', async () => {
  const pm = { summary: 'Pool exhausted', rootCause: 'Leaked connections', actionItems: [{ text: 'Add pool alarm' }] };
  await request(app).put(`/api/incidents/${incidentId}/postmortem`).set(auth(admin.token)).send(pm).expect(409);
  await post(`/api/incidents/${incidentId}/resolve`, admin.token);
  const res = await request(app).put(`/api/incidents/${incidentId}/postmortem`).set(auth(admin.token)).send(pm).expect(200);
  expect(res.body.incident.postmortem).toMatchObject({ rootCause: 'Leaked connections', actionItems: [{ text: 'Add pool alarm', done: false }] });
});

test('list supports status, severity and search filters with pagination', async () => {
  await ingest(apiKey, { title: 'Disk 85% full', severity: 'warning', source: 'db-primary' });
  const get = (qs) => request(app).get(`/api/incidents?${qs}`).set(auth(admin.token)).expect(200);

  expect((await get('status=open')).body.total).toBe(2);
  expect((await get('severity=critical')).body.items.map((i) => i.title)).toEqual(['DB connections exhausted']);
  expect((await get('q=disk')).body.total).toBe(1);
  expect((await get('q=%232')).body.items[0].number).toBe(2);
  expect((await get('limit=1&page=2')).body).toMatchObject({ page: 2, pages: 2, total: 2 });
  await request(app).get('/api/incidents?status=bogus').set(auth(admin.token)).expect(400);
});

test('returns 400 for malformed ids and 404 for unknown ones', async () => {
  await request(app).get('/api/incidents/not-an-id').set(auth(admin.token)).expect(400);
  await request(app).get('/api/incidents/64b7f0c2a1b2c3d4e5f60718').set(auth(admin.token)).expect(404);
});
