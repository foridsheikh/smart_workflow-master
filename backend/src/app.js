/**
 * Smart Workflow & Task Allocation System: Express application
 * @author Md Forid Sheikh <https://github.com/forid0000>
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { configErrors, env, isTest } from './config/env.js';
import { ensureDbReady, getStorageMode } from './config/db.js';
import { SCHEMA_VERSION } from './config/schema.js';
import { asyncHandler } from './utils/asyncHandler.js';
import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import departmentRoutes from './routes/departmentRoutes.js';
import skillRoutes from './routes/skillRoutes.js';
import employeeRoutes from './routes/employeeRoutes.js';
import projectRoutes from './routes/projectRoutes.js';
import taskRoutes from './routes/taskRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import rankingRoutes from './routes/rankingRoutes.js';
import n8nRoutes from './routes/n8nRoutes.js';
import { apiRateLimiter } from './middleware/rateLimiters.js';
import { serveAvatar } from './controllers/attachmentController.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFoundHandler } from './middleware/notFoundHandler.js';
import { startMailWorker } from './services/mailService.js';

const app = express();

// Serverless never runs server.js: send queued e-mail after each request instead of on a timer.
if (env.IS_VERCEL && !isTest) startMailWorker({ poll: false });

app.disable('x-powered-by');
// One proxy hop (Vercel / a reverse proxy) so req.ip is the real client and rate limits are per user.
app.set('trust proxy', 1);
app.use(helmet());
app.use((req, res, next) => {
  res.setHeader('X-Crafted-By', 'Md Forid Sheikh');
  next();
});

// In development any origin is accepted (Vite may pick another localhost port).
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || env.NODE_ENV !== 'production' || env.ALLOWED_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true
  })
);

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use('/api', apiRateLimiter);

app.get('/api/health', (req, res) => {
  const ok = configErrors.length === 0;
  res.status(ok ? 200 : 503).json({
    success: ok,
    status: ok ? 'UP' : 'MISCONFIGURED',
    system: 'Smart Workflow REST API',
    schemaVersion: SCHEMA_VERSION,
    storage: getStorageMode(),
    ...(ok ? {} : { configErrors }),
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
    author: { name: 'Md Forid Sheikh', url: 'https://github.com/forid0000', github: 'https://github.com/forid0000' }
  });
});

// Every API route waits until the database has been opened and migrated.
app.use(
  '/api',
  asyncHandler(async (req, res, next) => {
    if (configErrors.length > 0) {
      return res.status(503).json({
        success: false,
        message: `Server misconfigured: ${configErrors.join(' ')}`
      });
    }
    await ensureDbReady();
    next();
  })
);

// Profile photos are public but addressed by unguessable random names.
app.get('/api/files/avatars/:name', serveAvatar);

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/skills', skillRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/rankings', rankingRoutes);
app.use('/api/n8n', n8nRoutes);

// Serve the built React app (frontend/dist) when it exists, with SPA fallback,
// so `npm run build` + `npm start` runs the whole system from one port.
const frontendDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
if (!isTest && fs.existsSync(path.join(frontendDist, 'index.html'))) {
  app.use(express.static(frontendDist, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/).*/, (req, res) => res.sendFile(path.join(frontendDist, 'index.html')));
}

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
