
const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
  student: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  bus: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Bus',
    required: true
  },
  bookingDate: {
    type: Date,
    required: true
  },
  seatNumber: {
    type: Number,
    required: true
  },
  status: {
    type: String,
    enum: ['confirmed', 'cancelled', 'completed'],
    default: 'confirmed'
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Prevent duplicate active bookings, but allow rebooking after cancellation.
bookingSchema.index(
  { student: 1, bus: 1, bookingDate: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'confirmed' }
  }
);

// Prevent two confirmed bookings from using the same seat on the same date.
bookingSchema.index(
  { bus: 1, bookingDate: 1, seatNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'confirmed' }
  }
);

module.exports = mongoose.model('Booking', bookingSchema);
