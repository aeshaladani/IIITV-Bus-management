const jwt = require('jsonwebtoken');
const { api, createUser, clearDB, authHeader } = require('./helpers');
const User = require('../models/User');

const valid = (o = {}) => ({
  name: 'Aesha',
  email: `u${Date.now()}${Math.floor(Math.random() * 1e6)}@test.com`,
  password: 'secret123',
  phone: '9876543210',
  role: 'student',
  enrollmentNo: '2023001',
  ...o
});

beforeEach(clearDB);

describe('POST /api/auth/register', () => {
  test('registers a student and returns a token without the password', async () => {
    const res = await api().post('/api/auth/register').send(valid());
    expect(res.status).toBe(201);
    expect(res.body.token).toBeDefined();
    expect(res.body.password).toBeUndefined();
  });

  test('stores the password hashed', async () => {
    const body = valid();
    await api().post('/api/auth/register').send(body);
    const saved = await User.findOne({ email: body.email });
    expect(saved.password).not.toBe(body.password);
    expect(saved.password.startsWith('$2')).toBe(true);
  });

  test('rejects a duplicate email', async () => {
    const body = valid();
    await api().post('/api/auth/register').send(body);
    const res = await api().post('/api/auth/register').send(body);
    expect(res.status).toBe(400);
  });

  test('RISK: missing email returns 400, not 500', async () => {
    const { email, ...body } = valid();
    const res = await api().post('/api/auth/register').send(body);
    expect(res.status).toBe(400);
  });

  test('RISK: missing password returns 400, not 500', async () => {
    const { password, ...body } = valid();
    const res = await api().post('/api/auth/register').send(body);
    expect(res.status).toBe(400);
  });

  test('RISK: malformed email is rejected', async () => {
    const res = await api().post('/api/auth/register').send(valid({ email: 'not-an-email' }));
    expect(res.status).toBe(400);
  });

  test('RISK: very short password is rejected', async () => {
    const res = await api().post('/api/auth/register').send(valid({ password: '1' }));
    expect(res.status).toBe(400);
  });

  test('RISK: invalid role returns 400', async () => {
    const res = await api().post('/api/auth/register').send(valid({ role: 'superuser' }));
    expect(res.status).toBe(400);
  });

  test('RISK: public registration cannot create an admin', async () => {
    const res = await api().post('/api/auth/register').send(valid({ role: 'admin' }));
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  test('RISK: emails differing only by case count as duplicates', async () => {
    await api().post('/api/auth/register').send(valid({ email: 'Case@Test.com' }));
    const res = await api().post('/api/auth/register').send(valid({ email: 'case@test.com' }));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/auth/login', () => {
  const credentials = { email: 'login@test.com', password: 'secret123' };

  beforeEach(async () => {
    await createUser('student', credentials);
  });

  test('logs in with correct credentials', async () => {
    const res = await api().post('/api/auth/login').send(credentials);
    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    expect(res.body.role).toBe('student');
  });

  test('rejects a wrong password', async () => {
    const res = await api().post('/api/auth/login').send({ ...credentials, password: 'wrong' });
    expect(res.status).toBe(401);
  });

  test('rejects an unknown email', async () => {
    const res = await api().post('/api/auth/login').send({ email: 'nobody@test.com', password: 'x' });
    expect(res.status).toBe(401);
  });

  test('RISK: login without a password returns 4xx, not a 500 crash', async () => {
    const res = await api().post('/api/auth/login').send({ email: credentials.email });
    expect([400, 401]).toContain(res.status);
  });

  test('RISK: login with an empty body returns 4xx', async () => {
    const res = await api().post('/api/auth/login').send({});
    expect([400, 401]).toContain(res.status);
  });
});

describe('GET /api/auth/me', () => {
  test('returns the user without the password', async () => {
    const { token, user } = await createUser('student');
    const res = await api().get('/api/auth/me').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(user.email);
    expect(res.body.password).toBeUndefined();
  });

  test('401 without a token', async () => {
    expect((await api().get('/api/auth/me')).status).toBe(401);
  });

  test('401 with a malformed token', async () => {
    const res = await api().get('/api/auth/me').set(authHeader('garbage'));
    expect(res.status).toBe(401);
  });

  test('401 with an expired token', async () => {
    const { user } = await createUser('student');
    const expired = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: -10 });
    expect((await api().get('/api/auth/me').set(authHeader(expired))).status).toBe(401);
  });

  test('401 with a token signed using the wrong secret', async () => {
    const { user } = await createUser('student');
    const forged = jwt.sign({ id: user._id }, 'wrong_secret');
    expect((await api().get('/api/auth/me').set(authHeader(forged))).status).toBe(401);
  });

  test('401 when the user was deleted after the token was issued', async () => {
    const { user, token } = await createUser('student');
    await User.deleteOne({ _id: user._id });
    expect((await api().get('/api/auth/me').set(authHeader(token))).status).toBe(401);
  });
});