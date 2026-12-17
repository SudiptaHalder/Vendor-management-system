import { Request, Response, NextFunction } from 'express';

// Staff roles (users.role). "store" users post GRNs (movement 105);
// vendors log in separately and never reach these routes.
export const STAFF_ROLES = ['super_admin', 'admin', 'manager', 'member', 'store'] as const;
export const USER_ADMIN_ROLES = ['super_admin', 'admin'];
export const GRN_ROLES = ['super_admin', 'admin', 'store'];

// Use after authMiddleware, which puts the user on req.user
export const requireRole = (...roles: string[]) => (req: Request, res: Response, next: NextFunction) => {
  const role = (req as any).user?.role;
  if (!role || !roles.includes(role)) {
    return res.status(403).json({ success: false, error: 'You do not have access to this action' });
  }
  next();
};
