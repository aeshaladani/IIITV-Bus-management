
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Bus = require('../models/Bus');
const { protect, authorize } = require('../middleware/auth');
const redis = require('../utils/redisClient');

const DAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday',
  'Thursday', 'Friday', 'Saturday'
];

const httpError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const validId = (id) => mongoose.Types.ObjectId.isValid(id);

const errorResponse = (res, error) => {
  const status = error.status ||
    (error.name === 'CastError' || error.name === 'ValidationError' ? 400 : 500);
  return res.status(status).json({ message: error.message });
};

// Get current user's bookings
router.get('/my-bookings', protect, async (req, res) => {
  try {
    const bookings = await Booking.find({
      student: req.user._id,
      status: { $ne: 'cancelled' }
    }).populate('bus').sort('-bookingDate');

    res.json(bookings);
  } catch (error) {
    errorResponse(res, error);
  }
});

// Create booking
router.post('/', protect, async (req, res) => {
  if (req.user.role !== 'student') {
    return res.status(403).json({ message: 'Only students can book buses' });
  }

  const { busId, bookingDate } = req.body || {};

  if (!busId || !validId(busId)) {
    return res.status(400).json({ message: 'A valid bus ID is required' });
  }

  if (!bookingDate) {
    return res.status(400).json({ message: 'Booking date is required' });
  }

  const parsedDate = new Date(bookingDate);

  if (Number.isNaN(parsedDate.getTime())) {
    return res.status(400).json({ message: 'Invalid booking date' });
  }

  const normalizedDate = new Date(Date.UTC(
    parsedDate.getUTCFullYear(),
    parsedDate.getUTCMonth(),
    parsedDate.getUTCDate()
  ));

  const today = new Date();
  const todayUTC = new Date(Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate()
  ));

  if (normalizedDate < todayUTC) {
    return res.status(400).json({ message: 'Cannot book a date in the past' });
  }

  const session = await mongoose.startSession();

  try {
    let createdBooking;

    await session.withTransaction(async () => {
      const bus = await Bus.findById(busId).session(session);

      if (!bus) {
        throw httpError(404, 'Bus not found');
      }

      if (bus.status !== 'active') {
        throw httpError(400, 'This bus is not available for booking');
      }

      const dayName = DAYS[normalizedDate.getUTCDay()];

      if (!Array.isArray(bus.daysOfOperation) ||
          !bus.daysOfOperation.includes(dayName)) {
        throw httpError(400, 'Bus does not operate on this day');
      }

      // Force concurrent booking transactions for this bus to conflict.
      // MongoDB retries a transaction that encounters a write conflict.
      await Bus.updateOne(
        { _id: bus._id },
        { $inc: { __v: 1 } },
        { session }
      );

      const existingBooking = await Booking.findOne({
        student: req.user._id,
        bus: busId,
        bookingDate: normalizedDate,
        status: 'confirmed'
      }).session(session);

      if (existingBooking) {
        throw httpError(400, 'You already have a booking for this bus on this date');
      }

      const bookedSeats = await Booking.find({
        bus: busId,
        bookingDate: normalizedDate,
        status: 'confirmed'
      }).select('seatNumber').session(session);

      if (bookedSeats.length >= bus.totalSeats) {
        throw httpError(400, 'No seats available for this date');
      }

      const occupied = new Set(bookedSeats.map((item) => item.seatNumber));
      let seatNumber = 1;

      while (occupied.has(seatNumber)) {
        seatNumber++;
      }

      const [booking] = await Booking.create([{
        student: req.user._id,
        bus: busId,
        bookingDate: normalizedDate,
        seatNumber,
        status: 'confirmed'
      }], { session });

      createdBooking = booking;
    });

    await redis.del('buses:active');
    return res.status(201).json(createdBooking);
  } catch (error) {
    return errorResponse(res, error);
  } finally {
    await session.endSession();
  }
});

// Cancel booking
router.delete('/:id', protect, async (req, res) => {
  if (!validId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid booking ID' });
  }

  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      const booking = await Booking.findById(req.params.id).session(session);

      if (!booking) {
        throw httpError(404, 'Booking not found');
      }

      if (booking.student.toString() !== req.user._id.toString() &&
          req.user.role !== 'admin') {
        throw httpError(403, 'Not authorized');
      }

      if (booking.status === 'cancelled') {
        throw httpError(400, 'Booking already cancelled');
      }

      booking.status = 'cancelled';
      await booking.save({ session });

      result = { message: 'Booking cancelled successfully' };
    });

    await redis.del('buses:active');
    return res.json(result);
  } catch (error) {
    return errorResponse(res, error);
  } finally {
    await session.endSession();
  }
});

// Get all bookings (Admin only)
router.get('/all', protect, authorize('admin','driver'), async (req, res) => {
  try {
    const bookings = await Booking.find()
      .populate('student', 'name email enrollmentNo')
      .populate('bus')
      .sort('-createdAt');

    res.json(bookings);
  } catch (error) {
    errorResponse(res, error);
  }
});

module.exports = router;
