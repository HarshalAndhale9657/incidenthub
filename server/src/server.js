const env = require('./config/env');
const { connectDB, mongoose } = require('./config/db');
const { createApp } = require('./app');
const { startEscalationJob } = require('./jobs/escalation');

async function main() {
  await connectDB(env.MONGO_URI);
  await mongoose.syncIndexes();
  console.log(`[db] connected to ${env.MONGO_URI.replace(/\/\/[^@]*@/, '//***@')}`);

  const app = createApp();
  const server = app.listen(env.PORT, () => console.log(`[api] listening on http://localhost:${env.PORT}`));
  const escalationTimer = startEscalationJob();

  const shutdown = async (signal) => {
    console.log(`[api] ${signal} received, shutting down`);
    clearInterval(escalationTimer);
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[api] failed to start:', err);
  process.exit(1);
});
