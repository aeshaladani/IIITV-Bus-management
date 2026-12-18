
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Complaint = require('../models/Complaint');
const Bus = require('../models/Bus');
const { protect, authorize } = require('../middleware/auth');

const VALID_CATEGORIES = [
  'cleanliness',
  'driver_behavior',
  'timing',
  'maintenance',
  'other'
];

const VALID_STATUSES = [
  'pending',
  'in_progress',
  'resolved',
  'rejected'
];

const validId = (id) => mongoose.Types.ObjectId.isValid(id);

// Get current user's complaints
router.get('/my-complaints', protect, async (req, res) => {
  try {
    const complaints = await Complaint.find({
      student: req.user._id
    })
      .populate('bus', 'busNumber route')
      .sort('-createdAt');

    return res.json(complaints);
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
});

// Create complaint
router.post('/', protect, async (req, res) => {
  try {
    const {
      subject,
      description,
      category,
      busId,
      bus
    } = req.body || {};

    if (
      typeof subject !== 'string' || !subject.trim() ||
      typeof description !== 'string' || !description.trim() ||
      typeof category !== 'string' || !category
    ) {
      return res.status(400).json({
        message: 'Subject, description and category are required'
      });
    }

    if (!VALID_CATEGORIES.includes(category)) {
      return res.status(400).json({ message: 'Invalid complaint category' });
    }

    const linkedBus = busId || bus;

    if (linkedBus && !validId(linkedBus)) {
      return res.status(400).json({ message: 'Invalid bus ID' });
    }

    if (linkedBus && !(await Bus.exists({ _id: linkedBus }))) {
      return res.status(404).json({ message: 'Bus not found' });
    }

    const complaint = await Complaint.create({
      student: req.user._id,
      subject: subject.trim(),
      description: description.trim(),
      category,
      ...(linkedBus && { bus: linkedBus })
    });

    return res.status(201).json(complaint);
  } catch (error) {
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ message: error.message });
    }

    return res.status(500).json({ message: error.message });
  }
});

// Get all complaints (Admin only)
router.get('/all', protect, authorize('admin'), async (req, res) => {
  try {
    const complaints = await Complaint.find()
      .populate('student', 'name email phone')
      .populate('bus', 'busNumber route')
      .sort('-createdAt');

    return res.json(complaints);
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
});

// Update complaint (Admin only)
router.put('/:id', protect, authorize('admin'), async (req, res) => {
  try {
    if (!validId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid complaint ID' });
    }

    const { status, adminResponse } = req.body || {};

    if (status !== undefined && !VALID_STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Invalid complaint status' });
    }

    if (adminResponse !== undefined && typeof adminResponse !== 'string') {
      return res.status(400).json({ message: 'Invalid admin response' });
    }

    const update = {};

    if (status !== undefined) {
      update.status = status;

      if (status === 'resolved') {
        update.resolvedAt = new Date();
      }
    }

    if (adminResponse !== undefined) {
      update.adminResponse = adminResponse;
    }

    const updateOperation = { $set: update };

    if (status !== undefined && status !== 'resolved') {
      updateOperation.$unset = { resolvedAt: 1 };
    }

    const complaint = await Complaint.findByIdAndUpdate(
      req.params.id,
      updateOperation,
      {
        new: true,
        runValidators: true
      }
    );

    if (!complaint) {
      return res.status(404).json({ message: 'Complaint not found' });
    }

    return res.json(complaint);
  } catch (error) {
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ message: error.message });
    }

    return res.status(500).json({ message: error.message });
  }
});

module.exports = router;
