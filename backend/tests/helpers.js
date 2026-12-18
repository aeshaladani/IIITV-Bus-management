const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { app } = require('../server');
const User = require('../models/User');
const Bus = require('../models/Bus');

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const api = () => request(app);
const authHeader = (token) => ({ Authorization: `Bearer ${token}` });

let counter = 0;
const uid = () => `${Date.now()}${counter++}`;

async function createUser(role = 'student', overrides = {}) {
  const n = uid();
  const user = await User.create({
    name: `${role} ${n}`,
    email: `${role}${n}@test.com`,
    password: 'password123',
    phone: '9999999999',
    role,
    ...(role === 'student' && { enrollmentNo: `EN${n}` }),
    ...(role === 'driver' && { licenseNo: `DL${n}` }),
    ...overrides
  });
  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return { user, token };
}

async function createBus(overrides = {}) {
  const totalSeats = overrides.totalSeats ?? 40;
  return Bus.create({
    busNumber: `B${uid()}`,
    route: 'Campus to Hostel',
    from: 'Campus',
    to: 'Hostel',
    departureTime: '17:30',
    totalSeats,
    availableSeats: totalSeats,
    daysOfOperation: DAYS,
    status: 'active',
    ...overrides
  });
}

// YYYY-MM-DD, `days` from today (UTC)
function dateOffset(days) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// next date (at least minDaysAhead away) that falls on the given weekday
function futureDate(dayName, minDaysAhead = 1) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + minDaysAhead);
  while (DAYS[d.getUTCDay()] !== dayName) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// YYYY-MM-DD built from LOCAL parts, like the frontend does
function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

async function clearDB() {
  const cols = await mongoose.connection.db.collections();
  for (const c of cols) await c.deleteMany({});
}

module.exports = { api, authHeader, createUser, createBus, dateOffset, futureDate, localDate, clearDB, DAYS };