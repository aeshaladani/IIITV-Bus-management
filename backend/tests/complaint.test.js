const mongoose = require('mongoose');
const { api, createUser, createBus, clearDB, authHeader } = require('./helpers');
const Complaint = require('../models/Complaint');

let student, other, admin, driver;

const base = { subject: 'Dirty seats', description: 'Seats were dirty today', category: 'cleanliness' };
const file = (token, body = base) => api().post('/api/complaints').set(authHeader(token)).send(body);

beforeEach(async () => {
  await clearDB();
  student = await createUser('student');
  other = await createUser('student');
  admin = await createUser('admin');
  driver = await createUser('driver');
});

describe('POST /api/complaints', () => {
  test('student files a complaint: status pending, student taken from the token', async () => {
    const res = await file(student.token, { ...base, student: String(other.user._id) });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');
    expect(res.body.student).toBe(String(student.user._id));
  });

  test('401 without a token', async () => {
    expect((await api().post('/api/complaints').send(base)).status).toBe(401);
  });

  test('RISK: missing subject, description or category returns 400, not 500', async () => {
    expect((await file(student.token, { description: 'x', category: 'other' })).status).toBe(400);
    expect((await file(student.token, { subject: 'x', category: 'other' })).status).toBe(400);
    expect((await file(student.token, { subject: 'x', description: 'x' })).status).toBe(400);
  });

  test('RISK: invalid category returns 400', async () => {
    expect((await file(student.token, { ...base, category: 'banana' })).status).toBe(400);
  });

  test('RISK: complaint filed with busId (what the UI sends) is linked to that bus', async () => {
    const bus = await createBus();
    const res = await file(student.token, { ...base, busId: String(bus._id) });
    const saved = await Complaint.findById(res.body._id);
    expect(String(saved.bus)).toBe(String(bus._id));
  });

  test("RISK: a student cannot set status or adminResponse on their own complaint", async () => {
    const res = await file(student.token, { ...base, status: 'resolved', adminResponse: 'self approved' });
    expect(res.body.status).toBe('pending');
    expect(res.body.adminResponse).toBeUndefined();
  });

  test('empty busId from the UI is accepted', async () => {
    expect((await file(student.token, { ...base, busId: '' })).status).toBe(201);
  });
});

describe('GET complaints', () => {
  test('my-complaints returns only mine, newest first', async () => {
    const first = await file(student.token, { ...base, subject: 'first' });
    await new Promise((r) => setTimeout(r, 5));
    const second = await file(student.token, { ...base, subject: 'second' });
    await file(other.token);
    const res = await api().get('/api/complaints/my-complaints').set(authHeader(student.token));
    expect(res.body.map((c) => c._id)).toEqual([second.body._id, first.body._id]);
  });

  test('admin sees all complaints with student details', async () => {
    await file(student.token);
    await file(other.token);
    const res = await api().get('/api/complaints/all').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].student.email).toBeDefined();
    expect(res.body[0].student.password).toBeUndefined();
  });

  test('students and drivers cannot list all complaints', async () => {
    expect((await api().get('/api/complaints/all').set(authHeader(student.token))).status).toBe(403);
    expect((await api().get('/api/complaints/all').set(authHeader(driver.token))).status).toBe(403);
  });
});

describe('PUT /api/complaints/:id (admin)', () => {
  let id;
  beforeEach(async () => {
    id = (await file(student.token)).body._id;
  });

  const update = (token, body, cid = id) =>
    api().put(`/api/complaints/${cid}`).set(authHeader(token)).send(body);

  test('moves to in_progress with a response', async () => {
    const res = await update(admin.token, { status: 'in_progress', adminResponse: 'Looking into it' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('in_progress');
    expect(res.body.adminResponse).toBe('Looking into it');
  });

  test('resolving sets resolvedAt', async () => {
    const res = await update(admin.token, { status: 'resolved', adminResponse: 'Fixed' });
    expect(res.body.resolvedAt).toBeDefined();
  });

  test('RISK: re-opening a resolved complaint clears resolvedAt', async () => {
    await update(admin.token, { status: 'resolved', adminResponse: 'Fixed' });
    const res = await update(admin.token, { status: 'pending', adminResponse: 'Reopened' });
    expect(res.body.resolvedAt).toBeFalsy();
  });

  test('RISK: an invalid status is rejected', async () => {
    const res = await update(admin.token, { status: 'banana', adminResponse: 'x' });
    expect(res.status).toBe(400);
  });

  test('students cannot update complaints', async () => {
    expect((await update(student.token, { status: 'resolved' })).status).toBe(403);
  });

  test('404 for an unknown complaint', async () => {
    const res = await update(admin.token, { status: 'resolved' }, new mongoose.Types.ObjectId());
    expect(res.status).toBe(404);
  });

  test('RISK: malformed id returns 400/404, not 500', async () => {
    const res = await update(admin.token, { status: 'resolved' }, 'bad-id');
    expect([400, 404]).toContain(res.status);
  });
});