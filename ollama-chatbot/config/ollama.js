// Central configuration for Ollama and chat behaviour.
// Every value can be overridden through environment variables (see .env).
import 'dotenv/config';

const toPositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const toNonNegativeFloat = (value, fallback) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

// History is stored as user/assistant pairs, so the window must be an even number (min 2).
const toEvenWindow = (value) => Math.max(2, Math.floor(value / 2) * 2);

export const ollamaConfig = Object.freeze({
  // Ollama should stay bound to localhost; only this backend talks to it.
  baseUrl: (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
  model: process.env.OLLAMA_MODEL || 'llama3.2:1b',

  // Max time for a complete (non-streaming) response, and for the first streamed chunk.
  requestTimeoutMs: toPositiveInt(process.env.OLLAMA_TIMEOUT_MS, 120000),
  // Max silence allowed between two streamed chunks.
  streamIdleTimeoutMs: toPositiveInt(process.env.OLLAMA_STREAM_IDLE_TIMEOUT_MS, 60000),
  // Health check should fail fast.
  healthTimeoutMs: toPositiveInt(process.env.OLLAMA_HEALTH_TIMEOUT_MS, 5000),

  // How long Ollama keeps the model loaded in memory after a request.
  keepAlive: process.env.OLLAMA_KEEP_ALIVE || '5m',

  // Model generation options passed to Ollama.
  options: Object.freeze({
    temperature: toNonNegativeFloat(process.env.OLLAMA_TEMPERATURE, 0.7),
    num_ctx: toPositiveInt(process.env.OLLAMA_NUM_CTX, 4096),
  }),
});

export const chatConfig = Object.freeze({
  // Max characters in a single user message.
  maxMessageLength: toPositiveInt(process.env.MAX_MESSAGE_LENGTH, 4000),
  // Max characters for one message inside client-supplied history (AI replies can be long).
  maxHistoryContentLength: toPositiveInt(process.env.MAX_HISTORY_CONTENT_LENGTH, 16000),
  // How many previous messages (user + assistant) are kept and sent to the model.
  maxHistoryMessages: toEvenWindow(toPositiveInt(process.env.MAX_HISTORY_MESSAGES, 20)),
  // Idle sessions are removed after this many minutes.
  sessionTtlMs: toPositiveInt(process.env.SESSION_TTL_MINUTES, 60) * 60 * 1000,
  // Upper bound on in-memory sessions; the least recently used session is evicted first.
  maxSessions: toPositiveInt(process.env.MAX_SESSIONS, 1000),
});
