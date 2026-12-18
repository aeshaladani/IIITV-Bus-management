jest.mock('node-cron', () => ({ schedule: jest.fn() }));

const mongoose = require('mongoose');
const { api, createUser, createBus, clearDB, authHeader, localDate } = require('./helpers');
const { io } = require('../server');
const Booking = require('../models/Booking');
const Notification = require('../models/Notification');

const seed = (student, bus, dateStr, status = 'confirmed', seatNumber = 1) =>
  Booking.create({
    student: student._id, bus: bus._id,
    bookingDate: new Date(`${dateStr}T00:00:00.000Z`),
    seatNumber, status
  });

describe('POST /api/notifications/departure (driver button)', () => {
  let driver, student, bus, emit, ioSpy;

  beforeEach(async () => {
    await clearDB();
    driver = await createUser('driver');
    student = await createUser('student');
    bus = await createBus({ driver: driver.user._id });
    emit = jest.fn();
    ioSpy = jest.spyOn(io, 'to').mockReturnValue({ emit });
  });

  afterEach(() => {
  if (ioSpy) {
    ioSpy.mockRestore();
  }
    });

  const send = (token, busId) =>
    api().post('/api/notifications/departure').set(authHeader(token)).send({ busId: String(busId) });

  test('notifies today passengers, stores one notification and pushes a socket event to each', async () => {
    const s2 = await createUser('student');
    await seed(student.user, bus, localDate(0), 'confirmed', 1);
    await seed(s2.user, bus, localDate(0), 'confirmed', 2);

    const res = await send(driver.token, bus._id);
    expect(res.status).toBe(201);
    expect(res.body.recipientCount).toBe(2);

    const stored = await Notification.findOne();
    expect(stored.users).toHaveLength(2);
    expect(ioSpy).toHaveBeenCalledWith(String(student.user._id));
    expect(emit).toHaveBeenCalledWith('newNotification', expect.anything());
    expect(emit).toHaveBeenCalledTimes(2);
  });

  test('ignores passengers booked for other days', async () => {
    await seed(student.user, bus, localDate(1));
    const res = await send(driver.token, bus._id);
    expect(res.status).toBe(404);
    expect(await Notification.countDocuments()).toBe(0);
  });

  test('ignores cancelled bookings', async () => {
    await seed(student.user, bus, localDate(0), 'cancelled');
    expect((await send(driver.token, bus._id)).status).toBe(404);
  });

  test('does not notify passengers of a different bus', async () => {
    const other = await createBus();
    await seed(student.user, other, localDate(0));
    expect((await send(driver.token, bus._id)).status).toBe(404);
  });

  test('400 when busId is missing', async () => {
    const res = await api().post('/api/notifications/departure').set(authHeader(driver.token)).send({});
    expect(res.status).toBe(400);
  });

  test('students cannot send departure alerts', async () => {
    expect((await send(student.token, bus._id)).status).toBe(403);
  });

  test("RISK: a driver cannot send alerts for another driver's bus", async () => {
    const otherDriver = await createUser('driver');
    const otherBus = await createBus({ driver: otherDriver.user._id });
    await seed(student.user, otherBus, localDate(0));
    const res = await send(driver.token, otherBus._id);
    expect(res.status).toBe(403);
  });

  test('RISK: malformed busId returns 400/404, not 500', async () => {
    const res = await send(driver.token, 'bad-id');
    expect([400, 404]).toContain(res.status);
  });
});

describe('GET /api/notifications/my-notifications and PUT /:id/read', () => {
  let a, b, bus;

  beforeEach(async () => {
    await clearDB();
    a = await createUser('student');
    b = await createUser('student');
    bus = await createBus();
  });

  const make = (users) => Notification.create({ users: users.map((u) => u._id), bus: bus._id, message: 'hi', type: 'departure' });

  test('returns only my notifications, newest first', async () => {
    const first = await make([a.user]);
    await new Promise((r) => setTimeout(r, 5));
    const second = await make([a.user]);
    await make([b.user]);
    const res = await api().get('/api/notifications/my-notifications').set(authHeader(a.token));
    expect(res.body.map((n) => n._id)).toEqual([String(second._id), String(first._id)]);
  });

  test('marks my notification as read', async () => {
    const n = await make([a.user]);
    const res = await api().put(`/api/notifications/${n._id}/read`).set(authHeader(a.token));
    expect(res.status).toBe(200);
    expect(res.body.isRead).toBe(true);
  });

  test('404 for an unknown notification', async () => {
    const res = await api().put(`/api/notifications/${new mongoose.Types.ObjectId()}/read`).set(authHeader(a.token));
    expect(res.status).toBe(404);
  });

  test("RISK: cannot mark someone else's notification as read", async () => {
    const n = await make([a.user]);
    const res = await api().put(`/api/notifications/${n._id}/read`).set(authHeader(b.token));
    expect(res.status).toBe(403);
  });

  test('RISK: malformed id returns 400/404, not 500', async () => {
    const res = await api().put('/api/notifications/bad-id/read').set(authHeader(a.token));
    expect([400, 404]).toContain(res.status);
  });
});

describe('cron: automatic departure alerts (5 minutes before)', () => {
  const cron = require('node-cron');
  const { scheduleNotifications } = require('../utils/notificationService');

  const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const departingIn = (min) => hhmm(new Date(Date.now() + min * 60000));
  const crossesMidnight = new Date(Date.now() + 5 * 60000).getDate() !== new Date().getDate();
  const maybe = crossesMidnight ? test.skip : test;

  let tick, cronEmit, student;

  beforeEach(async () => {
    await clearDB();
    student = await createUser('student');
    cron.schedule.mockClear();
    cronEmit = jest.fn();
    scheduleNotifications({ to: jest.fn(() => ({ emit: cronEmit })) });
    tick = cron.schedule.mock.calls[0][1];
  });

  maybe('notifies today passengers of a bus leaving in 5 minutes', async () => {
    const bus = await createBus({ departureTime: departingIn(5) });
    await seed(student.user, bus, localDate(0));
    await tick();
    expect(await Notification.countDocuments({ bus: bus._id, type: 'departure' })).toBe(1);
    expect(cronEmit).toHaveBeenCalledWith('newNotification', expect.anything());
  });

  maybe('does not send twice when the job runs again in the same window', async () => {
    const bus = await createBus({ departureTime: departingIn(5) });
    await seed(student.user, bus, localDate(0));
    await tick();
    await tick();
    expect(await Notification.countDocuments({ bus: bus._id })).toBe(1);
  });

  maybe("ignores tomorrow's and cancelled bookings", async () => {
    const bus = await createBus({ departureTime: departingIn(5) });
    const s2 = await createUser('student');
    await seed(student.user, bus, localDate(1));
    await seed(s2.user, bus, localDate(0), 'cancelled');
    await tick();
    expect(await Notification.countDocuments()).toBe(0);
  });

  maybe('skips inactive buses', async () => {
    const bus = await createBus({ departureTime: departingIn(5), status: 'inactive' });
    await seed(student.user, bus, localDate(0));
    await tick();
    expect(await Notification.countDocuments()).toBe(0);
  });

  maybe('sends nothing when nobody has booked', async () => {
    await createBus({ departureTime: departingIn(5) });
    await tick();
    expect(await Notification.countDocuments()).toBe(0);
  });

  test('does not notify for a bus leaving in 20 minutes', async () => {
    const bus = await createBus({ departureTime: departingIn(20) });
    await seed(student.user, bus, localDate(0));
    await tick();
    expect(await Notification.countDocuments()).toBe(0);
  });
});