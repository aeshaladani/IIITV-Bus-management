
const express = require('express');
const mongoose = require('mongoose');

const router = express.Router();

const Bus = require('../models/Bus');
const Booking = require('../models/Booking');
const User = require('../models/User');
const { protect, authorize } = require('../middleware/auth');
const redis = require('../utils/redisClient');

const CACHE_KEY = 'buses:active';

const isValidId = (id) => /^[0-9a-fA-F]{24}$/.test(id);

const isValidDate = (date) => {
  if (!date || typeof date !== 'string') return false;
  return !Number.isNaN(new Date(date).getTime());
};

const normalizeDate = (date) => {
  const normalized = new Date(date);
  normalized.setUTCHours(0, 0, 0, 0);
  return normalized;
};

const handleError = (res, error) => {
  if (error.code === 11000) {
    return res.status(400).json({ message: 'Bus number already exists' });
  }

  if (
    error.name === 'ValidationError' ||
    error.name === 'CastError' ||
    error.name === 'BSONError'
  ) {
    return res.status(400).json({ message: error.message });
  }

  return res.status(500).json({ message: error.message });
};

const validateBusFields = (data) => {
  if (
    data.totalSeats !== undefined &&
    (!Number.isInteger(Number(data.totalSeats)) || Number(data.totalSeats) < 1)
  ) {
    return 'Total seats must be a positive integer';
  }

  if (
    data.departureTime !== undefined &&
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.departureTime)
  ) {
    return 'Invalid departure time';
  }

  const validDays = [
    'Monday', 'Tuesday', 'Wednesday', 'Thursday',
    'Friday', 'Saturday', 'Sunday'
  ];

  if (
    data.daysOfOperation !== undefined &&
    (!Array.isArray(data.daysOfOperation) ||
      data.daysOfOperation.some(day => !validDays.includes(day)))
  ) {
    return 'Invalid day of operation';
  }

  return null;
};

const getDriverDetails = async (driverId, currentBusId = null) => {
  if (!driverId) {
    return { driver: null, driverName: null, driverPhone: null };
  }

  if (!isValidId(driverId)) {
    return { error: 'Invalid driver ID' };
  }

  const driver = await User.findById(driverId);

  if (!driver || driver.role !== 'driver') {
    return { error: 'Selected user is not a valid driver' };
  }

  const existingBusQuery = { driver: driver._id };

  if (currentBusId) {
    existingBusQuery._id = { $ne: currentBusId };
  }

  const existingBus = await Bus.findOne(existingBusQuery);

  if (existingBus) {
    return { error: 'Driver is already assigned to another bus' };
  }

  return {
    driver: driver._id,
    driverName: driver.name,
    driverPhone: driver.phone
  };
};

// Get all active buses
router.get('/', protect, async (req, res) => {
  try {
    const cached = await redis.get(CACHE_KEY);

    if (cached) {
      return res.json(cached);
    }

    const buses = await Bus.find({ status: 'active' })
      .populate('driver', 'name phone');

    await redis.set(CACHE_KEY, buses, { ex: 30 });

    return res.json(buses);
  } catch (error) {
    return handleError(res, error);
  }
});

// Get all drivers
router.get('/drivers/list', protect, authorize('admin'), async (req, res) => {
  try {
    const drivers = await User.find({ role: 'driver' })
      .select('name phone email licenseNo');

    return res.json(drivers);
  } catch (error) {
    return handleError(res, error);
  }
});

// Get driver's assigned bus
router.get('/driver/assigned', protect, authorize('driver'), async (req, res) => {
  try {
    const bus = await Bus.findOne({ driver: req.user._id })
      .populate('driver', 'name phone email');

    if (!bus) {
      return res.status(404).json({ message: 'No bus assigned' });
    }

    return res.json(bus);
  } catch (error) {
    return handleError(res, error);
  }
});

// Check bus demand
router.get('/demand/check', protect, authorize('admin'), async (req, res) => {
  try {
    const { route, date } = req.query;

    if (!route || !isValidDate(date)) {
      return res.status(400).json({ message: 'Valid route and date are required' });
    }

    const buses = await Bus.find({ route, status: 'active' });

    const totalCapacity = buses.reduce(
      (sum, bus) => sum + bus.totalSeats,
      0
    );

    const bookings = buses.length
      ? await Booking.countDocuments({
          bus: { $in: buses.map(bus => bus._id) },
          bookingDate: normalizeDate(date),
          status: 'confirmed'
        })
      : 0;

    const demandPercentage = totalCapacity > 0
      ? (bookings / totalCapacity) * 100
      : 0;

    return res.json({
      route,
      totalCapacity,
      currentBookings: bookings,
      demandPercentage,
      needsAdditionalBus: demandPercentage > 85
    });
  } catch (error) {
    return handleError(res, error);
  }
});

// Get bus seats for a date
router.get('/:id/seats', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const { date } = req.query;

    if (!isValidId(id)) {
      return res.status(400).json({ message: 'Invalid bus ID' });
    }

    if (!isValidDate(date)) {
      return res.status(400).json({ message: 'Valid date is required' });
    }

    const bus = await Bus.findById(id);

    if (!bus) {
      return res.status(404).json({ message: 'Bus not found' });
    }

    const bookedCount = await Booking.countDocuments({
      bus: bus._id,
      bookingDate: normalizeDate(date),
      status: 'confirmed'
    });

    return res.json({
      totalSeats: bus.totalSeats,
      bookedSeats: bookedCount,
      availableSeats: bus.totalSeats - bookedCount
    });
  } catch (error) {
    return handleError(res, error);
  }
});

// Get bus by ID
router.get('/:id', protect, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid bus ID' });
    }

    const bus = await Bus.findById(req.params.id)
      .populate('driver', 'name phone email');

    if (!bus) {
      return res.status(404).json({ message: 'Bus not found' });
    }

    return res.json(bus);
  } catch (error) {
    return handleError(res, error);
  }
});

// Create bus
router.post('/', protect, authorize('admin'), async (req, res) => {
  try {
    const validationError = validateBusFields(req.body);

    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const busData = {
      ...req.body,
      totalSeats: req.body.totalSeats ?? 40,
      availableSeats: req.body.totalSeats ?? 40
    };

    const driverId = req.body.driver;

    if (driverId) {
      const driverDetails = await getDriverDetails(driverId);

      if (driverDetails.error) {
        return res.status(400).json({ message: driverDetails.error });
      }

      Object.assign(busData, driverDetails);
    } else {
      busData.driver = null;
      busData.driverName = null;
      busData.driverPhone = null;
    }

    const bus = await Bus.create(busData);

    await redis.del(CACHE_KEY);

    return res.status(201).json(bus);
  } catch (error) {
    return handleError(res, error);
  }
});

// Update bus
router.put('/:id', protect, authorize('admin'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({ message: 'Invalid bus ID' });
    }

    const validationError = validateBusFields(req.body);

    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const updateData = { ...req.body };

    if (Object.prototype.hasOwnProperty.call(req.body, 'driver')) {
      const driverId = req.body.driver;

      if (driverId) {
        const driverDetails = await getDriverDetails(driverId, id);

        if (driverDetails.error) {
          return res.status(400).json({ message: driverDetails.error });
        }

        Object.assign(updateData, driverDetails);
      } else {
        updateData.driver = null;
        updateData.driverName = null;
        updateData.driverPhone = null;
      }
    }

    const bus = await Bus.findByIdAndUpdate(
      id,
      updateData,
      { new: true, runValidators: true }
    ).populate('driver', 'name phone email');

    if (!bus) {
      return res.status(404).json({ message: 'Bus not found' });
    }

    await redis.del(CACHE_KEY);

    return res.json(bus);
  } catch (error) {
    return handleError(res, error);
  }
});

// Delete bus
router.delete('/:id', protect, authorize('admin'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({ message: 'Invalid bus ID' });
    }

    const bus = await Bus.findById(id);

    if (!bus) {
      return res.status(404).json({ message: 'Bus not found' });
    }

    const confirmedBookings = await Booking.countDocuments({
      bus: bus._id,
      status: 'confirmed'
    });

    if (confirmedBookings > 0) {
      return res.status(400).json({
        message: 'Cannot delete a bus with confirmed bookings'
      });
    }

    await Bus.findByIdAndDelete(id);

    await redis.del(CACHE_KEY);

    return res.json({ message: 'Bus deleted successfully' });
  } catch (error) {
    return handleError(res, error);
  }
});

module.exports = router;
