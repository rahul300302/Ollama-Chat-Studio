// All communication with the local Ollama HTTP API lives here.
// Docs: https://github.com/ollama/ollama/blob/main/docs/api.md
import axios from 'axios';
import { ollamaConfig } from '../config/ollama.js';
import { AppError } from '../middleware/error.middleware.js';

const ollamaClient = axios.create({
  baseURL: ollamaConfig.baseUrl,
  timeout: ollamaConfig.requestTimeoutMs,
  headers: { 'Content-Type': 'application/json' },
  // Ollama is local; never route it through a system HTTP proxy.
  proxy: false,
});

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'EAI_AGAIN',
]);
const TIMEOUT_ERROR_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT']);

const nsToMs = (ns) => (typeof ns === 'number' ? Math.round(ns / 1e6) : undefined);

const buildChatPayload = (messages, stream) => ({
  model: ollamaConfig.model,
  messages,
  stream,
  keep_alive: ollamaConfig.keepAlive,
  options: ollamaConfig.options,
});

// Ollama's final chunk contains token counts and timings (durations are in nanoseconds).
const mapUsage = (data = {}) => ({
  promptTokens: data.prompt_eval_count,
  completionTokens: data.eval_count,
  totalDurationMs: nsToMs(data.total_duration),
  loadDurationMs: nsToMs(data.load_duration),
});

/** Translate low-level axios/Ollama errors into client-safe AppErrors. */
const toOllamaError = (err) => {
  if (err instanceof AppError) return err;

  if (axios.isCancel(err) || err?.code === 'ERR_CANCELED' || err?.name === 'AbortError') {
    return new AppError(499, 'REQUEST_CANCELLED', 'The request was cancelled.', { cause: err });
  }

  if (TIMEOUT_ERROR_CODES.has(err?.code)) {
    return new AppError(504, 'OLLAMA_TIMEOUT', 'The AI model took too long to respond.', {
      cause: err,
    });
  }

  if (NETWORK_ERROR_CODES.has(err?.code)) {
    return new AppError(
      503,
      'OLLAMA_UNAVAILABLE',
      'The AI service is currently unavailable. Please try again later.',
      { cause: err }
    );
  }

  const status = err?.response?.status;
  if (status === 404) {
    return new AppError(503, 'MODEL_UNAVAILABLE', 'The configured AI model is not available.', {
      cause: err,
    });
  }

  return new AppError(502, 'OLLAMA_ERROR', 'The AI service returned an unexpected error.', {
    cause: err,
  });
};

/**
 * Generate a complete (non-streaming) chat response.
 * @param {Array<{role: string, content: string}>} messages
 * @param {{signal?: AbortSignal}} [opts]
 * @returns {Promise<{content: string, model: string, usage: object}>}
 */
export const generateChatResponse = async (messages, { signal } = {}) => {
  try {
    const { data } = await ollamaClient.post('/api/chat', buildChatPayload(messages, false), {
      signal,
    });

    if (data?.error) {
      throw new AppError(502, 'OLLAMA_ERROR', 'The AI service returned an unexpected error.', {
        cause: new Error(data.error),
      });
    }

    return {
      content: data?.message?.content ?? '',
      model: data?.model ?? ollamaConfig.model,
      usage: mapUsage(data),
    };
  } catch (err) {
    throw toOllamaError(err);
  }
};

/**
 * Stream a chat response chunk-by-chunk.
 * Ollama streams NDJSON: one JSON object per line, the last one has `done: true`.
 *
 * @param {Array<{role: string, content: string}>} messages
 * @param {{signal?: AbortSignal, onToken: (token: string) => void}} opts
 * @returns {Promise<{content: string, model: string, usage: object}>} the full response
 */
export const streamChatResponse = async (messages, { signal, onToken }) => {
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abortFromCaller, { once: true });
  }

  // Our own timer: a generous wait for the first chunk (model may need loading),
  // then a shorter idle limit between chunks. Axios' timeout is disabled for streams.
  let idleTimer;
  let timedOut = false;
  const armTimer = (ms) => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ms);
  };

  try {
    armTimer(ollamaConfig.requestTimeoutMs);

    const response = await ollamaClient.post('/api/chat', buildChatPayload(messages, true), {
      responseType: 'stream',
      signal: controller.signal,
      timeout: 0,
    });

    const stream = response.data;
    stream.setEncoding('utf8'); // decodes multi-byte characters split across chunks safely

    let buffer = '';
    let content = '';
    let finalChunk = null;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (parseErr) {
        throw new AppError(502, 'OLLAMA_ERROR', 'The AI service returned an invalid response.', {
          cause: parseErr,
        });
      }

      if (parsed.error) {
        throw new AppError(502, 'OLLAMA_ERROR', 'The AI service returned an unexpected error.', {
          cause: new Error(parsed.error),
        });
      }

      const token = parsed.message?.content;
      if (token) {
        content += token;
        onToken(token);
      }

      if (parsed.done) finalChunk = parsed;
    };

    for await (const chunk of stream) {
      armTimer(ollamaConfig.streamIdleTimeoutMs);
      buffer += chunk;

      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        handleLine(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf('\n');
      }
    }
    handleLine(buffer); // last line may not end with a newline

    if (!finalChunk) {
      throw new AppError(502, 'OLLAMA_ERROR', 'The AI response ended unexpectedly.');
    }

    return {
      content,
      model: finalChunk.model ?? ollamaConfig.model,
      usage: mapUsage(finalChunk),
    };
  } catch (err) {
    if (timedOut) {
      throw new AppError(504, 'OLLAMA_TIMEOUT', 'The AI model took too long to respond.', {
        cause: err,
      });
    }
    throw toOllamaError(err);
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener('abort', abortFromCaller);
    // Make sure the upstream connection is released if we exit early.
    if (!controller.signal.aborted) controller.abort();
  }
};

// "llama3.2" and "llama3.2:latest" refer to the same model.
const normalizeModelName = (name) => (name.includes(':') ? name : `${name}:latest`);

/**
 * Check whether Ollama is reachable and the configured model is installed.
 * Never throws; always resolves to a status object.
 */
export const checkOllamaHealth = async () => {
  try {
    const { data } = await ollamaClient.get('/api/tags', { timeout: ollamaConfig.healthTimeoutMs });
    const installed = (data?.models ?? []).map((m) => normalizeModelName(m.name || m.model || ''));

    return {
      connected: true,
      modelAvailable: installed.includes(normalizeModelName(ollamaConfig.model)),
    };
  } catch (err) {
    return { connected: false, modelAvailable: false, reason: err?.code || err?.message };
  }
};
