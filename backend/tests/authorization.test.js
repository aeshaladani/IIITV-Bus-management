const mongoose = require('mongoose');
const { api, createUser, authHeader } = require('./helpers');

const id = new mongoose.Types.ObjectId().toString();

// [method, path, roles that ARE allowed]
const routes = [
  ['get', '/api/buses', ['student', 'driver', 'admin']],
  ['post', '/api/buses', ['admin']],
  ['put', `/api/buses/${id}`, ['admin']],
  ['delete', `/api/buses/${id}`, ['admin']],
  ['get', '/api/buses/drivers/list', ['admin']],
  ['get', '/api/buses/driver/assigned', ['driver']],
  ['get', '/api/buses/demand/check', ['admin']],
  ['get', '/api/bookings/my-bookings', ['student', 'driver', 'admin']],
  ['get', '/api/bookings/all', ['admin', 'driver']],
  ['post', '/api/notifications/departure', ['driver', 'admin']],
  ['get', '/api/complaints/all', ['admin']],
  ['put', `/api/complaints/${id}`, ['admin']]
];

const roles = ['student', 'driver', 'admin'];
const tokens = {};

beforeAll(async () => {
  for (const r of roles) tokens[r] = (await createUser(r)).token;
});

describe.each(routes)('%s %s', (method, path, allowed) => {
  test('401 without a token', async () => {
    const res = await api()[method](path).send({});
    expect(res.status).toBe(401);
  });

  test.each(roles)('role: %s', async (role) => {
    const res = await api()[method](path).set(authHeader(tokens[role])).send({});
    if (allowed.includes(role)) {
      expect([401, 403]).not.toContain(res.status);
    } else {
      expect(res.status).toBe(403);
    }
  });
});

describe('public routes', () => {
  test('GET /api/contacts needs no login and returns contact details', async () => {
    const res = await api().get('/api/contacts');
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    res.body.forEach((c) => {
      expect(c).toEqual(expect.objectContaining({
        role: expect.any(String),
        name: expect.any(String),
        phone: expect.any(String),
        email: expect.any(String)
      }));
    });
  });
});