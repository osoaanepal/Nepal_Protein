import mongoose from 'mongoose';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { User } from '../models/User.js';
import { escapeRegex } from '../utils/security.js';
import { getPaginationParams, buildPaginationMetadata } from '../utils/pagination.js';

export const MAX_MESSAGE_LENGTH = 2000;
export const DEFAULT_MESSAGE_PAGE_SIZE = 30;
export const MAX_MESSAGE_PAGE_SIZE = 50;

/**
 * Create an Error with an HTTP statusCode
 */
const createHttpError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/**
 * Validate MongoDB ObjectId string
 */
export const assertValidObjectId = (id, label = 'ID') => {
  if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
    throw createHttpError(`Invalid ${label} format.`, 400);
  }
  return String(id);
};

/**
 * Sanitize and validate support chat message content.
 * Preserves newlines while stripping unsafe ASCII control characters.
 */
export const sanitizeAndValidateMessage = (rawMessage) => {
  if (typeof rawMessage !== 'string') {
    throw createHttpError('Message must be a text string.', 400);
  }

  const normalized = rawMessage
    .replace(/\r\n?/g, '\n')
    // Strip control chars except newline (\n) and tab (\t)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();

  if (!normalized) {
    throw createHttpError('Message cannot be empty.', 400);
  }

  if (normalized.length > MAX_MESSAGE_LENGTH) {
    throw createHttpError(`Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`, 400);
  }

  return normalized;
};

/**
 * Normalize optional clientMessageId for idempotency
 */
const sanitizeClientMessageId = (rawId) => {
  if (!rawId || typeof rawId !== 'string') return null;
  const clean = rawId.trim().slice(0, 100);
  return clean || null;
};

/**
 * Fetch paginated messages for a conversation in chronological order (oldest -> newest)
 */
const fetchPaginatedMessages = async (conversationId, query = {}) => {
  const rawLimit = parseInt(query.limit, 10);
  const limit =
    !isNaN(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_MESSAGE_PAGE_SIZE)
      : DEFAULT_MESSAGE_PAGE_SIZE;

  const filter = { conversation: conversationId };

  // Support cursor-based pagination via `before` (ISO date or message ObjectId) for smooth scroll-up loading
  if (query.before) {
    if (mongoose.Types.ObjectId.isValid(String(query.before))) {
      const anchor = await Message.findOne({
        _id: query.before,
        conversation: conversationId,
      })
        .select('createdAt _id')
        .lean();

      if (anchor) {
        filter.$or = [
          { createdAt: { $lt: anchor.createdAt } },
          { createdAt: anchor.createdAt, _id: { $lt: anchor._id } },
        ];
      }
    } else {
      const beforeDate = new Date(query.before);
      if (!isNaN(beforeDate.getTime())) {
        filter.createdAt = { $lt: beforeDate };
      }
    }

    const docs = await Message.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate('sender', 'name role')
      .lean();

    const hasMore = docs.length > limit;
    const sliced = hasMore ? docs.slice(0, limit) : docs;
    const messages = sliced.reverse();
    const totalItems = await Message.countDocuments({ conversation: conversationId });

    return {
      messages,
      pagination: {
        limit,
        hasMore,
        hasPreviousPage: hasMore,
        totalItems,
        oldestMessageId: messages[0]?._id || null,
        oldestMessageAt: messages[0]?.createdAt || null,
      },
    };
  }

  // Standard page-based pagination (page 1 = newest N messages)
  const { page, skip } = getPaginationParams(query, {
    defaultLimit: limit,
    maxLimit: MAX_MESSAGE_PAGE_SIZE,
  });

  const [totalItems, docs] = await Promise.all([
    Message.countDocuments({ conversation: conversationId }),
    Message.find({ conversation: conversationId })
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate('sender', 'name role')
      .lean(),
  ]);

  const messages = docs.reverse();
  const hasMore = skip + docs.length < totalItems;

  return {
    messages,
    pagination: {
      ...buildPaginationMetadata(totalItems, page, limit),
      hasMore,
      oldestMessageId: messages[0]?._id || null,
      oldestMessageAt: messages[0]?.createdAt || null,
    },
  };
};

/**
 * Find the customer's active conversation (open or pending), or fallback to latest resolved conversation
 */
const findCustomerLatestConversation = async (customerId) => {
  const active = await Conversation.findOne({
    customer: customerId,
    status: { $in: ['open', 'pending'] },
  }).lean();

  if (active) return active;

  return await Conversation.findOne({ customer: customerId })
    .sort({ updatedAt: -1, _id: -1 })
    .lean();
};

/**
 * Atomically retrieve or create an active (open/pending) conversation for a customer
 */
const getOrCreateActiveConversation = async (customerId) => {
  let active = await Conversation.findOne({
    customer: customerId,
    status: { $in: ['open', 'pending'] },
  });

  if (active) return active;

  try {
    active = await Conversation.create({
      customer: customerId,
      status: 'open',
      lastMessage: '',
      lastMessageAt: new Date(),
      unreadByAdmin: 0,
      unreadByCustomer: 0,
    });
    return active;
  } catch (err) {
    // Handle concurrent creation race safely using the partial unique index
    if (err.code === 11000) {
      const existing = await Conversation.findOne({
        customer: customerId,
        status: { $in: ['open', 'pending'] },
      });
      if (existing) return existing;
    }
    throw err;
  }
};

export const messagingService = {
  /**
   * Get the authenticated customer's conversation and initial messages
   */
  getMyConversation: async (customerId, query = {}) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const conversation = await findCustomerLatestConversation(validCustomerId);

    if (!conversation) {
      return {
        conversation: null,
        messages: [],
        pagination: {
          limit: DEFAULT_MESSAGE_PAGE_SIZE,
          hasMore: false,
          totalItems: 0,
        },
      };
    }

    const { messages, pagination } = await fetchPaginatedMessages(conversation._id, query);
    return { conversation, messages, pagination };
  },

  /**
   * Start a new conversation for a customer (only if no active open/pending conversation exists)
   */
  startNewConversation: async (customerId) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const existingActive = await Conversation.findOne({
      customer: validCustomerId,
      status: { $in: ['open', 'pending'] },
    }).lean();

    if (existingActive) {
      const { messages, pagination } = await fetchPaginatedMessages(existingActive._id, {});
      return { conversation: existingActive, messages, pagination, created: false };
    }

    const created = await getOrCreateActiveConversation(validCustomerId);
    const conversation = await Conversation.findById(created._id)
      .populate('customer', 'name email phone avatar')
      .lean();

    return {
      conversation,
      messages: [],
      pagination: {
        limit: DEFAULT_MESSAGE_PAGE_SIZE,
        hasMore: false,
        totalItems: 0,
      },
      created: true,
    };
  },

  /**
   * Reopen a resolved conversation owned by the customer
   */
  reopenCustomerConversation: async (customerId, conversationId) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    const conversation = await Conversation.findById(validConvId);
    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    if (conversation.customer.toString() !== validCustomerId) {
      throw createHttpError('Access denied: You do not own this conversation.', 403);
    }

    if (conversation.status === 'resolved') {
      // Ensure no other active conversation exists before reopening
      const otherActive = await Conversation.findOne({
        customer: validCustomerId,
        _id: { $ne: conversation._id },
        status: { $in: ['open', 'pending'] },
      });

      if (otherActive) {
        return otherActive.toObject();
      }

      conversation.status = 'open';
      conversation.resolvedAt = null;
      conversation.resolvedBy = null;
      await conversation.save();
    }

    return await Conversation.findById(conversation._id)
      .populate('customer', 'name email phone avatar')
      .lean();
  },

  /**
   * Retrieve paginated messages for a customer's own conversation
   */
  getCustomerConversationMessages: async (customerId, conversationId, query = {}) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    const conversation = await Conversation.findById(validConvId).lean();
    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    if (conversation.customer.toString() !== validCustomerId) {
      throw createHttpError('Access denied: You cannot access another customer\'s conversation.', 403);
    }

    const { messages, pagination } = await fetchPaginatedMessages(validConvId, query);
    return { conversation, messages, pagination };
  },

  /**
   * Send a message as the authenticated customer (senderRole strictly enforced server-side)
   */
  sendCustomerMessage: async ({ customerId, conversationId, message, clientMessageId }) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const cleanText = sanitizeAndValidateMessage(message);
    const cleanClientMsgId = sanitizeClientMessageId(clientMessageId);

    let conversation = null;

    if (conversationId) {
      const validConvId = assertValidObjectId(conversationId, 'conversation ID');
      conversation = await Conversation.findById(validConvId);
      if (!conversation) {
        throw createHttpError('Conversation not found.', 404);
      }
      if (conversation.customer.toString() !== validCustomerId) {
        throw createHttpError('Access denied: You cannot send messages to another customer\'s conversation.', 403);
      }
      if (conversation.status === 'resolved') {
        const otherActive = await Conversation.findOne({
          customer: validCustomerId,
          _id: { $ne: conversation._id },
          status: { $in: ['open', 'pending'] },
        });
        if (otherActive) {
          conversation = otherActive;
        }
      }
    } else {
      conversation = await getOrCreateActiveConversation(validCustomerId);
    }

    // Check idempotency key before insert
    if (cleanClientMsgId) {
      const existingMsg = await Message.findOne({
        conversation: conversation._id,
        clientMessageId: cleanClientMsgId,
      })
        .populate('sender', 'name role')
        .lean();

      if (existingMsg) {
        const populatedConv = await Conversation.findById(conversation._id)
          .populate('customer', 'name email phone avatar')
          .lean();
        return {
          message: existingMsg,
          conversation: populatedConv,
          duplicate: true,
        };
      }
    }

    let createdMessage;
    try {
      createdMessage = await Message.create({
        conversation: conversation._id,
        sender: validCustomerId,
        senderRole: 'customer', // Strictly derived from authenticated customer session
        message: cleanText,
        clientMessageId: cleanClientMsgId,
        isRead: false,
      });
    } catch (err) {
      if (err.code === 11000 && cleanClientMsgId) {
        const existingMsg = await Message.findOne({
          conversation: conversation._id,
          clientMessageId: cleanClientMsgId,
        })
          .populate('sender', 'name role')
          .lean();
        if (existingMsg) {
          const populatedConv = await Conversation.findById(conversation._id)
            .populate('customer', 'name email phone avatar')
            .lean();
          return {
            message: existingMsg,
            conversation: populatedConv,
            duplicate: true,
          };
        }
      }
      throw err;
    }

    // Update conversation summary & unread counter atomically
    const updatePayload = {
      $set: {
        lastMessage: cleanText,
        lastMessageAt: createdMessage.createdAt,
        lastMessageSenderRole: 'customer',
        status: 'open',
        resolvedAt: null,
        resolvedBy: null,
      },
      $inc: {
        unreadByAdmin: 1,
      },
    };

    const updatedConversation = await Conversation.findByIdAndUpdate(
      conversation._id,
      updatePayload,
      { new: true }
    )
      .populate('customer', 'name email phone avatar')
      .lean();

    const populatedMessage = await Message.findById(createdMessage._id)
      .populate('sender', 'name role')
      .lean();

    return {
      message: populatedMessage,
      conversation: updatedConversation,
      duplicate: false,
    };
  },

  /**
   * Mark admin messages in a customer's conversation as read
   */
  markReadByCustomer: async (customerId, conversationId) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    const conversation = await Conversation.findById(validConvId);
    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    if (conversation.customer.toString() !== validCustomerId) {
      throw createHttpError('Access denied: You do not own this conversation.', 403);
    }

    const now = new Date();
    const updateResult = await Message.updateMany(
      {
        conversation: validConvId,
        senderRole: 'admin',
        isRead: false,
      },
      {
        $set: { isRead: true, readAt: now },
      }
    );

    const updatedConversation = await Conversation.findByIdAndUpdate(
      validConvId,
      { $set: { unreadByCustomer: 0 } },
      { new: true }
    )
      .populate('customer', 'name email phone avatar')
      .lean();

    return {
      conversation: updatedConversation,
      markedCount: updateResult.modifiedCount || 0,
      readAt: now,
    };
  },

  /**
   * Verify a customer owns a conversation (used by Socket.IO room authorization)
   */
  verifyCustomerOwnsConversation: async (customerId, conversationId) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    const conversation = await Conversation.findById(validConvId).select('customer status').lean();
    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    if (conversation.customer.toString() !== validCustomerId) {
      throw createHttpError('Access denied: Unauthorized conversation access.', 403);
    }

    return conversation;
  },

  // =========================================================================
  // ADMIN OPERATIONS
  // =========================================================================

  /**
   * Find an existing conversation for a customer or create a new open conversation (Admin only)
   */
  findOrCreateAdminConversationForCustomer: async (customerId) => {
    const validCustomerId = assertValidObjectId(customerId, 'customer ID');

    const customer = await User.findById(validCustomerId)
      .select('_id name email phone role isActive')
      .lean();

    if (!customer) {
      throw createHttpError('Customer account not found or no longer exists.', 404);
    }

    if (customer.role !== 'customer') {
      throw createHttpError(
        'Conversations can only be initiated with customer accounts.',
        400
      );
    }

    // 1. Reuse active (open or pending) conversation if one exists
    let conversation = await Conversation.findOne({
      customer: validCustomerId,
      status: { $in: ['open', 'pending'] },
    })
      .populate('customer', 'name email phone avatar')
      .lean();

    if (conversation) {
      return { conversation, created: false };
    }

    // 2. Reuse most recent resolved conversation to preserve existing history
    const latestResolved = await Conversation.findOne({
      customer: validCustomerId,
    })
      .sort({ updatedAt: -1, _id: -1 })
      .populate('customer', 'name email phone avatar')
      .lean();

    if (latestResolved) {
      return { conversation: latestResolved, created: false };
    }

    // 3. Create a fresh open conversation atomically (race-safe via partial unique index)
    const createdDoc = await getOrCreateActiveConversation(validCustomerId);
    conversation = await Conversation.findById(createdDoc._id)
      .populate('customer', 'name email phone avatar')
      .lean();

    return { conversation, created: true };
  },

  /**
   * Retrieve paginated conversations for the admin inbox with search & status filters
   */
  getAdminConversations: async (query = {}) => {
    const { page, limit, skip } = getPaginationParams(query, {
      defaultLimit: 20,
      maxLimit: 50,
    });

    const filter = {};
    const status = typeof query.status === 'string' ? query.status.trim().toLowerCase() : '';
    if (status && ['open', 'pending', 'resolved'].includes(status)) {
      filter.status = status;
    }

    const search = typeof query.search === 'string' ? query.search.trim() : '';
    if (search) {
      const safeRegex = new RegExp(escapeRegex(search), 'i');
      const matchingUsers = await User.find({
        $or: [{ name: safeRegex }, { email: safeRegex }],
      })
        .select('_id')
        .lean();

      const customerIds = matchingUsers.map((u) => u._id);
      if (customerIds.length === 0) {
        const unreadSummary = await messagingService.getAdminUnreadCount();
        return {
          conversations: [],
          pagination: buildPaginationMetadata(0, page, limit),
          unreadSummary,
        };
      }
      filter.customer = { $in: customerIds };
    }

    const [total, conversations, unreadSummary] = await Promise.all([
      Conversation.countDocuments(filter),
      Conversation.find(filter)
        .populate('customer', 'name email phone avatar')
        .sort({ lastMessageAt: -1, updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      messagingService.getAdminUnreadCount(),
    ]);

    return {
      conversations,
      pagination: buildPaginationMetadata(total, page, limit),
      unreadSummary,
    };
  },

  /**
   * Retrieve total unread conversation count and total unread messages for admin badges
   */
  getAdminUnreadCount: async () => {
    const [unreadConversations, aggResult] = await Promise.all([
      Conversation.countDocuments({ unreadByAdmin: { $gt: 0 } }),
      Conversation.aggregate([
        { $match: { unreadByAdmin: { $gt: 0 } } },
        { $group: { _id: null, totalUnreadMessages: { $sum: '$unreadByAdmin' } } },
      ]),
    ]);

    return {
      unreadConversations,
      unreadMessages: aggResult[0]?.totalUnreadMessages || 0,
    };
  },

  /**
   * Retrieve a single conversation and its paginated messages for admin
   */
  getAdminConversationDetail: async (conversationId, query = {}) => {
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    const conversation = await Conversation.findById(validConvId)
      .populate('customer', 'name email phone avatar createdAt')
      .lean();

    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    const { messages, pagination } = await fetchPaginatedMessages(validConvId, query);
    return { conversation, messages, pagination };
  },

  /**
   * Send a reply as an authenticated admin to a specific customer conversation
   */
  sendAdminReply: async ({ adminId, conversationId, message, clientMessageId }) => {
    const validAdminId = assertValidObjectId(adminId, 'admin ID');
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');
    const cleanText = sanitizeAndValidateMessage(message);
    const cleanClientMsgId = sanitizeClientMessageId(clientMessageId);

    const conversation = await Conversation.findById(validConvId);
    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    if (cleanClientMsgId) {
      const existingMsg = await Message.findOne({
        conversation: validConvId,
        clientMessageId: cleanClientMsgId,
      })
        .populate('sender', 'name role')
        .lean();

      if (existingMsg) {
        const populatedConv = await Conversation.findById(validConvId)
          .populate('customer', 'name email phone avatar')
          .lean();
        return {
          message: existingMsg,
          conversation: populatedConv,
          duplicate: true,
        };
      }
    }

    let createdMessage;
    try {
      createdMessage = await Message.create({
        conversation: validConvId,
        sender: validAdminId,
        senderRole: 'admin', // Strictly derived from verified admin user
        message: cleanText,
        clientMessageId: cleanClientMsgId,
        isRead: false,
      });
    } catch (err) {
      if (err.code === 11000 && cleanClientMsgId) {
        const existingMsg = await Message.findOne({
          conversation: validConvId,
          clientMessageId: cleanClientMsgId,
        })
          .populate('sender', 'name role')
          .lean();
        if (existingMsg) {
          const populatedConv = await Conversation.findById(validConvId)
            .populate('customer', 'name email phone avatar')
            .lean();
          return {
            message: existingMsg,
            conversation: populatedConv,
            duplicate: true,
          };
        }
      }
      throw err;
    }

    // Reopen if previously resolved/pending when admin replies, and increment customer unread count
    const updatedConversation = await Conversation.findByIdAndUpdate(
      validConvId,
      {
        $set: {
          lastMessage: cleanText,
          lastMessageAt: createdMessage.createdAt,
          lastMessageSenderRole: 'admin',
          status: 'open',
          resolvedAt: null,
          resolvedBy: null,
        },
        $inc: {
          unreadByCustomer: 1,
        },
      },
      { new: true }
    )
      .populate('customer', 'name email phone avatar')
      .lean();

    const populatedMessage = await Message.findById(createdMessage._id)
      .populate('sender', 'name role')
      .lean();

    return {
      message: populatedMessage,
      conversation: updatedConversation,
      duplicate: false,
    };
  },

  /**
   * Mark customer messages in a conversation as read by admin
   */
  markReadByAdmin: async (conversationId) => {
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    const conversation = await Conversation.findById(validConvId);
    if (!conversation) {
      throw createHttpError('Conversation not found.', 404);
    }

    const now = new Date();
    const updateResult = await Message.updateMany(
      {
        conversation: validConvId,
        senderRole: 'customer',
        isRead: false,
      },
      {
        $set: { isRead: true, readAt: now },
      }
    );

    const updatedConversation = await Conversation.findByIdAndUpdate(
      validConvId,
      { $set: { unreadByAdmin: 0 } },
      { new: true }
    )
      .populate('customer', 'name email phone avatar')
      .lean();

    const unreadSummary = await messagingService.getAdminUnreadCount();

    return {
      conversation: updatedConversation,
      markedCount: updateResult.modifiedCount || 0,
      readAt: now,
      unreadSummary,
    };
  },

  /**
   * Update conversation status (open, pending, resolved)
   */
  updateConversationStatus: async ({ adminId, conversationId, status }) => {
    const validAdminId = assertValidObjectId(adminId, 'admin ID');
    const validConvId = assertValidObjectId(conversationId, 'conversation ID');

    if (!['open', 'pending', 'resolved'].includes(status)) {
      throw createHttpError('Invalid status. Must be open, pending, or resolved.', 400);
    }

    const existing = await Conversation.findById(validConvId);
    if (!existing) {
      throw createHttpError('Conversation not found.', 404);
    }

    // If reopening a resolved conversation, ensure the customer does not already have another active conversation
    if (existing.status === 'resolved' && status !== 'resolved') {
      const otherActive = await Conversation.findOne({
        customer: existing.customer,
        _id: { $ne: existing._id },
        status: { $in: ['open', 'pending'] },
      });
      if (otherActive) {
        throw createHttpError(
          'This customer already has a newer active conversation open.',
          409
        );
      }
    }

    const updateFields = {
      status,
      resolvedAt: status === 'resolved' ? new Date() : null,
      resolvedBy: status === 'resolved' ? validAdminId : null,
    };

    const updatedConversation = await Conversation.findByIdAndUpdate(
      validConvId,
      { $set: updateFields },
      { new: true }
    )
      .populate('customer', 'name email phone avatar')
      .lean();

    return updatedConversation;
  },
};
