import { Router } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '@vendor-management/database';
import { requireRole, STAFF_ROLES, USER_ADMIN_ROLES } from '../middleware/requireRole';

// Staff user management (Settings > Team Members). Mounted after the global
// auth guard; only admins can list, add or change users.
const router = Router();
router.use(requireRole(...USER_ADMIN_ROLES));

const userFields = { id: true, email: true, name: true, role: true, isActive: true, createdAt: true, updatedAt: true };

const isStaffRole = (role: unknown) => typeof role === 'string' && (STAFF_ROLES as readonly string[]).includes(role);

router.get('/', async (_req, res) => {
  try {
    const users = await prisma.users.findMany({ select: userFields, orderBy: { createdAt: 'asc' } });
    res.json({ success: true, data: users });
  } catch (error: any) {
    console.error('Error fetching users:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch users' });
  }
});

router.post('/', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const role = req.body.role;

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'A valid email is required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, error: 'Password must be at least 8 characters' });
    }
    if (!isStaffRole(role)) {
      return res.status(400).json({ success: false, error: 'Invalid role' });
    }
    if (role === 'super_admin' && (req as any).user?.role !== 'super_admin') {
      return res.status(403).json({ success: false, error: 'Only a super admin can add another super admin' });
    }

    const existing = await prisma.users.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ success: false, error: 'A user with this email already exists' });
    }

    const user = await prisma.users.create({
      data: { name: name || null, email, password: await bcrypt.hash(password, 10), role },
      select: userFields
    });
    console.log(`👤 User ${user.email} (${user.role}) added by ${(req as any).user?.email}`);
    res.status(201).json({ success: true, data: user });
  } catch (error: any) {
    console.error('Error creating user:', error);
    res.status(500).json({ success: false, error: 'Failed to create user' });
  }
});

// Change role, name, active flag or reset the password
router.put('/:id', async (req, res) => {
  try {
    const me = (req as any).user;
    const target = await prisma.users.findUnique({ where: { id: req.params.id } });
    if (!target) return res.status(404).json({ success: false, error: 'User not found' });

    const data: any = {};
    if (req.body.name !== undefined) data.name = String(req.body.name).trim() || null;
    if (req.body.role !== undefined) {
      if (!isStaffRole(req.body.role)) return res.status(400).json({ success: false, error: 'Invalid role' });
      data.role = req.body.role;
    }
    if (req.body.isActive !== undefined) data.isActive = Boolean(req.body.isActive);
    if (req.body.password) {
      if (String(req.body.password).length < 8) {
        return res.status(400).json({ success: false, error: 'Password must be at least 8 characters' });
      }
      data.password = await bcrypt.hash(String(req.body.password), 10);
    }

    // Only a super admin can create or change super admins
    if ((target.role === 'super_admin' || data.role === 'super_admin') && me?.role !== 'super_admin') {
      return res.status(403).json({ success: false, error: 'Only a super admin can change a super admin' });
    }
    // Don't let admins lock themselves out
    if (target.id === me?.id && (data.isActive === false || (data.role && !USER_ADMIN_ROLES.includes(data.role)))) {
      return res.status(400).json({ success: false, error: 'You cannot deactivate yourself or remove your own admin access' });
    }

    const user = await prisma.users.update({ where: { id: target.id }, data, select: userFields });
    console.log(`👤 User ${user.email} updated by ${me?.email}:`, Object.keys(data).filter((k) => k !== 'password').concat(data.password ? ['password'] : []).join(', '));
    res.json({ success: true, data: user });
  } catch (error: any) {
    console.error('Error updating user:', error);
    res.status(500).json({ success: false, error: 'Failed to update user' });
  }
});

export default router;
