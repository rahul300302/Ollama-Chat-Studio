// Request validation (dependency-free).
// Valid data is normalized onto req.chat so controllers never read raw req.body.
import { chatConfig } from '../config/ollama.js';
import { AppError } from './error.middleware.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_BODY_FIELDS = ['message', 'sessionId', 'history'];
const MAX_REPORTED_ERRORS = 10;

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const validateText = (value, field, maxLength, errors) => {
  if (typeof value !== 'string') {
    errors.push({ field, message: `${field} must be a string.` });
  } else if (value.trim().length === 0) {
    errors.push({ field, message: `${field} must not be empty.` });
  } else if (value.length > maxLength) {
    errors.push({ field, message: `${field} must be at most ${maxLength} characters.` });
  }
};

const validateSessionId = (value, field, errors) => {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    errors.push({ field, message: `${field} must be a valid UUID.` });
  }
};

// History must be complete user/assistant pairs: user, assistant, user, assistant, ...
// This blocks injected "system" messages and malformed or truncated conversations.
const validateHistory = (history, errors) => {
  if (!Array.isArray(history)) {
    errors.push({ field: 'history', message: 'history must be an array.' });
    return;
  }

  if (history.length > chatConfig.maxHistoryMessages) {
    errors.push({
      field: 'history',
      message: `history must contain at most ${chatConfig.maxHistoryMessages} messages.`,
    });
    return;
  }

  if (history.length % 2 !== 0) {
    errors.push({
      field: 'history',
      message: 'history must contain complete user/assistant pairs and end with an assistant message.',
    });
  }

  history.forEach((item, index) => {
    const field = `history[${index}]`;

    if (!isPlainObject(item)) {
      errors.push({ field, message: `${field} must be an object with role and content.` });
      return;
    }

    const expectedRole = index % 2 === 0 ? 'user' : 'assistant';
    if (item.role !== expectedRole) {
      errors.push({
        field: `${field}.role`,
        message: `${field}.role must be "${expectedRole}" (roles alternate user/assistant, starting with user).`,
      });
    }

    validateText(item.content, `${field}.content`, chatConfig.maxHistoryContentLength, errors);
  });
};

const rejectIfErrors = (errors, next) => {
  if (errors.length === 0) return false;
  next(
    new AppError(400, 'VALIDATION_ERROR', 'Invalid request.', {
      details: errors.slice(0, MAX_REPORTED_ERRORS),
    })
  );
  return true;
};

/** Validates POST /message and POST /stream bodies: { message, sessionId?, history? } */
export const validateChatRequest = (req, res, next) => {
  const body = req.body;

  if (!isPlainObject(body)) {
    return next(new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.'));
  }

  const errors = [];

  const unknownFields = Object.keys(body).filter((key) => !ALLOWED_BODY_FIELDS.includes(key));
  if (unknownFields.length > 0) {
    errors.push({ field: unknownFields.join(', '), message: 'Unknown field(s) are not allowed.' });
  }

  if (body.message === undefined) {
    errors.push({
      field: 'message',
      message: 'message is required (send JSON with header Content-Type: application/json).',
    });
  } else {
    validateText(body.message, 'message', chatConfig.maxMessageLength, errors);
  }

  if (body.sessionId !== undefined) validateSessionId(body.sessionId, 'sessionId', errors);
  if (body.history !== undefined) validateHistory(body.history, errors);

  if (rejectIfErrors(errors, next)) return undefined;

  req.chat = {
    message: body.message.trim(),
    sessionId: body.sessionId ? body.sessionId.toLowerCase() : undefined,
    history: body.history?.map(({ role, content }) => ({ role, content })),
  };
  return next();
};

/** Validates the :sessionId route parameter. */
export const validateSessionParam = (req, res, next) => {
  const errors = [];
  validateSessionId(req.params.sessionId, 'sessionId', errors);
  if (rejectIfErrors(errors, next)) return undefined;

  req.params.sessionId = req.params.sessionId.toLowerCase();
  return next();
};
