const mongoose = require('mongoose');
const { api, createUser, createBus, clearDB, authHeader, dateOffset, futureDate } = require('./helpers');
const Booking = require('../models/Booking');

let student, bus, date;

const book = (token, busId, bookingDate) =>
  api().post('/api/bookings').set(authHeader(token)).send({ busId: String(busId), bookingDate });

beforeEach(async () => {
  await clearDB();
  student = await createUser('student');
  bus = await createBus();
  date = dateOffset(3);
});

describe('POST /api/bookings: basics', () => {
  test('401 without a token', async () => {
    const res = await api().post('/api/bookings').send({ busId: String(bus._id), bookingDate: date });
    expect(res.status).toBe(401);
  });

  test('books a seat and assigns seat 1', async () => {
    const res = await book(student.token, bus._id, date);
    expect(res.status).toBe(201);
    expect(res.body.seatNumber).toBe(1);
    expect(res.body.status).toBe('confirmed');
  });

  test('second student gets seat 2', async () => {
    const s2 = await createUser('student');
    await book(student.token, bus._id, date);
    const res = await book(s2.token, bus._id, date);
    expect(res.body.seatNumber).toBe(2);
  });

  test('stores the date as UTC midnight', async () => {
    await book(student.token, bus._id, date);
    const saved = await Booking.findOne();
    expect(saved.bookingDate.toISOString()).toBe(`${date}T00:00:00.000Z`);
  });

  test('same student can book the same bus on different dates', async () => {
    expect((await book(student.token, bus._id, dateOffset(3))).status).toBe(201);
    expect((await book(student.token, bus._id, dateOffset(4))).status).toBe(201);
  });

  test('same student can book different buses on the same date', async () => {
    const other = await createBus();
    expect((await book(student.token, bus._id, date)).status).toBe(201);
    expect((await book(student.token, other._id, date)).status).toBe(201);
  });
});

describe('POST /api/bookings: validation', () => {
  test('missing bookingDate returns 400', async () => {
    const res = await api().post('/api/bookings').set(authHeader(student.token)).send({ busId: String(bus._id) });
    expect(res.status).toBe(400);
  });

  test('missing busId is rejected', async () => {
    const res = await api().post('/api/bookings').set(authHeader(student.token)).send({ bookingDate: date });
    expect([400, 404]).toContain(res.status);
  });

  test('unknown bus is rejected', async () => {
    const res = await book(student.token, new mongoose.Types.ObjectId(), date);
    expect([400, 404]).toContain(res.status);
  });

  test('malformed busId is rejected', async () => {
    const res = await book(student.token, 'bad-id', date);
    expect([400, 404]).toContain(res.status);
  });

  test('invalid date string is rejected and nothing is stored', async () => {
    const res = await book(student.token, bus._id, 'not-a-date');
    expect(res.status).toBe(400);
    expect(await Booking.countDocuments()).toBe(0);
  });

  test('duplicate booking (same student, bus, date) is rejected', async () => {
    await book(student.token, bus._id, date);
    const res = await book(student.token, bus._id, date);
    expect(res.status).toBe(400);
    expect(await Booking.countDocuments({ status: 'confirmed' })).toBe(1);
  });

  test('RISK: cannot book on a day the bus does not operate', async () => {
    const monday = await createBus({ daysOfOperation: ['Monday'] });
    const res = await book(student.token, monday._id, futureDate('Tuesday'));
    expect(res.status).toBe(400);
  });

  test('RISK: cannot book a date in the past', async () => {
    const res = await book(student.token, bus._id, dateOffset(-2));
    expect(res.status).toBe(400);
  });

  test('RISK: cannot book an inactive or maintenance bus', async () => {
    const inactive = await createBus({ status: 'inactive' });
    const maint = await createBus({ status: 'maintenance' });
    expect((await book(student.token, inactive._id, date)).status).toBe(400);
    expect((await book(student.token, maint._id, date)).status).toBe(400);
  });

  test('RISK: only students can book (a driver cannot)', async () => {
    const driver = await createUser('driver');
    const res = await book(driver.token, bus._id, date);
    expect(res.status).toBe(403);
  });
});

describe('capacity', () => {
  test('rejects the booking once the bus is full for that date', async () => {
    const small = await createBus({ totalSeats: 2 });
    const [s2, s3] = [await createUser('student'), await createUser('student')];
    expect((await book(student.token, small._id, date)).status).toBe(201);
    expect((await book(s2.token, small._id, date)).status).toBe(201);
    const res = await book(s3.token, small._id, date);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no seats/i);
  });

  test('full on one date does not block another date', async () => {
    const small = await createBus({ totalSeats: 1 });
    const s2 = await createUser('student');
    await book(student.token, small._id, dateOffset(3));
    expect((await book(s2.token, small._id, dateOffset(4))).status).toBe(201);
  });

  test('a cancelled seat is freed and reused', async () => {
    const small = await createBus({ totalSeats: 2 });
    const [s2, s3] = [await createUser('student'), await createUser('student')];
    const first = await book(student.token, small._id, date);
    await book(s2.token, small._id, date);
    await api().delete(`/api/bookings/${first.body._id}`).set(authHeader(student.token));
    const res = await book(s3.token, small._id, date);
    expect(res.status).toBe(201);
    expect(res.body.seatNumber).toBe(1);
  });

  test('RISK: a student can rebook the same bus/date after cancelling', async () => {
    const first = await book(student.token, bus._id, date);
    await api().delete(`/api/bookings/${first.body._id}`).set(authHeader(student.token));
    const res = await book(student.token, bus._id, date);
    expect(res.status).toBe(201);
  });
});

describe('DELETE /api/bookings/:id', () => {
  test('owner cancels a booking', async () => {
    const b = await book(student.token, bus._id, date);
    const res = await api().delete(`/api/bookings/${b.body._id}`).set(authHeader(student.token));
    expect(res.status).toBe(200);
    expect((await Booking.findById(b.body._id)).status).toBe('cancelled');
  });

  test("another student cannot cancel someone else's booking", async () => {
    const other = await createUser('student');
    const b = await book(student.token, bus._id, date);
    const res = await api().delete(`/api/bookings/${b.body._id}`).set(authHeader(other.token));
    expect(res.status).not.toBe(200);
    expect((await Booking.findById(b.body._id)).status).toBe('confirmed');
  });

  test('cancelling twice is rejected', async () => {
    const b = await book(student.token, bus._id, date);
    await api().delete(`/api/bookings/${b.body._id}`).set(authHeader(student.token));
    const res = await api().delete(`/api/bookings/${b.body._id}`).set(authHeader(student.token));
    expect(res.status).toBe(400);
  });

  test('unknown or malformed ids are rejected', async () => {
    const unknown = await api().delete(`/api/bookings/${new mongoose.Types.ObjectId()}`).set(authHeader(student.token));
    const bad = await api().delete('/api/bookings/bad-id').set(authHeader(student.token));
    expect([400, 404]).toContain(unknown.status);
    expect([400, 404]).toContain(bad.status);
  });
});

describe('GET bookings', () => {
  test('my-bookings returns only my non-cancelled bookings, newest date first', async () => {
    const other = await createUser('student');
    await book(student.token, bus._id, dateOffset(3));
    await book(student.token, bus._id, dateOffset(5));
    const cancelled = await book(student.token, bus._id, dateOffset(4));
    await api().delete(`/api/bookings/${cancelled.body._id}`).set(authHeader(student.token));
    await book(other.token, bus._id, dateOffset(3));

    const res = await api().get('/api/bookings/my-bookings').set(authHeader(student.token));
    expect(res.body).toHaveLength(2);
    expect(new Date(res.body[0].bookingDate) > new Date(res.body[1].bookingDate)).toBe(true);
  });

  test('admin can list all bookings', async () => {
    const admin = await createUser('admin');
    await book(student.token, bus._id, date);
    const res = await api().get('/api/bookings/all').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
  });

  test("RISK: a student cannot read everyone's bookings", async () => {
    const res = await api().get('/api/bookings/all').set(authHeader(student.token));
    expect(res.status).toBe(403);
  });
});

describe('concurrency', () => {
  test('RISK: 10 simultaneous requests for the last seat produce exactly one booking', async () => {
    const tiny = await createBus({ totalSeats: 1 });
    const users = await Promise.all(Array.from({ length: 10 }, () => createUser('student')));
    const results = await Promise.all(users.map((u) => book(u.token, tiny._id, date)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Booking.countDocuments({ bus: tiny._id, status: 'confirmed' })).toBe(1);
  });

  test('RISK: concurrent bookings never exceed capacity or reuse a seat number', async () => {
    const five = await createBus({ totalSeats: 5 });
    const users = await Promise.all(Array.from({ length: 10 }, () => createUser('student')));
    await Promise.all(users.map((u) => book(u.token, five._id, date)));
    const confirmed = await Booking.find({ bus: five._id, status: 'confirmed' });
    expect(confirmed.length).toBeLessThanOrEqual(5);
    const seats = confirmed.map((b) => b.seatNumber);
    expect(new Set(seats).size).toBe(seats.length);
  });

  test('a double-click (5 identical requests) creates a single booking', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => book(student.token, bus._id, date)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Booking.countDocuments({ student: student.user._id, status: 'confirmed' })).toBe(1);
  });
});