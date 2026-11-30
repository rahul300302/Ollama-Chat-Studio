import { Router } from 'express';
import {
  sendMessage,
  streamMessage,
  healthCheck,
  getSessionHistory,
  deleteSession,
} from '../controllers/chat.controller.js';
import { validateChatRequest, validateSessionParam } from '../middleware/validate.middleware.js';

const router = Router();

router.get('/health', healthCheck);
router.post('/message', validateChatRequest, sendMessage);
router.post('/stream', validateChatRequest, streamMessage);

// Session management helpers.
router.get('/session/:sessionId', validateSessionParam, getSessionHistory);
router.delete('/session/:sessionId', validateSessionParam, deleteSession);

export default router;
