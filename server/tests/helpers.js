require('./setupEnv');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');

let mongod;
const app = createApp();

/**
 * Test database, in order of preference:
 *  1. MONGO_URI_TEST, if set
 *  2. a MongoDB already running on localhost:27017
 *  3. an in-memory MongoDB (mongodb-memory-server downloads a binary on first use)
 * Each test file uses its own throwaway database, dropped afterwards.
 */
async function startDb() {
  const dbName = `incidenthub_test_${process.pid}`;
  const uri = process.env.MONGO_URI_TEST || 'mongodb://127.0.0.1:27017';
  try {
    await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: process.env.MONGO_URI_TEST ? 10000 : 1500 });
  } catch (err) {
    if (process.env.MONGO_URI_TEST) throw err;
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri(), { dbName });
  }
  await mongoose.syncIndexes();
}

async function clearDb() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
}

async function stopDb() {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
}

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function registerAdmin(overrides = {}) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Asha Admin', email: 'admin@test.dev', password: 'password123', ...overrides });
  return { token: res.body.token, user: res.body.user };
}

async function addMember(adminToken, name, email) {
  const res = await request(app)
    .post('/api/users')
    .set(auth(adminToken))
    .send({ name, email, password: 'password123' });
  const login = await request(app).post('/api/auth/login').send({ email, password: 'password123' });
  return { user: res.body.user, token: login.body.token };
}

async function createService(token, body = {}) {
  const res = await request(app).post('/api/services').set(auth(token)).send({ name: 'payment-api', ...body });
  return res.body; // { service, apiKey }
}

function ingest(apiKey, body) {
  return request(app).post('/api/ingest').set('X-API-Key', apiKey).send(body);
}

module.exports = { app, request, startDb, clearDb, stopDb, auth, registerAdmin, addMember, createService, ingest };
