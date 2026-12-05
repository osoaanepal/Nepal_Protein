import express from 'express';
import {
  getSocketToken,
  getMyConversation,
  startNewConversation,
  reopenConversation,
  getCustomerMessages,
  sendCustomerMessage,
  markCustomerConversationRead,
} from '../controllers/message.controller.js';
import { protect, restrictTo } from '../middleware/auth.middleware.js';
import { messageRateLimiter } from '../middleware/rateLimiter.middleware.js';

const router = express.Router();

// All customer messaging routes require verified JWT authentication
router.use(protect);

// Socket token available to any authenticated user (customer or admin)
router.get('/socket-token', getSocketToken);

// Customer-scoped messaging routes
router.get('/my-conversation', restrictTo('customer'), getMyConversation);
router.post('/start-new', restrictTo('customer'), startNewConversation);
router.post('/:conversationId/reopen', restrictTo('customer'), reopenConversation);
router.get('/:conversationId', restrictTo('customer'), getCustomerMessages);
router.post('/', restrictTo('customer'), messageRateLimiter, sendCustomerMessage);
router.post('/:conversationId/read', restrictTo('customer'), markCustomerConversationRead);

export default router;
