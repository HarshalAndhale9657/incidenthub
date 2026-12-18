const express = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Service = require('../models/Service');
const Incident = require('../models/Incident');
const AppError = require('../utils/AppError');
const validate = require('../middleware/validate');
const { z, objectId } = require('../utils/validators');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: z.enum(['admin', 'member']).default('member'),
});

const updateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  role: z.enum(['admin', 'member']).optional(),
});

const idParam = z.object({ id: objectId });

router.get('/', async (_req, res) => {
  const users = await User.find().sort({ name: 1 });
  res.json({ users });
});

router.post('/', requireAdmin, validate(createSchema), async (req, res) => {
  const { name, email, password, role } = req.body;
  if (await User.exists({ email })) throw new AppError(409, 'An account with this email already exists');
  const user = await User.create({ name, email, role, passwordHash: await bcrypt.hash(password, 10) });
  res.status(201).json({ user });
});

async function assertNotLastAdmin(user) {
  if (user.role === 'admin' && (await User.countDocuments({ role: 'admin' })) <= 1) {
    throw new AppError(409, 'There must be at least one admin');
  }
}

router.patch('/:id', requireAdmin, validate(idParam, 'params'), validate(updateSchema), async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new AppError(404, 'User not found');
  if (req.body.role && req.body.role !== user.role && req.body.role === 'member') await assertNotLastAdmin(user);
  Object.assign(user, req.body);
  await user.save();
  res.json({ user });
});

router.delete('/:id', requireAdmin, validate(idParam, 'params'), async (req, res) => {
  if (req.params.id === String(req.user._id)) throw new AppError(409, 'You cannot remove your own account');
  const user = await User.findById(req.params.id);
  if (!user) throw new AppError(404, 'User not found');
  await assertNotLastAdmin(user);
  // Remove the user from rotations and unassign their open incidents so nothing is left orphaned.
  await Service.updateMany({ onCall: user._id }, { $pull: { onCall: user._id } });
  await Incident.updateMany({ assignee: user._id, status: { $ne: 'resolved' } }, { $unset: { assignee: 1 } });
  await user.deleteOne();
  res.status(204).end();
});

module.exports = router;
