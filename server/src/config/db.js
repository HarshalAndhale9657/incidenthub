const mongoose = require('mongoose');

mongoose.set('strictQuery', true);

// Remove internal fields from every JSON response.
mongoose.plugin((schema) => {
  schema.set('toJSON', {
    versionKey: false,
    transform: (_doc, ret) => {
      delete ret.passwordHash;
      delete ret.apiKeyHash;
      delete ret.openKey;
      return ret;
    },
  });
});

async function connectDB(uri) {
  await mongoose.connect(uri);
  return mongoose.connection;
}

module.exports = { connectDB, mongoose };
