const express = require('express');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const validate = require('../middleware/validate');
const { z } = require('../utils/validators');
const { signToken, requireAuth } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimits');

const router = express.Router();

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  password: z.string().min(1, 'Password is required'),
});

/** Lets the UI know whether this is a fresh install (first user becomes admin) and if sign-up is open. */
router.get('/setup-status', async (_req, res) => {
  const users = await User.countDocuments();
  res.json({ needsSetup: users === 0, signupOpen: users === 0 || env.ALLOW_SIGNUP });
});

router.post('/register', authLimiter, validate(registerSchema), async (req, res) => {
  const users = await User.countDocuments();
  if (users > 0 && !env.ALLOW_SIGNUP) {
    throw new AppError(403, 'Self sign-up is disabled. Ask an admin to add you from the Team page.');
  }
  const { name, email, password } = req.body;
  if (await User.exists({ email })) throw new AppError(409, 'An account with this email already exists');

  const user = await User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(password, 10),
    role: users === 0 ? 'admin' : 'member',
  });
  res.status(201).json({ token: signToken(user), user });
});

router.post('/login', authLimiter, validate(loginSchema), async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new AppError(401, 'Invalid email or password');
  }
  res.json({ token: signToken(user), user });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
