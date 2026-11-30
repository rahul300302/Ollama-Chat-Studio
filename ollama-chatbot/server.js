import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { ollamaConfig } from './config/ollama.js';
import chatRoutes from './routes/chat.routes.js';
import { AppError, errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { checkOllamaHealth } from './services/ollama.service.js';

const PORT = Number.parseInt(process.env.PORT, 10) || 5000;
const HOST = process.env.HOST || '127.0.0.1';
const JSON_BODY_LIMIT = process.env.JSON_BODY_LIMIT || '256kb';
const publicDirectory = join(dirname(fileURLToPath(import.meta.url)), 'public');

// Comma-separated list of allowed browser origins. "*" allows any origin (not recommended).
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin(origin, callback) {
    // Requests without an Origin header (Postman, curl, server-to-server) are allowed.
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new AppError(403, 'CORS_NOT_ALLOWED', 'Origin is not allowed.'));
  },
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
  maxAge: 600,
};

const app = express();

app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.get('origin');
  const requestOrigin = `${req.protocol}://${req.get('host')}`;
  if (origin && origin === requestOrigin) return next();
  return cors(corsOptions)(req, res, next);
});
app.use(express.json({ limit: JSON_BODY_LIMIT }));

app.use(express.static(publicDirectory));
app.use('/api/chat', chatRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

const server = app.listen(PORT, HOST, async () => {
  console.log(`Chatbot API listening on http://${HOST}:${PORT}`);
  console.log(`Model: ${ollamaConfig.model} | Ollama: ${ollamaConfig.baseUrl}`);

  const health = await checkOllamaHealth();
  if (!health.connected) {
    console.warn(`Warning: Ollama is not reachable (${health.reason}). Start it with "ollama serve".`);
  } else if (!health.modelAvailable) {
    console.warn(`Warning: model "${ollamaConfig.model}" is not installed. Run "ollama pull ${ollamaConfig.model}".`);
  } else {
    console.log('Ollama connected and model available.');
  }
});

server.on('error', (err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});

const shutdown = (signal) => {
  console.log(`${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  // Open SSE streams would otherwise keep the process alive.
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  setTimeout(() => process.exit(1), 10000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));

export default app;
