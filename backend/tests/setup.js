
process.env.JWT_SECRET = 'test_jwt_secret';
process.env.NODE_ENV = 'test';

jest.mock('../utils/redisClient', () => ({
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue('OK'),
  del: jest.fn().mockResolvedValue(1)
}));

const mongoose = require('mongoose');

beforeAll(async () => {
  if (!process.env.MONGO_URI_TEST) {
    throw new Error('MONGO_URI_TEST is not configured');
  }

  await mongoose.connect(process.env.MONGO_URI_TEST, {
    dbName: `test_${process.pid}_${Date.now()}`
  });

  // Import server after connecting to the test database.
  require('../server');

  await Promise.all(
    Object.values(mongoose.models).map((model) => model.init())
  );
});

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
