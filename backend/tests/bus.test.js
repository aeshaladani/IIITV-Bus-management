const mongoose = require('mongoose');
const { api, createUser, createBus, clearDB, authHeader, dateOffset } = require('./helpers');
const Bus = require('../models/Bus');
const Booking = require('../models/Booking');
const redis = require('../utils/redisClient');

let admin, student, driver;

const payload = (o = {}) => ({
  busNumber: `N${Math.random().toString(36).slice(2, 8)}`,
  route: 'Campus to Hostel',
  from: 'Campus',
  to: 'Hostel',
  departureTime: '08:00',
  totalSeats: 40,
  daysOfOperation: ['Monday', 'Tuesday'],
  ...o
});

beforeEach(async () => {
  await clearDB();
  jest.clearAllMocks();
  admin = await createUser('admin');
  student = await createUser('student');
  driver = await createUser('driver');
});

describe('POST /api/buses', () => {
  test('admin creates a bus; availableSeats starts equal to totalSeats; cache is invalidated', async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token)).send(payload({ totalSeats: 30 }));
    expect(res.status).toBe(201);
    expect(res.body.availableSeats).toBe(30);
    expect(redis.del).toHaveBeenCalledWith('buses:active');
  });

  test('assigning a driver stores driverName and driverPhone', async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token))
      .send(payload({ driver: String(driver.user._id) }));
    expect(res.status).toBe(201);
    expect(res.body.driverName).toBe(driver.user.name);
    expect(res.body.driverPhone).toBe(driver.user.phone);
  });

  test('student and driver cannot create buses', async () => {
    expect((await api().post('/api/buses').set(authHeader(student.token)).send(payload())).status).toBe(403);
    expect((await api().post('/api/buses').set(authHeader(driver.token)).send(payload())).status).toBe(403);
  });

  test('RISK: duplicate busNumber returns 400 with a clear message', async () => {
    const body = payload({ busNumber: 'DUP1' });
    await api().post('/api/buses').set(authHeader(admin.token)).send(body);
    const res = await api().post('/api/buses').set(authHeader(admin.token)).send(body);
    expect(res.status).toBe(400);
  });

  test('RISK: missing required fields returns 400, not 500', async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token)).send({ busNumber: 'X1' });
    expect(res.status).toBe(400);
  });

  test('RISK: totalSeats of 0 or negative is rejected', async () => {
    const zero = await api().post('/api/buses').set(authHeader(admin.token)).send(payload({ totalSeats: 0 }));
    const neg = await api().post('/api/buses').set(authHeader(admin.token)).send(payload({ totalSeats: -5 }));
    expect(zero.status).toBe(400);
    expect(neg.status).toBe(400);
  });

  test('RISK: invalid departureTime is rejected', async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token)).send(payload({ departureTime: '25:99' }));
    expect(res.status).toBe(400);
  });

  test('RISK: invalid day name returns 400', async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token)).send(payload({ daysOfOperation: ['Funday'] }));
    expect(res.status).toBe(400);
  });

  test('RISK: a student cannot be assigned as driver', async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token))
      .send(payload({ driver: String(student.user._id) }));
    expect(res.status).toBe(400);
  });

  test("RISK: UI sends driver '' for 'no driver' and that must be accepted", async () => {
    const res = await api().post('/api/buses').set(authHeader(admin.token)).send(payload({ driver: '' }));
    expect(res.status).toBe(201);
  });

  test('RISK: one driver cannot be assigned to two buses', async () => {
    await createBus({ driver: driver.user._id });
    const res = await api().post('/api/buses').set(authHeader(admin.token))
      .send(payload({ driver: String(driver.user._id) }));
    expect(res.status).toBe(400);
  });
});

describe('GET /api/buses', () => {
  test('requires login', async () => {
    expect((await api().get('/api/buses')).status).toBe(401);
  });

  test('returns only active buses', async () => {
    await createBus({ busNumber: 'ACT' });
    await createBus({ busNumber: 'INACT', status: 'inactive' });
    await createBus({ busNumber: 'MAINT', status: 'maintenance' });
    const res = await api().get('/api/buses').set(authHeader(student.token));
    expect(res.body.map((b) => b.busNumber)).toEqual(['ACT']);
  });

  test('cache hit is returned as is', async () => {
    redis.get.mockResolvedValueOnce([{ busNumber: 'CACHED' }]);
    const res = await api().get('/api/buses').set(authHeader(student.token));
    expect(res.body[0].busNumber).toBe('CACHED');
  });

  test('cache miss queries the database and fills the cache for 30s', async () => {
    await createBus();
    await api().get('/api/buses').set(authHeader(student.token));
    expect(redis.set).toHaveBeenCalledWith('buses:active', expect.any(Array), { ex: 30 });
  });
});

describe('GET /api/buses/:id', () => {
  test('returns the bus', async () => {
    const bus = await createBus();
    const res = await api().get(`/api/buses/${bus._id}`).set(authHeader(student.token));
    expect(res.status).toBe(200);
    expect(res.body.busNumber).toBe(bus.busNumber);
  });

  test('404 for an unknown bus', async () => {
    const res = await api().get(`/api/buses/${new mongoose.Types.ObjectId()}`).set(authHeader(student.token));
    expect(res.status).toBe(404);
  });

  test('RISK: malformed id returns 400/404, not 500', async () => {
    const res = await api().get('/api/buses/not-an-id').set(authHeader(student.token));
    expect([400, 404]).toContain(res.status);
  });
});

describe('PUT /api/buses/:id', () => {
  test('admin updates a bus and the cache is invalidated', async () => {
    const bus = await createBus();
    const res = await api().put(`/api/buses/${bus._id}`).set(authHeader(admin.token)).send({ route: 'New Route' });
    expect(res.status).toBe(200);
    expect(res.body.route).toBe('New Route');
    expect(redis.del).toHaveBeenCalledWith('buses:active');
  });

  test('unassigning a driver (driver: null) clears driverName and driverPhone', async () => {
    const bus = await createBus({ driver: driver.user._id, driverName: 'X', driverPhone: '1' });
    await api().put(`/api/buses/${bus._id}`).set(authHeader(admin.token)).send({ driver: null });
    const saved = await Bus.findById(bus._id);
    expect(saved.driver).toBeNull();
    expect(saved.driverName).toBeNull();
  });

  test("RISK: UI sends driver '' to unassign, which must work", async () => {
    const bus = await createBus({ driver: driver.user._id, driverName: 'X' });
    const res = await api().put(`/api/buses/${bus._id}`).set(authHeader(admin.token)).send({ driver: '' });
    expect(res.status).toBe(200);
    expect((await Bus.findById(bus._id)).driver).toBeFalsy();
  });

  test('404 for an unknown bus; 403 for students', async () => {
    const missing = await api().put(`/api/buses/${new mongoose.Types.ObjectId()}`).set(authHeader(admin.token)).send({});
    expect(missing.status).toBe(404);
    const bus = await createBus();
    const denied = await api().put(`/api/buses/${bus._id}`).set(authHeader(student.token)).send({});
    expect(denied.status).toBe(403);
  });

  test('RISK: invalid values are rejected on update (validators run)', async () => {
    const bus = await createBus();
    const res = await api().put(`/api/buses/${bus._id}`).set(authHeader(admin.token)).send({ totalSeats: -1 });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/buses/:id', () => {
  test('admin deletes a bus and the cache is invalidated', async () => {
    const bus = await createBus();
    const res = await api().delete(`/api/buses/${bus._id}`).set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(await Bus.findById(bus._id)).toBeNull();
    expect(redis.del).toHaveBeenCalledWith('buses:active');
  });

  test('404 for an unknown bus', async () => {
    const res = await api().delete(`/api/buses/${new mongoose.Types.ObjectId()}`).set(authHeader(admin.token));
    expect(res.status).toBe(404);
  });

  test('RISK: a bus with confirmed bookings cannot be deleted (would orphan them)', async () => {
    const bus = await createBus();
    await Booking.create({
      student: student.user._id, bus: bus._id,
      bookingDate: new Date(`${dateOffset(3)}T00:00:00.000Z`), seatNumber: 1
    });
    const res = await api().delete(`/api/buses/${bus._id}`).set(authHeader(admin.token));
    expect(res.status).toBe(400);
  });
});

describe('GET /api/buses/:id/seats?date=', () => {
  const date = dateOffset(3);
  const book = (bus, user, d, status = 'confirmed', seat = 1) =>
    Booking.create({ student: user._id, bus: bus._id, bookingDate: new Date(`${d}T00:00:00.000Z`), seatNumber: seat, status });

  test('400 when date is missing', async () => {
    const bus = await createBus();
    const res = await api().get(`/api/buses/${bus._id}/seats`).set(authHeader(student.token));
    expect(res.status).toBe(400);
  });

  test('404 for an unknown bus', async () => {
    const res = await api().get(`/api/buses/${new mongoose.Types.ObjectId()}/seats?date=${date}`).set(authHeader(student.token));
    expect(res.status).toBe(404);
  });

  test('counts only confirmed bookings for that date', async () => {
    const bus = await createBus({ totalSeats: 10 });
    const other = await createUser('student');
    await book(bus, student.user, date, 'confirmed', 1);
    await book(bus, other.user, date, 'cancelled', 2);
    const res = await api().get(`/api/buses/${bus._id}/seats?date=${date}`).set(authHeader(student.token));
    expect(res.body).toEqual({ totalSeats: 10, bookedSeats: 1, availableSeats: 9 });
  });

  test('a full date does not affect another date (stale-counter regression)', async () => {
    const bus = await createBus({ totalSeats: 1 });
    await book(bus, student.user, date);
    const full = await api().get(`/api/buses/${bus._id}/seats?date=${date}`).set(authHeader(student.token));
    const free = await api().get(`/api/buses/${bus._id}/seats?date=${dateOffset(4)}`).set(authHeader(student.token));
    expect(full.body.availableSeats).toBe(0);
    expect(free.body.availableSeats).toBe(1);
  });

  test('RISK: malformed bus id returns 400/404, not 500', async () => {
    const res = await api().get(`/api/buses/bad-id/seats?date=${date}`).set(authHeader(student.token));
    expect([400, 404]).toContain(res.status);
  });

  test('RISK: invalid date returns 400, not 500', async () => {
    const bus = await createBus();
    const res = await api().get(`/api/buses/${bus._id}/seats?date=not-a-date`).set(authHeader(student.token));
    expect(res.status).toBe(400);
  });
});

describe('GET /api/buses/drivers/list and /driver/assigned', () => {
  test('drivers list contains only drivers and no passwords', async () => {
    const res = await api().get('/api/buses/drivers/list').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].password).toBeUndefined();
  });

  test('driver sees their assigned bus', async () => {
    const bus = await createBus({ driver: driver.user._id });
    const res = await api().get('/api/buses/driver/assigned').set(authHeader(driver.token));
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(String(bus._id));
  });

  test('driver with no bus gets 404', async () => {
    const res = await api().get('/api/buses/driver/assigned').set(authHeader(driver.token));
    expect(res.status).toBe(404);
  });
});

describe('GET /api/buses/demand/check', () => {
  test('flags a route when bookings exceed 85% of capacity', async () => {
    const date = dateOffset(3);
    const bus = await createBus({ totalSeats: 2, route: 'R1' });
    const s2 = await createUser('student');
    for (const [i, u] of [student, s2].entries()) {
      await Booking.create({ student: u.user._id, bus: bus._id, bookingDate: new Date(`${date}T00:00:00.000Z`), seatNumber: i + 1 });
    }
    const res = await api().get(`/api/buses/demand/check?route=R1&date=${date}`).set(authHeader(admin.token));
    expect(res.body.needsAdditionalBus).toBe(true);
  });

  test('RISK: a route with no buses returns a finite demandPercentage (no 0/0)', async () => {
    const res = await api().get(`/api/buses/demand/check?route=Nope&date=${dateOffset(3)}`).set(authHeader(admin.token));
    expect(Number.isFinite(res.body.demandPercentage)).toBe(true);
  });
});