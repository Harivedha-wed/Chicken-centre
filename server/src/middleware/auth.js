import jwt from 'jsonwebtoken';
import { env } from '../config.js';

export function requireAdmin(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  try {
    req.admin = jwt.verify(token, env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Admin login required' });
  }
}