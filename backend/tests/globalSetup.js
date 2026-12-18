const { MongoMemoryReplSet } = require('mongodb-memory-server');

module.exports = async () => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGO_URI_TEST = repl.getUri();
  globalThis.__REPL__ = repl;
};