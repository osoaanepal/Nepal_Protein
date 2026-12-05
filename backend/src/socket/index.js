import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { ENV } from '../config/env.js';
import { User } from '../models/User.js';
import { Conversation } from '../models/Conversation.js';
import { messagingService, assertValidObjectId } from '../services/messaging.service.js';

let ioInstance = null;
const onlineAdminSockets = new Set();

// In-memory per-user socket message rate limiter (sliding 60s window)
const socketMessageTimestamps = new Map();
const SOCKET_RATE_LIMIT_MAX = 25;
const SOCKET_RATE_LIMIT_WINDOW_MS = 60 * 1000;

const checkSocketRateLimit = (userId) => {
  const now = Date.now();
  const key = String(userId);
  const timestamps = (socketMessageTimestamps.get(key) || []).filter(
    (ts) => now - ts < SOCKET_RATE_LIMIT_WINDOW_MS
  );
  if (timestamps.length >= SOCKET_RATE_LIMIT_MAX) {
    socketMessageTimestamps.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  socketMessageTimestamps.set(key, timestamps);
  return true;
};

/**
 * Parse Cookie header into key-value object without external dependencies
 */
const parseCookieHeader = (cookieHeader = '') => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
};

export const getIO = () => ioInstance;

export const isSupportOnline = () => onlineAdminSockets.size > 0;

/**
 * Broadcast real-time events after a customer message is persisted
 */
export const emitCustomerMessageEvents = async ({ message, conversation, duplicate }) => {
  if (!ioInstance || duplicate || !conversation || !message) return;

  const convId = String(conversation._id);
  const customerId = String(conversation.customer?._id || conversation.customer);

  ioInstance
    .to(`conversation:${convId}`)
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('message:new', { message, conversation });

  ioInstance
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('conversation:updated', { conversation });

  try {
    const unreadSummary = await messagingService.getAdminUnreadCount();
    ioInstance.to('admin:support').emit('conversation:unread', unreadSummary);
  } catch (err) {
    console.error('[Socket.IO] Failed to emit admin unread summary:', err.message);
  }
};

/**
 * Broadcast real-time events after an admin reply is persisted
 */
export const emitAdminReplyEvents = ({ message, conversation, duplicate }) => {
  if (!ioInstance || duplicate || !conversation || !message) return;

  const convId = String(conversation._id);
  const customerId = String(conversation.customer?._id || conversation.customer);

  ioInstance
    .to(`conversation:${convId}`)
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('message:new', { message, conversation });

  ioInstance
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('conversation:updated', { conversation });
};

/**
 * Broadcast read receipt & unread updates
 */
export const emitConversationReadEvents = ({ conversation, readerRole, readAt, unreadSummary }) => {
  if (!ioInstance || !conversation) return;

  const convId = String(conversation._id);
  const customerId = String(conversation.customer?._id || conversation.customer);

  ioInstance
    .to(`conversation:${convId}`)
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('message:read', {
      conversationId: convId,
      readerRole,
      readAt,
      conversation,
    });

  ioInstance
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('conversation:updated', { conversation });

  if (unreadSummary) {
    ioInstance.to('admin:support').emit('conversation:unread', unreadSummary);
  }
};

/**
 * Broadcast conversation status changes (open / pending / resolved)
 */
export const emitConversationStatusEvents = ({ conversation }) => {
  if (!ioInstance || !conversation) return;

  const customerId = String(conversation.customer?._id || conversation.customer);
  ioInstance
    .to(`conversation:${String(conversation._id)}`)
    .to(`customer:${customerId}`)
    .to('admin:support')
    .emit('conversation:updated', { conversation });
};

/**
 * Initialize Socket.IO on the existing Express HTTP server
 */
export const initSocketIO = (httpServer, corsOptions) => {
  ioInstance = new Server(httpServer, {
    cors: corsOptions,
    pingTimeout: 20000,
    pingInterval: 25000,
  });

  // Strict JWT Authentication Middleware for Socket.IO connections
  ioInstance.use(async (socket, next) => {
    try {
      // Never allow JWT tokens in query strings or URLs
      if (socket.handshake.query?.token || socket.handshake.query?.jwt) {
        return next(new Error('Authentication error: Tokens must not be passed in URL query strings.'));
      }

      let token = null;
      if (socket.handshake.auth && typeof socket.handshake.auth.token === 'string') {
        token = socket.handshake.auth.token.trim();
      }

      if (!token && socket.handshake.headers?.authorization?.startsWith('Bearer ')) {
        token = socket.handshake.headers.authorization.split(' ')[1]?.trim();
      }

      if (!token && socket.handshake.headers?.cookie) {
        const cookies = parseCookieHeader(socket.handshake.headers.cookie);
        if (cookies.token) {
          token = cookies.token;
        }
      }

      if (!token) {
        return next(new Error('Authentication required. Please log in to connect.'));
      }

      const decoded = jwt.verify(token, ENV.JWT_SECRET);
      const user = await User.findById(decoded.id).select('_id name email role isActive passwordChangedAt');

      if (!user) {
        return next(new Error('Authentication failed: User no longer exists.'));
      }

      if (!user.isActive) {
        return next(new Error('Authentication failed: Account has been deactivated.'));
      }

      if (user.changedPasswordAfter(decoded.iat)) {
        return next(new Error('Session expired due to password change. Please log in again.'));
      }

      socket.user = {
        _id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
      };

      return next();
    } catch (err) {
      return next(new Error('Invalid or expired authentication session.'));
    }
  });

  ioInstance.on('connection', async (socket) => {
    const user = socket.user;

    if (user.role === 'admin') {
      socket.join('admin:support');
      onlineAdminSockets.add(socket.id);
      ioInstance.emit('support:status', { online: true });
    } else {
      socket.join(`customer:${user._id}`);
      socket.emit('support:status', { online: isSupportOnline() });

      // Automatically join the customer's active/latest conversation room if one exists
      try {
        const activeConv = await Conversation.findOne({
          customer: user._id,
          status: { $in: ['open', 'pending'] },
        })
          .select('_id')
          .lean();

        if (activeConv) {
          socket.join(`conversation:${activeConv._id}`);
        }
      } catch (err) {
        // Non-fatal
      }
    }

    // Join a specific conversation room after strict ownership / admin verification
    socket.on('conversation:join', async (payload = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const convId = assertValidObjectId(payload?.conversationId, 'conversation ID');

        if (user.role === 'admin') {
          const exists = await Conversation.exists({ _id: convId });
          if (!exists) {
            return reply({ ok: false, message: 'Conversation not found.' });
          }
        } else {
          await messagingService.verifyCustomerOwnsConversation(user._id, convId);
        }

        socket.join(`conversation:${convId}`);
        return reply({ ok: true, conversationId: convId });
      } catch (err) {
        return reply({ ok: false, message: err.message || 'Unable to join conversation.' });
      }
    });

    // Leave a conversation room
    socket.on('conversation:leave', (payload = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        if (payload?.conversationId) {
          const convId = assertValidObjectId(payload.conversationId, 'conversation ID');
          socket.leave(`conversation:${convId}`);
        }
        return reply({ ok: true });
      } catch (err) {
        return reply({ ok: false, message: err.message });
      }
    });

    // Send a message (MongoDB persisted first, then broadcast)
    socket.on('message:send', async (payload = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        if (!checkSocketRateLimit(user._id)) {
          return reply({
            ok: false,
            message: 'You are sending messages too quickly. Please wait a moment.',
          });
        }

        if (user.role === 'admin') {
          const result = await messagingService.sendAdminReply({
            adminId: user._id,
            conversationId: payload?.conversationId,
            message: payload?.message,
            clientMessageId: payload?.clientMessageId,
          });

          socket.join(`conversation:${String(result.conversation._id)}`);
          emitAdminReplyEvents(result);

          return reply({
            ok: true,
            data: {
              message: result.message,
              conversation: result.conversation,
              duplicate: result.duplicate,
            },
          });
        } else {
          const result = await messagingService.sendCustomerMessage({
            customerId: user._id,
            conversationId: payload?.conversationId,
            message: payload?.message,
            clientMessageId: payload?.clientMessageId,
          });

          socket.join(`conversation:${String(result.conversation._id)}`);
          await emitCustomerMessageEvents(result);

          return reply({
            ok: true,
            data: {
              message: result.message,
              conversation: result.conversation,
              duplicate: result.duplicate,
            },
          });
        }
      } catch (err) {
        return reply({
          ok: false,
          message: err.message || 'Failed to send message.',
        });
      }
    });

    // Mark messages in a conversation as read
    socket.on('conversation:read', async (payload = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const convId = assertValidObjectId(payload?.conversationId, 'conversation ID');

        if (user.role === 'admin') {
          const result = await messagingService.markReadByAdmin(convId);
          emitConversationReadEvents({
            conversation: result.conversation,
            readerRole: 'admin',
            readAt: result.readAt,
            unreadSummary: result.unreadSummary,
          });
          return reply({ ok: true, data: result });
        } else {
          const result = await messagingService.markReadByCustomer(user._id, convId);
          emitConversationReadEvents({
            conversation: result.conversation,
            readerRole: 'customer',
            readAt: result.readAt,
          });
          return reply({ ok: true, data: result });
        }
      } catch (err) {
        return reply({ ok: false, message: err.message || 'Failed to mark conversation as read.' });
      }
    });

    // Typing indicator
    socket.on('conversation:typing', async (payload = {}) => {
      try {
        if (!payload?.conversationId) return;
        const convId = assertValidObjectId(payload.conversationId, 'conversation ID');
        const isTyping = Boolean(payload.isTyping);

        if (user.role === 'admin') {
          const conv = await Conversation.findById(convId).select('customer').lean();
          if (!conv) return;

          socket
            .to(`conversation:${convId}`)
            .to(`customer:${String(conv.customer)}`)
            .emit('user:typing', {
              conversationId: convId,
              role: 'admin',
              name: user.name,
              isTyping,
            });
        } else {
          await messagingService.verifyCustomerOwnsConversation(user._id, convId);
          socket
            .to(`conversation:${convId}`)
            .to('admin:support')
            .emit('user:typing', {
              conversationId: convId,
              role: 'customer',
              name: user.name,
              isTyping,
            });
        }
      } catch {
        // Ignore invalid typing payload
      }
    });

    socket.on('disconnect', () => {
      if (user.role === 'admin') {
        onlineAdminSockets.delete(socket.id);
        if (onlineAdminSockets.size === 0) {
          ioInstance.emit('support:status', { online: false });
        }
      }
    });
  });

  return ioInstance;
};
