
require('dotenv').config();

const mongoose = require('mongoose');
const User = require('../models/User');
const bcrypt = require('bcryptjs');

const seedAdmin = async () => {
  try {
    if (!process.env.MONGODB_URI) {
      throw new Error('MONGODB_URI is missing from .env');
    }

    await mongoose.connect(process.env.MONGODB_URI);

    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    const name = process.env.ADMIN_NAME;
    const phone = process.env.ADMIN_PHONE;

    if (!email || !password || !name || !phone) {
      throw new Error('Set ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME and ADMIN_PHONE in .env');
    }

    if (password.length < 8) {
      throw new Error('Admin password must be at least 8 characters');
    }

    const existingAdmin = await User.findOne({
      role: 'admin'
    });

    if (existingAdmin) {
      console.log('An admin account already exists:', existingAdmin.email);
      return;
    }

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      throw new Error('This email already belongs to another account');
    }

    const admin = await User.create({
      name,
      email,
      password,
      phone,
      role: 'admin'
    });

    console.log('First admin created successfully!');
    console.log('Email:', admin.email);
  } catch (error) {
    console.error('Admin seeding failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

seedAdmin();
