
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const Booking = require('../models/Booking');
const Bus = require('../models/Bus');
const { protect, authorize } = require('../middleware/auth');

const validId = (id) => mongoose.Types.ObjectId.isValid(id);

// Get current user's notifications
router.get('/my-notifications', protect, async (req, res) => {
  try {
    const notifications = await Notification.find({
      users: req.user._id
    })
      .populate('bus', 'busNumber route')
      .sort('-createdAt')
      .limit(50);

    res.json(notifications);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Send departure notification
router.post('/departure', protect, authorize('driver', 'admin'), async (req, res) => {
  try {
    const { busId } = req.body || {};

    if (!busId || !validId(busId)) {
      return res.status(400).json({ message: 'A valid bus ID is required' });
    }

    const bus = await Bus.findById(busId);

    if (!bus) {
      return res.status(404).json({ message: 'Bus not found' });
    }

    // Drivers may only send alerts for their own buses.
    if (
      req.user.role === 'driver' &&
      (!bus.driver || bus.driver.toString() !== req.user._id.toString())
    ) {
      return res.status(403).json({ message: 'Not authorized for this bus' });
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const bookings = await Booking.find({
      bus: busId,
      bookingDate: { $gte: today, $lt: tomorrow },
      status: 'confirmed'
    }).populate('student', 'name email phone');

    if (bookings.length === 0) {
      return res.status(404).json({
        message: 'No passengers booked for today on this bus',
        recipientCount: 0
      });
    }

    const userIds = bookings
      .filter((booking) => booking.student)
      .map((booking) => booking.student._id);

    if (userIds.length === 0) {
      return res.status(404).json({
        message: 'No passengers booked for today on this bus',
        recipientCount: 0
      });
    }

    const notification = await Notification.create({
      users: userIds,
      bus: busId,
      message: `🚌 DEPARTURE ALERT: Bus ${bus.busNumber} (${bus.route}) will depart in 5 minutes from ${bus.from}. Please be ready!`,
      type: 'departure'
    });

    const io = req.app.get('io');

    if (io) {
      userIds.forEach((userId) => {
        io.to(userId.toString()).emit('newNotification', notification);
      });
    }

    return res.status(201).json({
      message: 'Notification sent successfully',
      recipientCount: userIds.length,
      date: today.toDateString()
    });
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500;
    return res.status(status).json({ message: error.message });
  }
});

// Mark notification as read (only for its recipient)
router.put('/:id/read', protect, async (req, res) => {
  try {
    if (!validId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid notification ID' });
    }

    const notification = await Notification.findOneAndUpdate(
      {
        _id: req.params.id,
        users: req.user._id
      },
      { $set: { isRead: true } },
      { new: true }
    );

    if (!notification) {
      const exists = await Notification.exists({ _id: req.params.id });

      if (!exists) {
        return res.status(404).json({ message: 'Notification not found' });
      }

      return res.status(403).json({ message: 'Not authorized to update this notification' });
    }

    return res.json(notification);
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
});

module.exports = router;
