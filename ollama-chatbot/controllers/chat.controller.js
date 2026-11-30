// Controllers handle HTTP request/response only.
// Ollama calls live in ollama.service.js; history lives in session.service.js.
import { ollamaConfig } from '../config/ollama.js';
import {
  generateChatResponse,
  streamChatResponse,
  checkOllamaHealth,
} from '../services/ollama.service.js';
import * as sessionService from '../services/session.service.js';
import { buildChatMessages } from '../utils/prompt.js';
import { AppError, toClientError, logError } from '../middleware/error.middleware.js';

const SSE_HEARTBEAT_MS = 15000;

/** Lock the session and build the full prompt (system + history + new message). */
const prepareConversation = async ({ message, sessionId, history }) => {
  const session = await sessionService.openSession(sessionId, history);
  return { session, messages: buildChatMessages(session.messages, message) };
};

/** Returns an AbortSignal that fires if the client disconnects before we finish responding. */
const abortOnClientDisconnect = (res) => {
  const controller = new AbortController();
  // Use `res` rather than `req`: on newer Node versions req 'close' fires as soon as the body is read.
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
};

const writeSseEvent = (res, event, data) => {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

/**
 * POST /api/chat/message
 * Body: { message: string, sessionId?: uuid, history?: [{role, content}] }
 */
export const sendMessage = async (req, res, next) => {
  let sessionId;

  try {
    const { message } = req.chat;
    const { session, messages } = await prepareConversation(req.chat);
    sessionId = session.id;
console.log("messages",messages)

    const result = await generateChatResponse(messages, { signal: abortOnClientDisconnect(res) });
    await sessionService.appendExchange(sessionId, message, result.content);

    res.status(200).json({
      success: true,
      data: {
        sessionId,
        isNewSession: session.isNew,
        reply: result.content,
        model: result.model,
        usage: result.usage,
      },
    });
  } catch (err) {
    next(err);
  } finally {
    if (sessionId) await sessionService.releaseSession(sessionId);
  }
};

/**
 * POST /api/chat/stream  (Server-Sent Events)
 * Body: same as /message.
 * Events: start -> token (many) -> done | error
 */
export const streamMessage = async (req, res, next) => {
  const { message } = req.chat;
  let session;
  let messages;

  // Validation/session errors happen before the stream opens, so they return normal JSON errors.
  try {
    ({ session, messages } = await prepareConversation(req.chat));
  } catch (err) {
    return next(err);
  }

  // 1. Initialize the SSE connection.
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // disable buffering in nginx-style proxies
  });
  res.flushHeaders();

  // 2. Abort generation if the client disconnects.
  const signal = abortOnClientDisconnect(res);

  // Comment lines keep idle connections alive through proxies/load balancers.
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
  }, SSE_HEARTBEAT_MS);

  try {
    writeSseEvent(res, 'start', {
      sessionId: session.id,
      isNewSession: session.isNew,
      model: ollamaConfig.model,
    });

    // 3. Deliver each chunk as it arrives from Ollama.
    const result = await streamChatResponse(messages, {
      signal,
      onToken: (token) => writeSseEvent(res, 'token', { content: token }),
    });

    // Only complete exchanges are saved, so a disconnect never leaves half a conversation.
    await sessionService.appendExchange(session.id, message, result.content);

    // 4. Completion event with the full text.
    writeSseEvent(res, 'done', {
      sessionId: session.id,
      reply: result.content,
      model: result.model,
      usage: result.usage,
    });
  } catch (err) {
    if (signal.aborted) {
      // 5. Client went away: nothing to send, generation has been cancelled.
      console.info(`[stream] client disconnected, generation cancelled (session ${session.id})`);
    } else {
      // 6. Error event (client-safe message only).
      logError(err, `${req.method} ${req.originalUrl}`);
      writeSseEvent(res, 'error', toClientError(err).body);
    }
  } finally {
    clearInterval(heartbeat);
    await sessionService.releaseSession(session.id);
    if (!res.writableEnded) res.end();
  }

  return undefined;
};

/** GET /api/chat/health */
export const healthCheck = async (req, res, next) => {
  try {
    const [ollama, activeSessions] = await Promise.all([
      checkOllamaHealth(),
      sessionService.getActiveSessionCount(),
    ]);
    const healthy = ollama.connected && ollama.modelAvailable;

    let status = 'ok';
    if (!ollama.connected) status = 'ollama_unreachable';
    else if (!ollama.modelAvailable) status = 'model_not_found';

    res.status(healthy ? 200 : 503).json({
      success: healthy,
      data: {
        status,
        server: { status: 'up', uptimeSeconds: Math.round(process.uptime()) },
        ollama: { status: ollama.connected ? 'connected' : 'unreachable' },
        model: { name: ollamaConfig.model, available: ollama.modelAvailable },
        activeSessions,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
};

/** GET /api/chat/session/:sessionId */
export const getSessionHistory = async (req, res, next) => {
  try {
    const history = await sessionService.getSessionHistory(req.params.sessionId);
    if (!history) throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found or expired.');

    res.status(200).json({ success: true, data: history });
  } catch (err) {
    next(err);
  }
};

/** DELETE /api/chat/session/:sessionId */
export const deleteSession = async (req, res, next) => {
  try {
    const deleted = await sessionService.deleteSession(req.params.sessionId);
    if (!deleted) throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found or expired.');

    res.status(200).json({ success: true, data: { sessionId: req.params.sessionId, deleted: true } });
  } catch (err) {
    next(err);
  }
};
