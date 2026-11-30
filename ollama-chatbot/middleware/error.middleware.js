// Centralized error handling.
// - AppError: errors that are safe to show to clients (status, code, message).
// - Anything else is logged and replaced with a generic 500 so internals never leak.

export class AppError extends Error {
  /**
   * @param {number} statusCode HTTP status code
   * @param {string} code Stable, machine-readable error code
   * @param {string} message Client-safe message
   * @param {{details?: unknown, cause?: unknown}} [extra]
   */
  constructor(statusCode, code, message, { details, cause } = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.cause = cause; // original error, for server logs only
  }
}

// Errors thrown by express.json() are identified by their `type`.
const BODY_PARSER_ERRORS = {
  'entity.parse.failed': [400, 'INVALID_JSON', 'Request body must be valid JSON.'],
  'entity.too.large': [413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'],
  'encoding.unsupported': [415, 'UNSUPPORTED_ENCODING', 'Unsupported request encoding.'],
  'charset.unsupported': [415, 'UNSUPPORTED_CHARSET', 'Unsupported request charset.'],
};

/**
 * Convert any error into a client-safe { statusCode, body } pair.
 * Shared by the HTTP error handler and the SSE `error` event.
 */
export const toClientError = (err) => {
  if (err instanceof AppError) {
    const body = { code: err.code, message: err.message };
    if (err.details !== undefined) body.details = err.details;
    return { statusCode: err.statusCode, body };
  }

  const parserError = err && BODY_PARSER_ERRORS[err.type];
  if (parserError) {
    const [statusCode, code, message] = parserError;
    return { statusCode, body: { code, message } };
  }

  return {
    statusCode: 500,
    body: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again later.' },
  };
};

/** Log server-side with full detail; clients only ever see toClientError() output. */
export const logError = (err, context = '') => {
  const { statusCode, body } = toClientError(err);
  const prefix = `[${new Date().toISOString()}] ${context}`.trim();

  if (statusCode >= 500) {
    console.error(`${prefix} ${statusCode} ${body.code}:`, err?.cause || err);
  } else {
    console.warn(`${prefix} ${statusCode} ${body.code}: ${body.message}`);
  }
};

export const notFoundHandler = (req, res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Route not found.'));
};

// Express recognises error middleware by its 4 arguments, so `next` must stay.
// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, next) => {
  logError(err, `${req.method} ${req.originalUrl}`);

  // If a response (e.g. an SSE stream) has already started, we can only close it.
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }

  const { statusCode, body } = toClientError(err);
  res.status(statusCode).json({ success: false, error: body });
};
