import express from 'express';
import {
  getAdminUnreadCount,
  getOrCreateAdminConversationByCustomer,
  getAdminConversations,
  getAdminConversationDetail,
  sendAdminReply,
  markAdminConversationRead,
  updateAdminConversationStatus,
} from '../controllers/message.controller.js';
import { protect, adminOnly } from '../middleware/auth.middleware.js';
import { messageRateLimiter } from '../middleware/rateLimiter.middleware.js';

const router = express.Router();

router.use(protect, adminOnly);

// Place static and specific routes before parameterized :conversationId routes
router.get('/unread-count', getAdminUnreadCount);
router.post('/customer/:customerId', getOrCreateAdminConversationByCustomer);
router.get('/', getAdminConversations);
router.get('/:conversationId', getAdminConversationDetail);
router.post('/:conversationId', messageRateLimiter, sendAdminReply);
router.post('/:conversationId/read', markAdminConversationRead);
router.patch('/:conversationId/status', updateAdminConversationStatus);

export default router;
