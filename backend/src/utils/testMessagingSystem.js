import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { io as ioClient } from 'socket.io-client';
import { ENV } from '../config/env.js';
import { User } from '../models/User.js';
import { Conversation } from '../models/Conversation.js';
import { Message } from '../models/Message.js';
import { authService } from '../services/auth.service.js';
import {
  assertValidObjectId,
  sanitizeAndValidateMessage,
  MAX_MESSAGE_LENGTH,
} from '../services/messaging.service.js';
import messageRoutes from '../routes/message.routes.js';
import adminMessageRoutes from '../routes/adminMessage.routes.js';
import { notFound, errorHandler } from '../middleware/error.middleware.js';
import { initSocketIO } from '../socket/index.js';

console.log('====================================================');
console.log('Nepal Protein Real-Time Messaging System Validation');
console.log('====================================================');

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    console.log(`[PASS] ${message}`);
    passedTests++;
  } else {
    console.error(`[FAIL] ${message}`);
    process.exitCode = 1;
  }
}

async function runTests() {
  // ====================================================
  // GROUP 1: Schema, Indexes & Sanitization Unit Checks
  // ====================================================
  console.log('\n--- 1. Model Schemas, Indexes & Validation ---');

  const convIndexes = Conversation.schema.indexes();
  assert(
    convIndexes.some(([fields, opts]) => fields.customer === 1 && opts.unique === true && opts.partialFilterExpression),
    'Conversation schema defines partial unique index to prevent duplicate active conversations per customer'
  );

  const msgIndexes = Message.schema.indexes();
  assert(
    msgIndexes.some(([fields]) => fields.conversation === 1 && fields.createdAt === -1),
    'Message schema defines compound index on { conversation: 1, createdAt: -1 }'
  );
  assert(
    msgIndexes.some(([fields, opts]) => fields.conversation === 1 && fields.clientMessageId === 1 && opts.unique === true),
    'Message schema defines unique idempotency index on { conversation: 1, clientMessageId: 1 }'
  );

  let invalidIdThrew = false;
  try {
    assertValidObjectId('not-a-valid-object-id', 'conversation ID');
  } catch (err) {
    invalidIdThrew = err.statusCode === 400;
  }
  assert(invalidIdThrew, 'assertValidObjectId rejects malformed IDs with 400');

  let emptyMsgThrew = false;
  try {
    sanitizeAndValidateMessage('   \n\t   ');
  } catch (err) {
    emptyMsgThrew = err.statusCode === 400;
  }
  assert(emptyMsgThrew, 'sanitizeAndValidateMessage rejects whitespace-only messages');

  let longMsgThrew = false;
  try {
    sanitizeAndValidateMessage('a'.repeat(MAX_MESSAGE_LENGTH + 1));
  } catch (err) {
    longMsgThrew = err.statusCode === 400;
  }
  assert(longMsgThrew, 'sanitizeAndValidateMessage enforces 2000 character limit');

  const cleanedMsg = sanitizeAndValidateMessage('  Hello\x00\x07\r\nSupport!  ');
  assert(cleanedMsg === 'Hello\nSupport!', 'sanitizeAndValidateMessage strips control chars and normalizes CRLF');

  // ====================================================
  // Setup In-Memory Store & Stubbed Mongoose Methods
  // ====================================================
  const adminId = new mongoose.Types.ObjectId().toString();
  const customerAId = new mongoose.Types.ObjectId().toString();
  const customerBId = new mongoose.Types.ObjectId().toString();

  const mockUsers = {
    [adminId]: {
      _id: adminId,
      name: 'Nepal Protein Admin',
      email: 'admin@nepalprotein.com',
      phone: '9800000001',
      role: 'admin',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
    [customerAId]: {
      _id: customerAId,
      name: 'Aarav Shrestha',
      email: 'aarav@example.com',
      phone: '9800000002',
      role: 'customer',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
    [customerBId]: {
      _id: customerBId,
      name: 'Sita Gurung',
      email: 'sita@example.com',
      phone: '9800000003',
      role: 'customer',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
  };

  const conversationsStore = [];
  const messagesStore = [];

  const wrapQuery = (resolver) => {
    const q = {
      select() { return q; },
      populate() { return q; },
      sort(spec) { q._sort = spec; return q; },
      skip(n) { q._skip = n; return q; },
      limit(n) { q._limit = n; return q; },
      lean() { q._lean = true; return q; },
      exec: async () => resolver(q),
      then: (res, rej) => Promise.resolve(resolver(q)).then(res, rej),
    };
    return q;
  };

  const attachSave = (doc, store) => {
    if (!doc) return null;
    const copy = { ...doc };
    copy.save = async () => {
      copy.updatedAt = new Date();
      const idx = store.findIndex((item) => String(item._id) === String(copy._id));
      if (idx >= 0) store[idx] = { ...copy };
      return copy;
    };
    copy.toObject = () => ({ ...copy });
    return copy;
  };

  const matchFilter = (item, filter = {}) => {
    for (const [key, val] of Object.entries(filter)) {
      if (key === '$or') {
        const ok = val.some((sub) => matchFilter(item, sub));
        if (!ok) return false;
        continue;
      }
      const itemVal = item[key];
      if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
        if (val.$in && !val.$in.map(String).includes(String(itemVal))) return false;
        if (val.$ne && String(itemVal) === String(val.$ne)) return false;
        if (val.$gt !== undefined && !(Number(itemVal) > Number(val.$gt))) return false;
        if (val.$lt !== undefined) {
          const left = itemVal instanceof Date ? itemVal.getTime() : String(itemVal);
          const right = val.$lt instanceof Date ? val.$lt.getTime() : String(val.$lt);
          if (!(left < right)) return false;
        }
      } else {
        if (String(itemVal) !== String(val)) return false;
      }
    }
    return true;
  };

  const hydrateCustomer = (conv) => {
    if (!conv) return null;
    const cust = mockUsers[String(conv.customer)];
    return {
      ...conv,
      customer: cust
        ? { _id: cust._id, name: cust.name, email: cust.email, phone: cust.phone }
        : conv.customer,
    };
  };

  const origUserFindById = User.findById;
  const origUserFind = User.find;
  const origConvFindOne = Conversation.findOne;
  const origConvFindById = Conversation.findById;
  const origConvFind = Conversation.find;
  const origConvCreate = Conversation.create;
  const origConvFindByIdAndUpdate = Conversation.findByIdAndUpdate;
  const origConvCountDocuments = Conversation.countDocuments;
  const origConvAggregate = Conversation.aggregate;
  const origConvExists = Conversation.exists;
  const origMsgFindOne = Message.findOne;
  const origMsgFindById = Message.findById;
  const origMsgFind = Message.find;
  const origMsgCreate = Message.create;
  const origMsgCountDocuments = Message.countDocuments;
  const origMsgUpdateMany = Message.updateMany;

  User.findById = (id) => wrapQuery(() => mockUsers[String(id)] || null);
  User.find = (filter = {}) =>
    wrapQuery(() => {
      return Object.values(mockUsers).filter((u) => {
        if (filter.$or) {
          return filter.$or.some((cond) => {
            if (cond.name instanceof RegExp) return cond.name.test(u.name);
            if (cond.email instanceof RegExp) return cond.email.test(u.email);
            return false;
          });
        }
        return true;
      });
    });

  Conversation.findOne = (filter = {}) =>
    wrapQuery((q) => {
      let matches = conversationsStore.filter((c) => matchFilter(c, filter));
      if (q._sort?.updatedAt === -1) {
        matches = [...matches].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
      }
      const found = matches[0] || null;
      return q._lean ? (found ? { ...found } : null) : attachSave(found, conversationsStore);
    });

  Conversation.findById = (id) =>
    wrapQuery((q) => {
      const found = conversationsStore.find((c) => String(c._id) === String(id)) || null;
      if (!found) return null;
      if (q._lean) return hydrateCustomer(found);
      return attachSave(found, conversationsStore);
    });

  Conversation.find = (filter = {}) =>
    wrapQuery((q) => {
      let list = conversationsStore.filter((c) => matchFilter(c, filter));
      if (q._sort?.lastMessageAt === -1) {
        list = [...list].sort((a, b) => new Date(b.lastMessageAt) - new Date(a.lastMessageAt));
      }
      if (q._skip) list = list.slice(q._skip);
      if (q._limit) list = list.slice(0, q._limit);
      return list.map((c) => hydrateCustomer(c));
    });

  Conversation.create = async (data) => {
    const existingActive = conversationsStore.find(
      (c) => String(c.customer) === String(data.customer) && ['open', 'pending'].includes(c.status)
    );
    if (existingActive && ['open', 'pending'].includes(data.status || 'open')) {
      const dupErr = new Error('E11000 duplicate active conversation');
      dupErr.code = 11000;
      throw dupErr;
    }
    const now = new Date();
    const doc = {
      _id: new mongoose.Types.ObjectId().toString(),
      customer: String(data.customer),
      status: data.status || 'open',
      lastMessage: data.lastMessage || '',
      lastMessageAt: data.lastMessageAt || now,
      lastMessageSenderRole: data.lastMessageSenderRole || null,
      unreadByAdmin: data.unreadByAdmin || 0,
      unreadByCustomer: data.unreadByCustomer || 0,
      resolvedAt: null,
      resolvedBy: null,
      createdAt: now,
      updatedAt: now,
    };
    conversationsStore.push(doc);
    return attachSave(doc, conversationsStore);
  };

  Conversation.findByIdAndUpdate = (id, update) =>
    wrapQuery(() => {
      const idx = conversationsStore.findIndex((c) => String(c._id) === String(id));
      if (idx === -1) return null;
      const target = { ...conversationsStore[idx] };
      if (update.$set) Object.assign(target, update.$set);
      if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
          target[k] = (target[k] || 0) + v;
        }
      }
      target.updatedAt = new Date();
      conversationsStore[idx] = target;
      return hydrateCustomer(target);
    });

  Conversation.countDocuments = async (filter = {}) =>
    conversationsStore.filter((c) => matchFilter(c, filter)).length;

  Conversation.aggregate = async () => {
    const totalUnreadMessages = conversationsStore
      .filter((c) => c.unreadByAdmin > 0)
      .reduce((acc, c) => acc + c.unreadByAdmin, 0);
    return totalUnreadMessages > 0 ? [{ _id: null, totalUnreadMessages }] : [];
  };

  Conversation.exists = async (filter = {}) =>
    conversationsStore.some((c) => matchFilter(c, filter)) ? { _id: 'exists' } : null;

  Message.findOne = (filter = {}) =>
    wrapQuery(() => {
      const found = messagesStore.find((m) => matchFilter(m, filter)) || null;
      return found ? { ...found } : null;
    });

  Message.findById = (id) =>
    wrapQuery(() => {
      const found = messagesStore.find((m) => String(m._id) === String(id)) || null;
      if (!found) return null;
      const sender = mockUsers[String(found.sender)];
      return {
        ...found,
        sender: sender ? { _id: sender._id, name: sender.name, role: sender.role } : found.sender,
      };
    });

  Message.find = (filter = {}) =>
    wrapQuery((q) => {
      let list = messagesStore.filter((m) => matchFilter(m, filter));
      if (q._sort?.createdAt === -1) {
        list = [...list].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      }
      if (q._skip) list = list.slice(q._skip);
      if (q._limit) list = list.slice(0, q._limit);
      return list.map((m) => {
        const sender = mockUsers[String(m.sender)];
        return {
          ...m,
          sender: sender ? { _id: sender._id, name: sender.name, role: sender.role } : m.sender,
        };
      });
    });

  Message.create = async (data) => {
    if (data.clientMessageId) {
      const dup = messagesStore.find(
        (m) =>
          String(m.conversation) === String(data.conversation) &&
          m.clientMessageId === data.clientMessageId
      );
      if (dup) {
        const dupErr = new Error('E11000 duplicate clientMessageId');
        dupErr.code = 11000;
        throw dupErr;
      }
    }
    const now = new Date(Date.now() + messagesStore.length);
    const doc = {
      _id: new mongoose.Types.ObjectId().toString(),
      conversation: String(data.conversation),
      sender: String(data.sender),
      senderRole: data.senderRole,
      message: data.message,
      clientMessageId: data.clientMessageId || null,
      isRead: Boolean(data.isRead),
      readAt: null,
      createdAt: now,
      updatedAt: now,
    };
    messagesStore.push(doc);
    return { ...doc };
  };

  Message.countDocuments = async (filter = {}) =>
    messagesStore.filter((m) => matchFilter(m, filter)).length;

  Message.updateMany = async (filter = {}, update = {}) => {
    let modifiedCount = 0;
    for (let i = 0; i < messagesStore.length; i++) {
      if (matchFilter(messagesStore[i], filter)) {
        messagesStore[i] = { ...messagesStore[i], ...(update.$set || {}) };
        modifiedCount++;
      }
    }
    return { modifiedCount };
  };

  // Build Express + Socket.IO test server
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/messages', messageRoutes);
  app.use('/api/admin/messages', adminMessageRoutes);
  app.use(notFound);
  app.use(errorHandler);

  const httpServer = http.createServer(app);
  const io = initSocketIO(httpServer, { origin: true, credentials: true });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const adminToken = authService.generateToken(mockUsers[adminId]);
  const customerAToken = authService.generateToken(mockUsers[customerAId]);
  const customerBToken = authService.generateToken(mockUsers[customerBId]);

  const socketsToClose = [];

  try {
    // ====================================================
    // GROUP 2: REST API Authentication & Authorization
    // ====================================================
    console.log('\n--- 2. REST API Auth, Isolation & Spoofing Defense ---');

    const guestConvRes = await fetch(`${baseUrl}/api/messages/my-conversation`);
    assert(guestConvRes.status === 401, 'Unauthenticated visitor blocked from GET /api/messages/my-conversation (401)');

    const guestSendRes = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Guest attempt' }),
    });
    assert(guestSendRes.status === 401, 'Unauthenticated visitor blocked from POST /api/messages (401)');

    const custToAdminRes = await fetch(`${baseUrl}/api/admin/messages`, {
      headers: { Cookie: `token=${customerAToken}` },
    });
    assert(custToAdminRes.status === 403, 'Customer blocked from GET /api/admin/messages (403 Forbidden)');

    const custToUnreadRes = await fetch(`${baseUrl}/api/admin/messages/unread-count`, {
      headers: { Cookie: `token=${customerAToken}` },
    });
    assert(custToUnreadRes.status === 403, 'Customer blocked from GET /api/admin/messages/unread-count (403 Forbidden)');

    // Customer A sends a message while trying to spoof senderRole: 'admin'
    const custASendRes = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `token=${customerAToken}`,
      },
      body: JSON.stringify({
        message: 'Hello, I need help with my whey order.',
        senderRole: 'admin',
        sender: adminId,
        clientMessageId: 'cid-rest-1',
      }),
    });
    assert(custASendRes.status === 201, 'Customer A sends initial message (201 Created)');
    const custASendBody = await custASendRes.json();
    const convAId = custASendBody.data.conversation._id;
    assert(custASendBody.data.message.senderRole === 'customer', 'Server ignores spoofed senderRole and enforces customer');
    assert(String(custASendBody.data.message.sender._id || custASendBody.data.message.sender) === customerAId, 'Server ignores spoofed sender and uses authenticated customer ID');
    assert(custASendBody.data.conversation.unreadByAdmin === 1, 'unreadByAdmin incremented to 1');

    // Duplicate clientMessageId idempotency check
    const dupRestRes = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `token=${customerAToken}`,
      },
      body: JSON.stringify({
        conversationId: convAId,
        message: 'Hello, I need help with my whey order.',
        clientMessageId: 'cid-rest-1',
      }),
    });
    const dupRestBody = await dupRestRes.json();
    assert(dupRestRes.status === 200 && dupRestBody.data.duplicate === true, 'Duplicate clientMessageId does not create duplicate message');
    assert(dupRestBody.data.conversation.unreadByAdmin === 1, 'unreadByAdmin stays 1 on duplicate submission');

    // Customer B attempts to read or post into Customer A's conversation
    const crossReadRes = await fetch(`${baseUrl}/api/messages/${convAId}`, {
      headers: { Cookie: `token=${customerBToken}` },
    });
    assert(crossReadRes.status === 403, 'Customer B blocked from reading Customer A conversation (403 Forbidden)');

    const crossWriteRes = await fetch(`${baseUrl}/api/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `token=${customerBToken}`,
      },
      body: JSON.stringify({ conversationId: convAId, message: 'Hijack attempt' }),
    });
    assert(crossWriteRes.status === 403, 'Customer B blocked from posting into Customer A conversation (403 Forbidden)');

    const badObjIdRes = await fetch(`${baseUrl}/api/messages/invalid-id-123`, {
      headers: { Cookie: `token=${customerAToken}` },
    });
    assert(badObjIdRes.status === 400, 'Malformed ObjectId rejected with 400 Bad Request');

    // Admin lists conversations with search & reads Customer A conversation
    const adminListRes = await fetch(`${baseUrl}/api/admin/messages?search=aarav`, {
      headers: { Cookie: `token=${adminToken}` },
    });
    assert(adminListRes.status === 200, 'Admin searches conversations successfully');
    const adminListBody = await adminListRes.json();
    assert(adminListBody.data.conversations.length === 1 && adminListBody.data.unreadSummary.unreadConversations === 1, 'Admin inbox returns matching conversation and unreadConversations=1');

    // ====================================================
    // GROUP 3: Socket.IO Auth & Real-Time Isolation
    // ====================================================
    console.log('\n--- 3. Socket.IO Auth, Room Isolation & Real-Time Delivery ---');

    const connectTestSocket = (opts = {}) =>
      new Promise((resolve, reject) => {
        const s = ioClient(baseUrl, {
          transports: ['websocket'],
          reconnection: false,
          ...opts,
        });
        socketsToClose.push(s);
        s.on('connect', () => resolve(s));
        s.on('connect_error', (err) => reject(err));
      });

    // Reject unauthenticated socket
    let unauthRejected = false;
    try {
      await connectTestSocket();
    } catch {
      unauthRejected = true;
    }
    assert(unauthRejected, 'Socket.IO rejects unauthenticated connections');

    // Reject JWT in query string
    let queryRejected = false;
    try {
      await connectTestSocket({ query: { token: customerAToken } });
    } catch (err) {
      queryRejected = err.message.includes('query');
    }
    assert(queryRejected, 'Socket.IO rejects JWT tokens passed in URL query string');

    // Reject invalid JWT
    let badJwtRejected = false;
    try {
      await connectTestSocket({ auth: { token: 'invalid.jwt.value' } });
    } catch {
      badJwtRejected = true;
    }
    assert(badJwtRejected, 'Socket.IO rejects invalid JWT');

    // Connect Admin, Customer A (via auth.token), and Customer B (via httpOnly Cookie header)
    const adminSocket = await connectTestSocket({ auth: { token: adminToken } });
    const custASocket = await connectTestSocket({ auth: { token: customerAToken } });
    const custBSocket = await connectTestSocket({
      extraHeaders: { Cookie: `token=${customerBToken}` },
    });
    assert(adminSocket.connected && custASocket.connected && custBSocket.connected, 'Admin and customers connect via auth handshake & httpOnly cookie');

    // Customer B cannot join Customer A's conversation room
    const crossJoinAck = await new Promise((resolve) => {
      custBSocket.emit('conversation:join', { conversationId: convAId }, resolve);
    });
    assert(crossJoinAck.ok === false, 'Socket.IO rejects Customer B joining Customer A conversation room');

    // Admin marks conversation A as read over Socket.IO
    const readAck = await new Promise((resolve) => {
      adminSocket.emit('conversation:read', { conversationId: convAId }, resolve);
    });
    assert(readAck.ok === true && readAck.data.unreadSummary.unreadConversations === 0, 'Admin marks conversation read via Socket.IO and unread count drops to 0');

    // Admin sends reply to Customer A -> Customer A receives it, Customer B does NOT
    let custAReceived = null;
    let custBReceived = null;
    custASocket.on('message:new', (p) => { custAReceived = p; });
    custBSocket.on('message:new', (p) => { custBReceived = p; });

    const adminReplyAck = await new Promise((resolve) => {
      adminSocket.emit(
        'message:send',
        { conversationId: convAId, message: 'Your whey order is out for delivery!', clientMessageId: 'adm-sock-1' },
        resolve
      );
    });
    await new Promise((r) => setTimeout(r, 80));

    assert(adminReplyAck.ok === true && adminReplyAck.data.message.senderRole === 'admin', 'Admin reply persisted via Socket.IO');
    assert(custAReceived?.message?.message === 'Your whey order is out for delivery!', 'Customer A receives admin reply in real time');
    assert(custBReceived === null, 'Customer B does NOT receive Customer A admin reply (room isolation verified)');

    // Admin resolves and reopens conversation via REST
    const resolveRes = await fetch(`${baseUrl}/api/admin/messages/${convAId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ status: 'resolved' }),
    });
    const resolveBody = await resolveRes.json();
    assert(resolveRes.status === 200 && resolveBody.data.conversation.status === 'resolved', 'Admin resolves conversation');

    const reopenRes = await fetch(`${baseUrl}/api/messages/${convAId}/reopen`, {
      method: 'POST',
      headers: { Cookie: `token=${customerAToken}` },
    });
    const reopenBody = await reopenRes.json();
    assert(reopenRes.status === 200 && reopenBody.data.conversation.status === 'open', 'Customer reopens resolved conversation');

    // Offline message delivery sync: disconnect Customer A, Admin replies, Customer A syncs on reconnect
    custASocket.disconnect();
    await new Promise((r) => setTimeout(r, 50));

    const offlineReplyRes = await fetch(`${baseUrl}/api/admin/messages/${convAId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ message: 'Sent while you were offline!', clientMessageId: 'adm-offline-1' }),
    });
    assert(offlineReplyRes.status === 201, 'Admin reply succeeds while customer is offline');

    const syncRes = await fetch(`${baseUrl}/api/messages/my-conversation`, {
      headers: { Cookie: `token=${customerAToken}` },
    });
    const syncBody = await syncRes.json();
    assert(
      syncBody.data.messages.some((m) => m.message === 'Sent while you were offline!'),
      'Offline customer receives persisted admin reply when reconnecting/fetching history'
    );

    // ====================================================
    // GROUP 4: Admin-Initiated Messaging (Find/Create by Customer ID)
    // ====================================================
    console.log('\n--- 4. Admin-Initiated Messaging by Customer ID ---');

    // Non-admin customer blocked from initiating conversation
    const custInitRes = await fetch(`${baseUrl}/api/admin/messages/customer/${customerBId}`, {
      method: 'POST',
      headers: { Cookie: `token=${customerAToken}` },
    });
    assert(custInitRes.status === 403, 'Customer blocked from POST /api/admin/messages/customer/:customerId (403)');

    // Invalid customer ObjectId rejected with 400
    const badCustRes = await fetch(`${baseUrl}/api/admin/messages/customer/not-an-id`, {
      method: 'POST',
      headers: { Cookie: `token=${adminToken}` },
    });
    assert(badCustRes.status === 400, 'Malformed customerId rejected with 400 Bad Request');

    // Non-existent customer rejected with 404
    const missingCustId = new mongoose.Types.ObjectId().toString();
    const missingCustRes = await fetch(`${baseUrl}/api/admin/messages/customer/${missingCustId}`, {
      method: 'POST',
      headers: { Cookie: `token=${adminToken}` },
    });
    assert(missingCustRes.status === 404, 'Non-existent customer rejected with 404 Not Found');

    // Admin initiates brand-new conversation for Customer B (who has never messaged before)
    const initB1Res = await fetch(`${baseUrl}/api/admin/messages/customer/${customerBId}`, {
      method: 'POST',
      headers: { Cookie: `token=${adminToken}` },
    });
    const initB1Body = await initB1Res.json();
    const convBId = initB1Body.data?.conversation?._id;
    assert(initB1Res.status === 201 && initB1Body.data.created === true && Boolean(convBId), 'Admin creates new conversation for Customer B (201 Created)');

    // Repeated Message click returns the exact same conversation (no duplicate created)
    const initB2Res = await fetch(`${baseUrl}/api/admin/messages/customer/${customerBId}`, {
      method: 'POST',
      headers: { Cookie: `token=${adminToken}` },
    });
    const initB2Body = await initB2Res.json();
    assert(
      initB2Res.status === 200 &&
        initB2Body.data.created === false &&
        initB2Body.data.conversation._id === convBId,
      'Repeated Message click reuses existing conversation without creating duplicates'
    );

    // Admin sends first message to Customer B -> online Customer B receives it in real time
    let custBFirstMsg = null;
    custBSocket.on('message:new', (p) => { custBFirstMsg = p; });

    const adminFirstMsgAck = await new Promise((resolve) => {
      adminSocket.emit(
        'message:send',
        {
          conversationId: convBId,
          message: 'Hi Sita! Confirming delivery address for your Nepal Protein order.',
          clientMessageId: 'adm-init-b-1',
        },
        resolve
      );
    });
    await new Promise((r) => setTimeout(r, 80));

    assert(adminFirstMsgAck.ok === true, 'Admin sends first message in newly initiated conversation');
    assert(
      custBFirstMsg?.message?.message === 'Hi Sita! Confirming delivery address for your Nepal Protein order.' &&
        custBFirstMsg?.conversation?._id === convBId,
      'Customer B receives admin-initiated first message in real time via Socket.IO'
    );

    // Customer B replies -> Admin receives reply in real time in the same conversation
    let adminReceivedBReply = null;
    adminSocket.on('message:new', (p) => {
      if (String(p?.conversation?._id) === String(convBId) && p?.message?.senderRole === 'customer') {
        adminReceivedBReply = p;
      }
    });

    const custBReplyAck = await new Promise((resolve) => {
      custBSocket.emit(
        'message:send',
        {
          conversationId: convBId,
          message: 'Yes, please deliver to Lakeside Pokhara!',
          clientMessageId: 'cust-b-reply-1',
        },
        resolve
      );
    });
    await new Promise((r) => setTimeout(r, 80));

    assert(custBReplyAck.ok === true, 'Customer B replies in admin-initiated conversation');
    assert(
      adminReceivedBReply?.message?.message === 'Yes, please deliver to Lakeside Pokhara!' &&
        adminReceivedBReply?.conversation?._id === convBId,
      'Admin receives Customer B reply in real time in the same conversation'
    );
  } finally {
    for (const s of socketsToClose) {
      try { s.disconnect(); } catch {}
    }
    io.close();
    await new Promise((resolve) => httpServer.close(resolve));

    User.findById = origUserFindById;
    User.find = origUserFind;
    Conversation.findOne = origConvFindOne;
    Conversation.findById = origConvFindById;
    Conversation.find = origConvFind;
    Conversation.create = origConvCreate;
    Conversation.findByIdAndUpdate = origConvFindByIdAndUpdate;
    Conversation.countDocuments = origConvCountDocuments;
    Conversation.aggregate = origConvAggregate;
    Conversation.exists = origConvExists;
    Message.findOne = origMsgFindOne;
    Message.findById = origMsgFindById;
    Message.find = origMsgFind;
    Message.create = origMsgCreate;
    Message.countDocuments = origMsgCountDocuments;
    Message.updateMany = origMsgUpdateMany;
  }

  console.log('\n====================================================');
  console.log(`Messaging System Test Summary: ${passedTests} / ${totalTests} Passed`);
  console.log('====================================================');
}

runTests().catch((err) => {
  console.error('Fatal messaging test error:', err);
  process.exit(1);
});
