/**
 * Seeds a realistic demo workspace: a team, services with on-call rotations and
 * ~30 days of incident history (so the dashboard metrics are meaningful).
 *
 *   npm run seed            # refuses to touch a non-empty database
 *   npm run seed -- --reset # wipes IncidentHub collections first
 */
const bcrypt = require('bcryptjs');
const env = require('../src/config/env');
const { connectDB, mongoose } = require('../src/config/db');
const User = require('../src/models/User');
const Service = require('../src/models/Service');
const Incident = require('../src/models/Incident');
const Event = require('../src/models/Event');
const { Counter } = require('../src/models/Counter');
const { generateApiKey } = require('../src/utils/apiKey');

const MIN = 60000;
const DAY = 24 * 60 * MIN;
const PASSWORD = 'password123';

// Deterministic pseudo-random so every seed looks the same.
let seed = 42;
const rand = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const between = (a, b) => a + rand() * (b - a);

const TEAM = [
  { name: 'Asha Admin', email: 'admin@incidenthub.dev', role: 'admin' },
  { name: 'Rahul Verma', email: 'rahul@incidenthub.dev', role: 'member' },
  { name: 'Priya Nair', email: 'priya@incidenthub.dev', role: 'member' },
  { name: 'Dev Patel', email: 'dev@incidenthub.dev', role: 'member' },
];

const SERVICES = [
  {
    name: 'payment-api', description: 'Card & UPI payment processing (Node.js, EKS)', ackTimeoutMinutes: 10,
    alerts: [
      ['High 5xx rate on POST /payments', 'critical', 'payment-api-7d9f'],
      ['p99 latency above 2s on /checkout', 'high', 'payment-api-7d9f'],
      ['Payment gateway timeout rate > 3%', 'high', 'razorpay-client'],
      ['Pod restart loop: payment-worker', 'medium', 'k8s/prod'],
    ],
  },
  {
    name: 'orders-db', description: 'Primary MongoDB cluster for orders', ackTimeoutMinutes: 15,
    alerts: [
      ['Replication lag above 30s', 'high', 'orders-db-2'],
      ['Disk usage above 85%', 'medium', 'orders-db-1'],
      ['Connection pool exhausted', 'critical', 'orders-db-1'],
      ['Slow queries > 500ms spiking', 'medium', 'orders-db-1'],
    ],
  },
  {
    name: 'auth-service', description: 'Login, sessions and OTP delivery', ackTimeoutMinutes: 15,
    alerts: [
      ['Login error rate above 5%', 'critical', 'auth-1'],
      ['OTP SMS delivery failures', 'high', 'sms-provider'],
      ['TLS certificate expires in 7 days', 'low', 'auth.example.com'],
    ],
  },
  {
    name: 'email-worker', description: 'Transactional email queue consumer', ackTimeoutMinutes: 30,
    alerts: [
      ['Queue backlog above 10k messages', 'medium', 'sqs/email-jobs'],
      ['Bounce rate above 8%', 'low', 'ses'],
      ['Worker heartbeat missing', 'high', 'email-worker-1'],
    ],
  },
];

const NOTES = [
  'Checking recent deploys - last release went out 20 min before the alert.',
  'Dashboards show the spike started on a single node.',
  'Rolled back to the previous version, watching error rate.',
  'Scaled the deployment from 4 to 8 replicas.',
  'Upstream provider status page reports degraded performance.',
  'Error rate back to baseline, keeping it open for 10 more minutes.',
];

async function main() {
  const reset = process.argv.includes('--reset');
  await connectDB(env.MONGO_URI);
  await mongoose.syncIndexes();

  if ((await User.countDocuments()) > 0 && !reset) {
    console.error('Database is not empty. Run with --reset to wipe IncidentHub data and reseed.');
    process.exit(1);
  }
  if (reset) {
    await Promise.all([User, Service, Incident, Event, Counter].map((M) => M.deleteMany({})));
  }

  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const users = await User.insertMany(TEAM.map((u) => ({ ...u, passwordHash })));
  const now = Date.now();

  const keys = {};
  const services = [];
  for (const [i, s] of SERVICES.entries()) {
    const { key, hash, prefix } = generateApiKey();
    keys[s.name] = key;
    // Each service has a different rotation order so on-call differs per service.
    const rotation = [...users.slice(i % users.length), ...users.slice(0, i % users.length)].slice(0, 3);
    services.push(await Service.create({
      name: s.name,
      description: s.description,
      apiKeyHash: hash,
      apiKeyPrefix: prefix,
      onCall: rotation.map((u) => u._id),
      rotationStart: new Date(now - 10 * DAY),
      rotationPeriodDays: 7,
      ackTimeoutMinutes: s.ackTimeoutMinutes,
      createdBy: users[0]._id,
    }));
  }

  const incidents = [];
  const events = [];
  let number = 0;
  const ev = (incident, type, message, at, actor) => events.push({
    incident: incident._id, type, message, actor: actor ? actor._id : undefined, createdAt: new Date(at),
  });

  // ~45 resolved incidents spread over the last 30 days.
  for (let n = 0; n < 45; n += 1) {
    const si = Math.floor(rand() * services.length);
    const service = services[si];
    const [title, severity, source] = pick(SERVICES[si].alerts);
    const triggeredAt = now - between(0.3, 30) * DAY;
    const responder = pick(users);
    const ackAt = triggeredAt + between(0.5, severity === 'critical' ? 6 : 25) * MIN;
    const resolvedAt = ackAt + between(5, severity === 'low' ? 600 : 140) * MIN;
    const auto = rand() < 0.3;
    const alertCount = Math.max(1, Math.round(between(1, severity === 'critical' ? 60 : 18)));
    number += 1;
    const incident = {
      _id: new mongoose.Types.ObjectId(),
      number, service: service._id, title, severity, source, status: 'resolved',
      fingerprint: `seed-${number}`, alertCount, lastAlertAt: new Date(resolvedAt - 2 * MIN),
      assignee: responder._id, triggeredAt: new Date(triggeredAt),
      acknowledgedAt: new Date(ackAt), acknowledgedBy: responder._id,
      resolvedAt: new Date(resolvedAt), resolvedBy: auto ? undefined : responder._id, autoResolved: auto,
      recentAlerts: [{ receivedAt: new Date(triggeredAt), title, severity, source, details: { seeded: true } }],
    };
    ev(incident, 'triggered', `Triggered by alert from ${source}: ${title}`, triggeredAt);
    ev(incident, 'assigned', `Auto-assigned to on-call responder ${responder.name}`, triggeredAt + 1000);
    ev(incident, 'acknowledged', `Acknowledged by ${responder.name}`, ackAt, responder);
    ev(incident, 'note', pick(NOTES), ackAt + between(2, 20) * MIN, responder);
    ev(incident, 'resolved', auto ? 'Resolved automatically (the monitoring source reported recovery)' : `Resolved by ${responder.name}`, resolvedAt, auto ? null : responder);

    if (severity === 'critical' && rand() < 0.6) {
      incident.postmortem = {
        summary: `${title} on ${service.name} for ${Math.round((resolvedAt - triggeredAt) / MIN)} minutes. Customers saw failed requests.`,
        rootCause: 'A configuration change reduced the connection pool size below peak traffic needs.',
        resolution: 'Reverted the configuration and restarted affected pods.',
        actionItems: [
          { text: 'Add an alert on connection pool saturation (80%)', done: rand() < 0.5 },
          { text: 'Require load-test sign-off for pool/config changes', done: false },
        ],
        updatedAt: new Date(resolvedAt + 3 * 60 * MIN),
        updatedBy: responder._id,
      };
      ev(incident, 'postmortem', `Post-mortem written by ${responder.name}`, resolvedAt + 3 * 60 * MIN, responder);
    }
    incidents.push(incident);
  }

  // A few incidents that are open right now.
  const openSpecs = [
    [0, 'High 5xx rate on POST /payments', 'critical', 'payment-api-7d9f', 'triggered', 7, 34],
    [1, 'Replication lag above 30s', 'high', 'orders-db-2', 'acknowledged', 42, 12],
    [3, 'Queue backlog above 10k messages', 'medium', 'sqs/email-jobs', 'triggered', 95, 6],
  ];
  for (const [si, title, severity, source, status, minutesAgo, alertCount] of openSpecs) {
    const service = services[si];
    const assignee = users.find((u) => String(u._id) === String(service.onCall[0]));
    const triggeredAt = now - minutesAgo * MIN;
    number += 1;
    const fingerprint = `seed-open-${number}`;
    const incident = {
      _id: new mongoose.Types.ObjectId(),
      number, service: service._id, title, severity, source, status, fingerprint,
      openKey: `${service._id}:${fingerprint}`, alertCount, lastAlertAt: new Date(now - MIN),
      assignee: assignee._id, triggeredAt: new Date(triggeredAt), escalationLevel: 0,
      recentAlerts: [{ receivedAt: new Date(now - MIN), title, severity, source, details: { seeded: true } }],
    };
    ev(incident, 'triggered', `Triggered by alert from ${source}: ${title}`, triggeredAt);
    ev(incident, 'assigned', `Auto-assigned to on-call responder ${assignee.name}`, triggeredAt + 1000);
    if (status === 'acknowledged') {
      incident.acknowledgedAt = new Date(triggeredAt + 4 * MIN);
      incident.acknowledgedBy = assignee._id;
      ev(incident, 'acknowledged', `Acknowledged by ${assignee.name}`, triggeredAt + 4 * MIN, assignee);
      ev(incident, 'note', 'Lag correlates with a nightly analytics job - throttling it now.', triggeredAt + 15 * MIN, assignee);
    } else {
      incident.nextEscalationAt = new Date(triggeredAt + service.ackTimeoutMinutes * MIN);
    }
    incidents.push(incident);
  }

  await Incident.insertMany(incidents);
  // Raw insert so the historical createdAt timestamps are kept.
  await Event.collection.insertMany(events);
  await Counter.findOneAndUpdate({ _id: 'incident' }, { seq: number }, { upsert: true });

  console.log('\nSeeded IncidentHub demo data');
  console.log(`  ${users.length} users, ${services.length} services, ${incidents.length} incidents, ${events.length} timeline events\n`);
  console.log(`  Sign in: ${TEAM[0].email} / ${PASSWORD}  (all demo users share this password)\n`);
  console.log('  Integration keys (shown only now):');
  for (const [name, key] of Object.entries(keys)) console.log(`    ${name.padEnd(14)} ${key}`);
  console.log(`\n  Try: npm run simulate -- --key ${keys['payment-api']}\n`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
