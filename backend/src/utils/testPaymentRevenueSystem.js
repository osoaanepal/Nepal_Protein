import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { ENV } from '../config/env.js';
import { Order } from '../models/Order.js';
import { User } from '../models/User.js';
import { authService } from '../services/auth.service.js';
import { paymentService } from '../services/payment.service.js';
import { orderService } from '../services/order.service.js';
import { emailService } from '../services/email.service.js';
import orderRoutes from '../routes/order.routes.js';
import {
  revenueService,
  calculateRevenueSummaryFromOrders,
  getOrderPaidAmount,
  getOrderRefundedAmount,
  getOrderNetRevenue,
} from '../services/revenue.service.js';
import adminRoutes from '../routes/admin.routes.js';
import paymentRoutes from '../routes/payment.routes.js';
import { notFound, errorHandler } from '../middleware/error.middleware.js';

console.log('====================================================');
console.log('Nepal Protein Payment-Based Revenue & Status Tests');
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
  // GROUP 1: Schema & Pure Revenue Calculation Rules
  // ====================================================
  console.log('\n--- 1. Order Schema & Revenue Formula Validation ---');

  const paymentStatusEnum = Order.schema.path('paymentInfo.status').enumValues;
  assert(
    ['PENDING', 'PAID', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'].every((s) =>
      paymentStatusEnum.includes(s)
    ),
    'Order schema supports all 5 payment statuses (PENDING, PAID, FAILED, PARTIALLY_REFUNDED, REFUNDED)'
  );

  // Setup in-memory orders & users store
  const adminId = new mongoose.Types.ObjectId().toString();
  const customerId = new mongoose.Types.ObjectId().toString();

  const mockUsers = {
    [adminId]: {
      _id: adminId,
      name: 'Nepal Protein Admin',
      email: 'admin@nepalprotein.com',
      role: 'admin',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
    [customerId]: {
      _id: customerId,
      name: 'Test Customer',
      email: 'customer@nepalprotein.com',
      role: 'customer',
      isActive: true,
      emailVerified: true,
      changedPasswordAfter: () => false,
    },
  };

  const ordersStore = [];

  const createMockOrder = ({
    orderNumber,
    method = 'COD',
    status = 'PENDING',
    orderStatus = 'PENDING',
    grandTotal = 2500,
    transactionId = '',
    transactionUuid = '',
    paidAmount = 0,
    paidAt = null,
    refundAmount = 0,
    refundStatus = 'NONE',
    transactions = [],
  }) => {
    const doc = {
      _id: new mongoose.Types.ObjectId().toString(),
      orderNumber,
      customer: customerId,
      items: [{ product: new mongoose.Types.ObjectId().toString(), name: 'Whey Isolate', image: 'x.jpg', price: grandTotal, quantity: 1, subtotal: grandTotal }],
      pricing: { itemsSubtotal: grandTotal, couponDiscount: 0, deliveryFee: 0, grandTotal },
      paymentInfo: {
        method,
        status,
        transactionId,
        transactionUuid,
        paidAmount,
        paidAt,
        confirmedBy: null,
        confirmedAt: null,
        failureReason: '',
        failedAt: null,
        refundAmount,
        refundStatus,
        refundReference: '',
        refundReason: '',
        refundedAt: null,
        refundedBy: null,
        transactions: [...transactions],
      },
      orderStatus,
      orderTimeline: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    ordersStore.push(doc);
    return doc;
  };

  const matchQuery = (doc, query = {}) => {
    for (const [key, val] of Object.entries(query)) {
      if (key === '$or') {
        if (!val.some((sub) => matchQuery(doc, sub))) return false;
        continue;
      }

      const parts = key.split('.');
      let cur = doc;
      for (const p of parts) {
        cur = cur?.[p];
      }

      // Special check for array subdocument matching like 'paymentInfo.transactions.idempotencyKey': { $ne: txKey }
      if (key === 'paymentInfo.transactions.idempotencyKey' && val && typeof val === 'object' && '$ne' in val) {
        const keys = (doc.paymentInfo?.transactions || []).map((t) => t.idempotencyKey);
        if (keys.includes(val.$ne)) return false;
        continue;
      }

      if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
        if ('$in' in val) {
          const matched = val.$in.some((candidate) =>
            candidate === null ? (cur === null || cur === undefined) : String(cur) === String(candidate)
          );
          if (!matched) return false;
        }
        if ('$ne' in val) {
          if (String(cur) === String(val.$ne)) return false;
        }
      } else {
        if (String(cur) !== String(val)) return false;
      }
    }
    return true;
  };

  const applyUpdate = (doc, update = {}) => {
    const clone = JSON.parse(JSON.stringify(doc));
    clone.createdAt = doc.createdAt;
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        const parts = k.split('.');
        let target = clone;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!target[parts[i]]) target[parts[i]] = {};
          target = target[parts[i]];
        }
        target[parts[parts.length - 1]] = v;
      }
    }
    if (update.$push) {
      for (const [k, v] of Object.entries(update.$push)) {
        const parts = k.split('.');
        let target = clone;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!target[parts[i]]) target[parts[i]] = {};
          target = target[parts[i]];
        }
        if (!Array.isArray(target[parts[parts.length - 1]])) {
          target[parts[parts.length - 1]] = [];
        }
        target[parts[parts.length - 1]].push(v);
      }
    }
    clone.updatedAt = new Date();
    return clone;
  };

  const attachSave = (doc) => {
    if (!doc) return null;
    const obj = { ...doc };
    obj.save = async () => {
      const idx = ordersStore.findIndex((o) => String(o._id) === String(obj._id));
      if (idx >= 0) {
        ordersStore[idx] = { ...obj, updatedAt: new Date() };
      }
      return obj;
    };
    return obj;
  };

  const wrapQuery = (resolver) => {
    const q = {
      populate() { return q; },
      select() { return q; },
      sort() { return q; },
      skip() { return q; },
      limit() { return q; },
      lean() { return q; },
      exec: async () => resolver(),
      then: (res, rej) => Promise.resolve(resolver()).then(res, rej),
    };
    return q;
  };

  // Save originals
  const origUserFindById = User.findById;
  const origOrderFindById = Order.findById;
  const origOrderFindOne = Order.findOne;
  const origOrderFind = Order.find;
  const origOrderFindOneAndUpdate = Order.findOneAndUpdate;
  const origVerifyEsewaTx = paymentService.verifyEsewaTransaction;

  User.findById = (id) => wrapQuery(() => mockUsers[String(id)] || null);
  Order.findById = (id) =>
    wrapQuery(() => {
      const found = ordersStore.find((o) => String(o._id) === String(id));
      return attachSave(found);
    });
  Order.findOne = (query) =>
    wrapQuery(() => {
      const found = ordersStore.find((o) => matchQuery(o, query));
      return attachSave(found);
    });
  Order.find = (query = {}) =>
    wrapQuery(() => ordersStore.filter((o) => matchQuery(o, query)).map(attachSave));
  Order.findOneAndUpdate = (query, update) =>
    wrapQuery(() => {
      const idx = ordersStore.findIndex((o) => matchQuery(o, query));
      if (idx === -1) return null;

      // Enforce unique transactionId partial index simulation
      const nextTxId = update?.$set?.['paymentInfo.transactionId'];
      if (nextTxId) {
        const collision = ordersStore.find(
          (o, i) => i !== idx && o.paymentInfo?.transactionId === nextTxId
        );
        if (collision) {
          const dupErr = new Error('E11000 duplicate transactionId');
          dupErr.code = 11000;
          throw dupErr;
        }
      }

      const updated = applyUpdate(ordersStore[idx], update);
      ordersStore[idx] = updated;
      return attachSave(updated);
    });

  // Setup Express app
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/admin', adminRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/orders', orderRoutes);
  app.use(notFound);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const adminToken = authService.generateToken(mockUsers[adminId]);
  const customerToken = authService.generateToken(mockUsers[customerId]);

  const currentTotalRevenue = () => calculateRevenueSummaryFromOrders(ordersStore).totalRevenue;

  try {
    // ====================================================
    // SCENARIO 1: Pending COD order – revenue unchanged
    // ====================================================
    console.log('\n--- Scenario 1: Pending COD Order ---');
    const codOrder1 = createMockOrder({
      orderNumber: 'NP-202612-100001',
      method: 'COD',
      status: 'PENDING',
      orderStatus: 'PENDING',
      grandTotal: 4500,
    });
    assert(currentTotalRevenue() === 0, 'Pending COD order contributes 0 to total revenue');

    // ====================================================
    // SCENARIO 2: Pending online payment – revenue unchanged
    // ====================================================
    console.log('\n--- Scenario 2: Pending Online (eSewa) Payment ---');
    const esewaOrder1 = createMockOrder({
      orderNumber: 'NP-202612-100002',
      method: 'ESEWA',
      status: 'PENDING',
      orderStatus: 'PENDING',
      grandTotal: 6000,
      transactionUuid: 'NP-202612-100002-1700000000',
    });
    assert(currentTotalRevenue() === 0, 'Pending eSewa order contributes 0 to total revenue');

    // ====================================================
    // SCENARIO 3 & 9: Successful eSewa payment + duplicate callback
    // ====================================================
    console.log('\n--- Scenario 3 & 9: Successful eSewa Payment & Duplicate Callback ---');
    paymentService.verifyEsewaTransaction = async () => ({
      isVerified: true,
      transactionId: 'ESEWA-TX-9001',
      transactionUuid: 'NP-202612-100002-1700000000',
      totalAmount: 6000,
    });

    const esewaSuccessRes = await fetch(`${baseUrl}/api/payments/esewa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'valid-encoded-data' }),
    });
    assert(esewaSuccessRes.status === 200, 'eSewa verification succeeds with 200 OK');

    const updatedEsewa1 = ordersStore.find((o) => o._id === esewaOrder1._id);
    assert(updatedEsewa1.paymentInfo.status === 'PAID', 'Verified eSewa order marked as PAID');
    assert(updatedEsewa1.paymentInfo.paidAmount === 6000, 'Verified eSewa paidAmount recorded as 6000');
    assert(Boolean(updatedEsewa1.paymentInfo.paidAt), 'Verified eSewa paidAt timestamp recorded');
    assert(currentTotalRevenue() === 6000, 'Revenue increases to 6000 after eSewa verification');

    // Duplicate callback (Scenario 9)
    const esewaDupRes = await fetch(`${baseUrl}/api/payments/esewa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'valid-encoded-data' }),
    });
    assert(esewaDupRes.status === 200, 'Duplicate eSewa callback handled idempotently (200 OK)');
    assert(currentTotalRevenue() === 6000, 'Duplicate eSewa callback does NOT increase revenue (still 6000)');
    assert(
      ordersStore.find((o) => o._id === esewaOrder1._id).paymentInfo.transactions.length === 1,
      'Only 1 payment transaction entry recorded after duplicate callback'
    );

    // ====================================================
    // SCENARIO 4: Failed eSewa payment – revenue unchanged
    // ====================================================
    console.log('\n--- Scenario 4: Failed eSewa Payment ---');
    const esewaOrderFailed = createMockOrder({
      orderNumber: 'NP-202612-100003',
      method: 'ESEWA',
      status: 'PENDING',
      orderStatus: 'PENDING',
      grandTotal: 3200,
      transactionUuid: 'NP-202612-100003-1700000001',
    });

    paymentService.verifyEsewaTransaction = async () => ({
      isVerified: false,
      isUnavailable: false,
      transactionUuid: 'NP-202612-100003-1700000001',
      message: 'Payment failed or cancelled by customer',
    });

    const esewaFailRes = await fetch(`${baseUrl}/api/payments/esewa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'failed-encoded-data' }),
    });
    assert(esewaFailRes.status === 400, 'Failed eSewa verification returns 400');
    assert(
      ordersStore.find((o) => o._id === esewaOrderFailed._id).paymentInfo.status === 'FAILED',
      'Failed eSewa order paymentInfo.status updated to FAILED'
    );
    assert(currentTotalRevenue() === 6000, 'Failed eSewa payment leaves revenue unchanged at 6000');

    // ====================================================
    // SCENARIO 5 & 6: Admin marks COD Paid + double-click Paid
    // ====================================================
    console.log('\n--- Scenario 5 & 6: Admin COD Payment Confirmation & Double-Click Guard ---');

    // Security check: Customer cannot confirm payment
    const custConfirmRes = await fetch(`${baseUrl}/api/admin/orders/${codOrder1._id}/confirm-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({}),
    });
    assert(custConfirmRes.status === 403, 'Non-admin customer blocked from confirming COD payment (403)');

    // Admin clicks Confirm Paid #1
    const codConfirm1 = await fetch(`${baseUrl}/api/admin/orders/${codOrder1._id}/confirm-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ transactionRef: 'COD-RCPT-77' }),
    });
    const codConfirm1Body = await codConfirm1.json();
    assert(codConfirm1.status === 200 && codConfirm1Body.alreadyPaid === false, 'Admin confirms COD payment (200 OK)');
    assert(codConfirm1Body.data.paymentInfo.status === 'PAID', 'COD order status updated to PAID');
    assert(String(codConfirm1Body.data.paymentInfo.confirmedBy) === adminId, 'confirmedBy records admin ID');
    assert(Boolean(codConfirm1Body.data.paymentInfo.confirmedAt), 'confirmedAt timestamp recorded');
    assert(currentTotalRevenue() === 10500, 'Revenue increases by 4500 to 10500 after COD confirmation');

    // Admin clicks Confirm Paid #2 (Scenario 6)
    const codConfirm2 = await fetch(`${baseUrl}/api/admin/orders/${codOrder1._id}/confirm-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ transactionRef: 'COD-RCPT-77' }),
    });
    const codConfirm2Body = await codConfirm2.json();
    assert(codConfirm2.status === 200 && codConfirm2Body.alreadyPaid === true, 'Second Paid click returns idempotent alreadyPaid=true');
    assert(currentTotalRevenue() === 10500, 'Revenue increases only once (remains 10500)');
    assert(
      ordersStore.find((o) => o._id === codOrder1._id).paymentInfo.transactions.length === 1,
      'Only 1 payment ledger entry exists after repeated Paid clicks'
    );

    // ====================================================
    // SCENARIO 8 & 10: Partial Refund + Pending Refund Request + Duplicate Refund Callback
    // ====================================================
    console.log('\n--- Scenario 8 & 10: Partial Refund, Pending Request & Duplicate Refund Guard ---');

    // Pending refund request must NOT reduce revenue
    const reqRefundRes = await fetch(`${baseUrl}/api/admin/orders/${esewaOrder1._id}/refund-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ reason: 'Customer requested partial adjustment' }),
    });
    assert(reqRefundRes.status === 200, 'Pending refund request recorded');
    assert(currentTotalRevenue() === 10500, 'Pending refund request does NOT reduce revenue (still 10500)');

    // Confirmed partial refund of 1500 on 6000 eSewa order
    const partialRefRes = await fetch(`${baseUrl}/api/admin/orders/${esewaOrder1._id}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({
        amount: 1500,
        refundReference: 'REF-PARTIAL-01',
        reason: 'Missing shaker bottle',
        idempotencyKey: 'idem-ref-partial-01',
      }),
    });
    const partialRefBody = await partialRefRes.json();
    assert(partialRefRes.status === 200, 'Partial refund processed (200 OK)');
    assert(partialRefBody.data.paymentInfo.status === 'PARTIALLY_REFUNDED', 'Order payment status updated to PARTIALLY_REFUNDED');
    assert(partialRefBody.data.paymentInfo.refundAmount === 1500, 'refundAmount recorded as 1500');
    assert(partialRefBody.data.paymentInfo.transactionId === 'ESEWA-TX-9001', 'Original payment transaction reference preserved');
    assert(currentTotalRevenue() === 9000, 'Revenue decreases only by refunded amount (10500 - 1500 = 9000)');

    // Duplicate refund callback (Scenario 10)
    const dupRefundRes = await fetch(`${baseUrl}/api/admin/orders/${esewaOrder1._id}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({
        amount: 1500,
        refundReference: 'REF-PARTIAL-01',
        reason: 'Duplicate callback',
        idempotencyKey: 'idem-ref-partial-01',
      }),
    });
    const dupRefundBody = await dupRefundRes.json();
    assert(dupRefundRes.status === 200 && dupRefundBody.duplicate === true, 'Duplicate refund callback detected idempotently');
    assert(currentTotalRevenue() === 9000, 'Duplicate refund does NOT cause duplicate deduction (remains 9000)');

    // Over-refund guard
    const overRefundRes = await fetch(`${baseUrl}/api/admin/orders/${esewaOrder1._id}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ amount: 5000, idempotencyKey: 'idem-over-refund' }),
    });
    assert(overRefundRes.status === 400, 'Refund exceeding remaining balance (4500) is rejected with 400');

    // ====================================================
    // SCENARIO 7: Successful Full Refund
    // ====================================================
    console.log('\n--- Scenario 7: Successful Full Refund ---');
    const fullRefRes = await fetch(`${baseUrl}/api/admin/orders/${codOrder1._id}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({
        amount: 4500,
        refundReference: 'REF-FULL-COD-01',
        reason: 'Full product return',
        idempotencyKey: 'idem-ref-full-cod-01',
      }),
    });
    const fullRefBody = await fullRefRes.json();
    assert(fullRefRes.status === 200, 'Full refund processed (200 OK)');
    assert(fullRefBody.data.paymentInfo.status === 'REFUNDED', 'Order payment status updated to REFUNDED');
    assert(fullRefBody.data.paymentInfo.refundAmount === 4500, 'Full refund amount recorded as 4500');
    assert(currentTotalRevenue() === 4500, 'Revenue decreases by full refunded amount (9000 - 4500 = 4500)');

    // ====================================================
    // SCENARIO 11: Unpaid Cancelled Order & Unpaid Refund Rejection
    // ====================================================
    console.log('\n--- Scenario 11: Unpaid Cancelled Order & Unpaid Refund Guard ---');
    const unpaidCancelled = createMockOrder({
      orderNumber: 'NP-202612-100004',
      method: 'COD',
      status: 'PENDING',
      orderStatus: 'CANCELLED',
      grandTotal: 8000,
    });
    assert(getOrderPaidAmount(unpaidCancelled) === 0, 'Unpaid cancelled order paidAmount is 0');
    assert(getOrderRefundedAmount(unpaidCancelled) === 0, 'Unpaid cancelled order refundedAmount is 0');
    assert(getOrderNetRevenue(unpaidCancelled) === 0, 'Unpaid cancelled order net revenue is 0');
    assert(currentTotalRevenue() === 4500, 'Unpaid cancelled order leaves revenue unchanged at 4500');

    const unpaidRefundRes = await fetch(`${baseUrl}/api/admin/orders/${unpaidCancelled._id}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ amount: 1000, idempotencyKey: 'idem-unpaid-ref' }),
    });
    assert(unpaidRefundRes.status === 400, 'Attempting to refund an unpaid order is strictly rejected (400)');
    assert(currentTotalRevenue() === 4500, 'Revenue remains 4500 after rejected unpaid refund attempt');

    // Cancelling a paid order without refund does NOT deduct revenue
    const paidButCancelled = createMockOrder({
      orderNumber: 'NP-202612-100005',
      method: 'ESEWA',
      status: 'PAID',
      orderStatus: 'CANCELLED',
      grandTotal: 2000,
      paidAmount: 2000,
      paidAt: new Date(),
    });
    assert(getOrderNetRevenue(paidButCancelled) === 2000, 'Paid order cancelled without confirmed refund still reflects paid amount until refund is confirmed');
    assert(currentTotalRevenue() === 6500, 'Total revenue accurately equals 4500 + 2000 = 6500');

    // ====================================================
    // GROUP 2: Safe Historical Reconciliation Check
    // ====================================================
    console.log('\n--- Historical Payment Reconciliation Safety ---');
    const pendingCodLegacy = createMockOrder({
      orderNumber: 'NP-202501-000001',
      method: 'COD',
      status: 'PENDING',
      orderStatus: 'DELIVERED',
      grandTotal: 3000,
    });
    const legacyPaid = createMockOrder({
      orderNumber: 'NP-202501-000002',
      method: 'ESEWA',
      status: 'PAID',
      orderStatus: 'DELIVERED',
      grandTotal: 5000,
      transactionId: 'LEGACY-TX-002',
      paidAmount: 0, // missing new field
    });

    const recResult = await revenueService.reconcileHistoricalPayments();
    assert(
      ordersStore.find((o) => o._id === pendingCodLegacy._id).paymentInfo.status === 'PENDING',
      'Historical reconciliation does NOT blindly mark PENDING COD order as PAID'
    );
    assert(
      ordersStore.find((o) => o._id === legacyPaid._id).paymentInfo.paidAmount === 5000,
      'Historical reconciliation backfills paidAmount for already-PAID order'
    );
    assert(recResult.reconciledCount >= 1, 'Reconciliation reports reconciled count accurately');

    // ====================================================
    // GROUP 3: Admin Manual Payment Status Transitions
    // ====================================================
    console.log('\n--- Admin Manual Payment Status Management & Transitions ---');

    const baselineRev = currentTotalRevenue();
    const manualOrder = createMockOrder({
      orderNumber: 'NP-202612-200001',
      method: 'COD',
      status: 'PENDING',
      orderStatus: 'CONFIRMED',
      grandTotal: 3500,
    });

    // Customer blocked from manual payment status API
    const custManualRes = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({ paymentStatus: 'PAID' }),
    });
    assert(custManualRes.status === 403, 'Customer blocked from PATCH /api/admin/orders/:id/payment-status (403)');

    // Invalid payment status rejected
    const badStatusRes = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'INVALID_STATUS' }),
    });
    assert(badStatusRes.status === 400, 'Invalid payment status rejected with 400');

    // Pending -> Failed (no revenue change)
    const pToF = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'FAILED', note: 'Rider unreachable' }),
    });
    const pToFBody = await pToF.json();
    assert(pToF.status === 200 && pToFBody.data.paymentInfo.status === 'FAILED', 'Pending -> Failed succeeded');
    assert(currentTotalRevenue() === baselineRev, 'Pending -> Failed causes no revenue change');
    assert(String(pToFBody.data.paymentInfo.paymentStatusUpdatedBy) === adminId, 'Records admin ID on status update');
    assert(Boolean(pToFBody.data.paymentInfo.paymentStatusUpdatedAt), 'Records paymentStatusUpdatedAt timestamp');

    // Failed -> Pending (no revenue change)
    const fToP = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PENDING', note: 'Reattempt scheduled' }),
    });
    assert(fToP.status === 200 && (await fToP.json()).data.paymentInfo.status === 'PENDING', 'Failed -> Pending succeeded');
    assert(currentTotalRevenue() === baselineRev, 'Failed -> Pending causes no revenue change');

    // Pending -> Paid (increases revenue by 3500)
    const pToPaid = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PAID', note: 'Cash collected' }),
    });
    assert(pToPaid.status === 200 && (await pToPaid.json()).data.paymentInfo.status === 'PAID', 'Pending -> Paid succeeded');
    assert(currentTotalRevenue() === baselineRev + 3500, 'Pending -> Paid increases revenue by 3500');

    // Repeated Paid -> Paid (no duplicate revenue)
    const paidToPaid = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PAID' }),
    });
    const paidToPaidBody = await paidToPaid.json();
    assert(paidToPaid.status === 200 && paidToPaidBody.unchanged === true, 'Repeated Paid -> Paid is idempotent');
    assert(currentTotalRevenue() === baselineRev + 3500, 'Repeated Paid -> Paid does not duplicate revenue');

    // Paid -> Pending (reverses previously recognized revenue)
    const paidToP = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PENDING', note: 'Marked pending due to audit' }),
    });
    assert(paidToP.status === 200 && (await paidToP.json()).data.paymentInfo.status === 'PENDING', 'Paid -> Pending succeeded');
    assert(currentTotalRevenue() === baselineRev, 'Paid -> Pending reverses recognized revenue back to baseline');

    // Pending -> Paid again (revenue increases by 1x 3500, NOT 2x 7000!)
    const pToPaid2 = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PAID', note: 'Re-confirmed payment' }),
    });
    assert(pToPaid2.status === 200, 'Pending -> Paid after reversal succeeded');
    assert(currentTotalRevenue() === baselineRev + 3500, 'Re-marking Paid adds 1x grandTotal (never 2x)');

    // Paid -> Failed (reverses previously recognized revenue)
    const paidToF = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'FAILED', note: 'Bounced instrument' }),
    });
    assert(paidToF.status === 200 && (await paidToF.json()).data.paymentInfo.status === 'FAILED', 'Paid -> Failed succeeded');
    assert(currentTotalRevenue() === baselineRev, 'Paid -> Failed reverses recognized revenue');

    // Failed -> Paid (increases revenue by 3500)
    const fToPaid = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PAID', note: 'Settled after retry' }),
    });
    assert(fToPaid.status === 200 && (await fToPaid.json()).data.paymentInfo.status === 'PAID', 'Failed -> Paid succeeded');
    assert(currentTotalRevenue() === baselineRev + 3500, 'Failed -> Paid increases revenue by 3500');

    // Paid -> Refunded requires confirmRefundCompleted === true
    const unconfirmedRefundRes = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'REFUNDED' }),
    });
    assert(unconfirmedRefundRes.status === 400, 'Paid -> Refunded rejected without explicit confirmRefundCompleted=true');
    assert(currentTotalRevenue() === baselineRev + 3500, 'Revenue unchanged when unconfirmed refund rejected');

    // Confirmed Paid -> Refunded
    const paidToRef = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({
        paymentStatus: 'REFUNDED',
        confirmRefundCompleted: true,
        refundReference: 'MANUAL-REF-2001',
        note: 'Completed full refund',
      }),
    });
    const paidToRefBody = await paidToRef.json();
    assert(paidToRef.status === 200 && paidToRefBody.data.paymentInfo.status === 'REFUNDED', 'Confirmed Paid -> Refunded succeeded');
    assert(currentTotalRevenue() === baselineRev, 'Paid -> Refunded decreases revenue by refunded amount');
    assert(paidToRefBody.data.paymentInfo.transactions.length >= 4, 'Preserves complete historical transaction ledger');

    // Repeated Refunded -> Refunded (no duplicate deduction)
    const refToRef = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'REFUNDED', confirmRefundCompleted: true }),
    });
    assert(refToRef.status === 200 && (await refToRef.json()).unchanged === true, 'Repeated Refunded -> Refunded is idempotent');
    assert(currentTotalRevenue() === baselineRev, 'Repeated Refunded -> Refunded does not deduct revenue twice');

    // Refunded -> Paid rejected without verified new payment or refund reversal
    const unverifiedRestore = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({ paymentStatus: 'PAID' }),
    });
    assert(unverifiedRestore.status === 400, 'Refunded -> Paid rejected without verified new payment or refund reversal');
    assert(currentTotalRevenue() === baselineRev, 'Revenue stays unchanged when unverified restoration is rejected');

    // Refunded -> Paid succeeds with verified refund reversal reference
    const verifiedRestore = await fetch(`${baseUrl}/api/admin/orders/${manualOrder._id}/payment-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${adminToken}` },
      body: JSON.stringify({
        paymentStatus: 'PAID',
        verificationType: 'REFUND_REVERSAL',
        verificationReference: 'REV-BANK-9988',
        note: 'Bank reversed refund per customer request',
      }),
    });
    const verifiedRestoreBody = await verifiedRestore.json();
    assert(verifiedRestore.status === 200 && verifiedRestoreBody.data.paymentInfo.status === 'PAID', 'Refunded -> Paid succeeds with verified reversal reference');
    assert(currentTotalRevenue() === baselineRev + 3500, 'Verified Refunded -> Paid restores revenue to +3500');

    // ====================================================
    // GROUP 4: Order Number Generation, Email & Tracking Lookup
    // ====================================================
    console.log('\n--- Order Number Format, Email & Tracking Lookup ---');

    const generatedNum = orderService.generateOrderNumber();
    assert(/^NP-\d{6}-\d{6}$/.test(generatedNum) && !generatedNum.startsWith('#'), `Generated order number '${generatedNum}' has no # prefix`);

    let capturedEmail = null;
    const origSendMail = emailService.sendMail;
    emailService.sendMail = async (opts) => {
      capturedEmail = opts;
      return { success: true };
    };
    await emailService.sendOrderConfirmation({
      order: {
        orderNumber: 'NP-202612-101951',
        pricing: { grandTotal: 4500 },
        paymentInfo: { method: 'COD' },
        shippingAddress: { streetAddress: 'Baneshwor', municipality: 'Kathmandu', district: 'Kathmandu', province: 'Bagmati' },
      },
      user: { name: 'Aarav', email: 'aarav@example.com' },
    });
    emailService.sendMail = origSendMail;

    assert(Boolean(capturedEmail), 'Order confirmation email generated');
    assert(!capturedEmail.subject.includes('#NP-202612-101951') && capturedEmail.subject.includes('NP-202612-101951'), 'Email subject displays NP-202612-101951 without #');
    assert(!capturedEmail.text.includes('#NP-202612-101951') && capturedEmail.text.includes('NP-202612-101951'), 'Email plain text displays NP-202612-101951 without #');
    assert(!capturedEmail.html.includes('#NP-202612-101951') && capturedEmail.html.includes('NP-202612-101951'), 'Email HTML displays NP-202612-101951 without #');

    const trackTarget = createMockOrder({
      orderNumber: 'NP-202612-101951',
      method: 'COD',
      status: 'PENDING',
      orderStatus: 'CONFIRMED',
      grandTotal: 4500,
    });
    trackTarget.shippingAddress = {
      fullName: 'Aarav Shrestha',
      phone: '9801122334',
      province: 'Bagmati',
      district: 'Kathmandu',
      municipality: 'Kathmandu',
      ward: '10',
      streetAddress: 'Baneshwor',
    };

    const legacyHashOrder = createMockOrder({
      orderNumber: '#NP-202501-888888',
      method: 'COD',
      status: 'PAID',
      orderStatus: 'DELIVERED',
      grandTotal: 3200,
    });
    legacyHashOrder.shippingAddress = {
      fullName: 'Sita Gurung',
      phone: '9805566778',
      province: 'Gandaki',
      district: 'Kaski',
      municipality: 'Pokhara',
      ward: '5',
      streetAddress: 'Lakeside',
    };

    const trackExactRes = await fetch(`${baseUrl}/api/orders/track?orderNumber=NP-202612-101951&phone=9801122334`);
    const trackExactBody = await trackExactRes.json();
    assert(trackExactRes.status === 200 && trackExactBody.data.orderNumber === 'NP-202612-101951', 'Track order finds exact NP-202612-101951 without #');

    const trackLowerRes = await fetch(`${baseUrl}/api/orders/track?orderNumber=np-202612-101951&phone=9801122334`);
    const trackLowerBody = await trackLowerRes.json();
    assert(trackLowerRes.status === 200 && trackLowerBody.data.orderNumber === 'NP-202612-101951', 'Track order normalizes lowercase np-202612-101951');

    const trackLegacyRes = await fetch(`${baseUrl}/api/orders/track?orderNumber=NP-202501-888888&phone=9805566778`);
    const trackLegacyBody = await trackLegacyRes.json();
    assert(trackLegacyRes.status === 200 && trackLegacyBody.data.orderNumber === 'NP-202501-888888', 'Track order finds legacy #NP- record without mutating DB and returns display without #');
    assert(legacyHashOrder.orderNumber === '#NP-202501-888888', 'Legacy MongoDB orderNumber record remains unmodified');
  } finally {
    User.findById = origUserFindById;
    Order.findById = origOrderFindById;
    Order.findOne = origOrderFindOne;
    Order.find = origOrderFind;
    Order.findOneAndUpdate = origOrderFindOneAndUpdate;
    paymentService.verifyEsewaTransaction = origVerifyEsewaTx;
    await new Promise((resolve) => server.close(resolve));
  }

  console.log('\n====================================================');
  console.log(`Payment & Revenue Test Summary: ${passedTests} / ${totalTests} Passed`);
  console.log('====================================================');
}

runTests().catch((err) => {
  console.error('Fatal payment revenue test error:', err);
  process.exit(1);
});
