import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from './config.js';
import publicRoutes from './routes/public.js';
import adminRoutes from './routes/admin.js';
import { errorHandler } from './middleware/errorHandler.js';

const app = express();
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const clientDist = path.join(projectRoot, 'client', 'dist');
const adminDist = path.join(projectRoot, 'admin', 'dist');
app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGINS.split(',') }));
app.use(express.json({ limit: '100kb' }));

app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);

if (existsSync(path.join(adminDist, 'index.html'))) {
  app.use('/admin', express.static(adminDist));
  app.get('/admin/{*path}', (req, res) => {
    res.sendFile(path.join(adminDist, 'index.html'));
  });
}

if (existsSync(path.join(clientDist, 'index.html'))) {
  app.use(express.static(clientDist));
  app.get('/{*path}', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/') ||
        req.path === '/admin' || req.path.startsWith('/admin/')) {
      return next();
    }
    if (!req.accepts('html')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use(errorHandler);

export default app;