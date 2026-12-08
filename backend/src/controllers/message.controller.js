import jwt from 'jsonwebtoken';
import { ENV } from '../config/env.js';
import { messagingService } from '../services/messaging.service.js';
import {
  emitCustomerMessageEvents,
  emitAdminReplyEvents,
  emitConversationReadEvents,
  emitConversationStatusEvents,
  isSupportOnline,
} from '../socket/index.js';

/**
 * Issue a short-lived in-memory Socket.IO handshake token for authenticated cookie sessions
 * GET /api/messages/socket-token
 */
export const getSocketToken = async (req, res, next) => {
  try {
    const socketToken = jwt.sign(
      { id: req.user._id, role: req.user.role, purpose: 'socket' },
      ENV.JWT_SECRET,
      { expiresIn: '1h' }
    );

    res.status(200).json({
      success: true,
      token: socketToken,
      supportOnline: isSupportOnline(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Retrieve the authenticated customer's conversation and initial messages
 * GET /api/messages/my-conversation
 */
export const getMyConversation = async (req, res, next) => {
  try {
    const data = await messagingService.getMyConversation(req.user._id, req.query);
    res.status(200).json({
      success: true,
      data: {
        ...data,
        supportOnline: isSupportOnline(),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Start a new support conversation (when no active conversation exists)
 * POST /api/messages/start-new
 */
export const startNewConversation = async (req, res, next) => {
  try {
    const data = await messagingService.startNewConversation(req.user._id);
    res.status(data.created ? 201 : 200).json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Reopen a resolved conversation owned by the customer
 * POST /api/messages/:conversationId/reopen
 */
export const reopenConversation = async (req, res, next) => {
  try {
    const conversation = await messagingService.reopenCustomerConversation(
      req.user._id,
      req.params.conversationId
    );
    emitConversationStatusEvents({ conversation });
    res.status(200).json({
      success: true,
      data: { conversation },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Retrieve paginated messages for the authenticated customer's own conversation
 * GET /api/messages/:conversationId
 */
export const getCustomerMessages = async (req, res, next) => {
  try {
    const data = await messagingService.getCustomerConversationMessages(
      req.user._id,
      req.params.conversationId,
      req.query
    );
    res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Send a new message as the authenticated customer
 * POST /api/messages
 */
export const sendCustomerMessage = async (req, res, next) => {
  try {
    const { conversationId, message, clientMessageId } = req.body;
    const result = await messagingService.sendCustomerMessage({
      customerId: req.user._id,
      conversationId,
      message,
      clientMessageId,
    });

    await emitCustomerMessageEvents(result);

    res.status(result.duplicate ? 200 : 201).json({
      success: true,
      data: {
        message: result.message,
        conversation: result.conversation,
        duplicate: result.duplicate,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Mark admin replies in a customer's conversation as read
 * POST /api/messages/:conversationId/read
 */
export const markCustomerConversationRead = async (req, res, next) => {
  try {
    const result = await messagingService.markReadByCustomer(
      req.user._id,
      req.params.conversationId
    );

    emitConversationReadEvents({
      conversation: result.conversation,
      readerRole: 'customer',
      readAt: result.readAt,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

// ============================================================================
// ADMIN CONTROLLERS
// ============================================================================

/**
 * Retrieve total unread conversation count for admin sidebar badge
 * GET /api/admin/messages/unread-count
 */
export const getAdminUnreadCount = async (req, res, next) => {
  try {
    const data = await messagingService.getAdminUnreadCount();
    res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Find or create a support conversation for a specific customer (Admin initiated)
 * POST /api/admin/messages/customer/:customerId
 */
export const getOrCreateAdminConversationByCustomer = async (req, res, next) => {
  try {
    const result = await messagingService.findOrCreateAdminConversationForCustomer(
      req.params.customerId
    );

    if (result.created) {
      emitConversationStatusEvents({ conversation: result.conversation });
    }

    res.status(result.created ? 201 : 200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Retrieve all customer conversations with pagination, search, and unread counts
 * GET /api/admin/messages
 */
export const getAdminConversations = async (req, res, next) => {
  try {
    const data = await messagingService.getAdminConversations(req.query);
    res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Retrieve a specific conversation and its paginated messages for admin
 * GET /api/admin/messages/:conversationId
 */
export const getAdminConversationDetail = async (req, res, next) => {
  try {
    const data = await messagingService.getAdminConversationDetail(
      req.params.conversationId,
      req.query
    );
    res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Send an admin reply to the selected customer conversation
 * POST /api/admin/messages/:conversationId
 */
export const sendAdminReply = async (req, res, next) => {
  try {
    const { message, clientMessageId } = req.body;
    const result = await messagingService.sendAdminReply({
      adminId: req.user._id,
      conversationId: req.params.conversationId,
      message,
      clientMessageId,
    });

    emitAdminReplyEvents(result);

    res.status(result.duplicate ? 200 : 201).json({
      success: true,
      data: {
        message: result.message,
        conversation: result.conversation,
        duplicate: result.duplicate,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Mark customer messages in a conversation as read by admin
 * POST /api/admin/messages/:conversationId/read
 */
export const markAdminConversationRead = async (req, res, next) => {
  try {
    const result = await messagingService.markReadByAdmin(req.params.conversationId);

    emitConversationReadEvents({
      conversation: result.conversation,
      readerRole: 'admin',
      readAt: result.readAt,
      unreadSummary: result.unreadSummary,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update conversation status (open, pending, resolved)
 * PATCH /api/admin/messages/:conversationId/status
 */
export const updateAdminConversationStatus = async (req, res, next) => {
  try {
    const { status } = req.body;
    const conversation = await messagingService.updateConversationStatus({
      adminId: req.user._id,
      conversationId: req.params.conversationId,
      status,
    });

    emitConversationStatusEvents({ conversation });

    res.status(200).json({
      success: true,
      data: { conversation },
    });
  } catch (error) {
    next(error);
  }
};
