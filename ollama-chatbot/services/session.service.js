// Conversation session storage (in-memory).
//
// Every function is async on purpose: the interface stays the same when this
// in-memory Map is swapped for MongoDB/Redis (see README "MongoDB integration").
import { randomUUID } from 'crypto';
import { chatConfig } from '../config/ollama.js';
import { AppError } from '../middleware/error.middleware.js';

/** @type {Map<string, {id: string, messages: Array, busy: boolean, createdAt: number, updatedAt: number}>} */
const sessions = new Map();

const nowIso = () => new Date().toISOString();
const cloneMessages = (messages) => messages.map((m) => ({ ...m }));

// The Map keeps insertion order, so re-inserting on access makes the first key the least recently used.
const touch = (session) => {
  session.updatedAt = Date.now();
  sessions.delete(session.id);
  sessions.set(session.id, session);
};

const evictIfFull = () => {
  if (sessions.size < chatConfig.maxSessions) return;
  for (const [id, session] of sessions) {
    if (!session.busy) {
      sessions.delete(id);
      return;
    }
  }
  throw new AppError(503, 'SERVER_BUSY', 'Too many active conversations. Please try again later.');
};

const trimToWindow = (messages) =>
  messages.length > chatConfig.maxHistoryMessages
    ? messages.slice(-chatConfig.maxHistoryMessages)
    : messages;

const createSession = (id, seedHistory = []) => {
  evictIfFull();
  const timestamp = Date.now();
  const session = {
    id,
    messages: trimToWindow(seedHistory.map((m) => ({ ...m, createdAt: nowIso() }))),
    busy: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  sessions.set(id, session);
  return session;
};

/**
 * Get (or create) a session and lock it for one request/response exchange.
 * The lock stops two simultaneous requests from interleaving the same conversation.
 *
 * @param {string|undefined} sessionId existing id, or undefined to start a new conversation
 * @param {Array<{role: string, content: string}>|undefined} seedHistory only allowed for new sessions
 * @returns {Promise<{id: string, isNew: boolean, messages: Array}>}
 */
export const openSession = async (sessionId, seedHistory) => {
  let session = sessionId ? sessions.get(sessionId) : undefined;
  let isNew = false;

  if (session) {
    if (seedHistory) {
      throw new AppError(
        400,
        'HISTORY_NOT_ALLOWED',
        'history can only be provided when starting a new session.'
      );
    }
    if (session.busy) {
      throw new AppError(
        409,
        'SESSION_BUSY',
        'This session is already processing a message. Please wait for it to finish.'
      );
    }
  } else {
    // Unknown/expired id (e.g. after a server restart) or no id: start a fresh conversation.
    session = createSession(sessionId || randomUUID(), seedHistory);
    isNew = true;
  }

  session.busy = true;
  touch(session);

  return { id: session.id, isNew, messages: cloneMessages(session.messages) };
};

/** Save a completed exchange (user message + assistant reply) and trim old history. */
export const appendExchange = async (sessionId, userMessage, assistantMessage) => {
  const session = sessions.get(sessionId);
  if (!session) return;

  const createdAt = nowIso();
  session.messages.push(
    { role: 'user', content: userMessage, createdAt },
    { role: 'assistant', content: assistantMessage, createdAt: nowIso() }
  );
  session.messages = trimToWindow(session.messages);
  touch(session);
};

/** Unlock a session after its exchange finished (successfully or not). */
export const releaseSession = async (sessionId) => {
  const session = sessions.get(sessionId);
  if (session) session.busy = false;
};

/** @returns {Promise<null | {sessionId: string, messages: Array, createdAt: string, updatedAt: string}>} */
export const getSessionHistory = async (sessionId) => {
  const session = sessions.get(sessionId);
  if (!session) return null;

  return {
    sessionId: session.id,
    messageCount: session.messages.length,
    messages: cloneMessages(session.messages),
    createdAt: new Date(session.createdAt).toISOString(),
    updatedAt: new Date(session.updatedAt).toISOString(),
  };
};

/** @returns {Promise<boolean>} true if a session was deleted */
export const deleteSession = async (sessionId) => {
  const session = sessions.get(sessionId);
  if (!session) return false;
  if (session.busy) {
    throw new AppError(409, 'SESSION_BUSY', 'Cannot delete a session while it is responding.');
  }
  return sessions.delete(sessionId);
};

export const getActiveSessionCount = async () => sessions.size;

// Periodically drop idle sessions. unref() lets the process exit normally.
const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - chatConfig.sessionTtlMs;
  for (const [id, session] of sessions) {
    if (!session.busy && session.updatedAt < cutoff) sessions.delete(id);
  }
}, 60 * 1000);
cleanupTimer.unref();
