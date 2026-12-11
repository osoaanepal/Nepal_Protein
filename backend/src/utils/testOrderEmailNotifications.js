import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { ENV } from '../config/env.js';
import { Order } from '../models/Order.js';
import { User } from '../models/User.js';
import { authService } from '../services/auth.service.js';
import { emailService } from '../services/email.service.js';
import { orderService } from '../services/order.service.js';
import { paymentService } from '../services/payment.service.js';
import orderRoutes from '../routes/order.routes.js';
import paymentRoutes from '../routes/payment.routes.js';
import { notFound, errorHandler } from '../middleware/error.middleware.js';

console.log('====================================================');
console.log('Nepal Protein Email Templates & Admin Order Alerts');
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
  const savedAdminEmail = process.env.ADMIN_EMAIL;
  const savedEnvConfigAdminEmail = ENV.ADMIN.EMAIL;
  const origSendMail = emailService.sendMail;
  const origCreateOrder = orderService.createOrder;
  const origVerifyEsewa = paymentService.verifyEsewaTransaction;
  const origUserFindById = User.findById;
  const origOrderFindById = Order.findById;
  const origOrderFindOne = Order.findOne;
  const origOrderFindOneAndUpdate = Order.findOneAndUpdate;

  const sentEmails = [];
  emailService.sendMail = async (opts) => {
    sentEmails.push(opts);
    return { success: true, messageId: `mock-${sentEmails.length}` };
  };

  const customerId = new mongoose.Types.ObjectId().toString();
  const mockCustomer = {
    _id: customerId,
    name: 'Aarav Sharma',
    email: 'aarav@example.com',
    phone: '+977-9811112222',
    role: 'customer',
    isActive: true,
    emailVerified: true,
    changedPasswordAfter: () => false,
  };

  const ordersStore = [];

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
      lean() { return q; },
      exec: async () => resolver(),
      then: (res, rej) => Promise.resolve(resolver()).then(res, rej),
    };
    return q;
  };

  User.findById = (id) => wrapQuery(() => (String(id) === customerId ? mockCustomer : null));
  Order.findById = (id) => wrapQuery(() => attachSave(ordersStore.find((o) => String(o._id) === String(id))));
  Order.findOne = (query) => wrapQuery(() => attachSave(ordersStore.find((o) => matchQuery(o, query))));
  Order.findOneAndUpdate = (query, update) =>
    wrapQuery(() => {
      const idx = ordersStore.findIndex((o) => matchQuery(o, query));
      if (idx === -1) return null;
      const updated = applyUpdate(ordersStore[idx], update);
      ordersStore[idx] = updated;
      return attachSave(updated);
    });

  const sampleShipping = {
    fullName: 'Aarav Sharma',
    phone: '9811112222',
    province: 'Bagmati',
    district: 'Kathmandu',
    municipality: 'Kathmandu Metropolitan',
    ward: '10',
    streetAddress: 'New Baneshwor Chowk',
    landmark: 'Opposite BICC Hall',
  };

  orderService.createOrder = async ({ paymentMethod }) => {
    const numSuffix = ordersStore.length + 101951;
    const doc = {
      _id: new mongoose.Types.ObjectId().toString(),
      orderNumber: `NP-202612-${numSuffix}`,
      customer: customerId,
      items: [
        {
          product: new mongoose.Types.ObjectId().toString(),
          name: 'Gold Standard Whey Protein',
          variantName: 'Double Rich Chocolate 5lbs',
          sku: 'NP-WHEY-5LB',
          price: 11500,
          quantity: 1,
          subtotal: 11500,
        },
        {
          product: new mongoose.Types.ObjectId().toString(),
          name: 'Creatine Monohydrate',
          variantName: 'Unflavored 300g',
          sku: 'NP-CRE-300',
          price: 2500,
          quantity: 2,
          subtotal: 5000,
        },
      ],
      pricing: {
        itemsSubtotal: 16500,
        couponDiscount: 500,
        deliveryFee: 150,
        grandTotal: 16150,
      },
      couponApplied: { code: 'FIT500', discountType: 'fixed', discountValue: 500 },
      shippingAddress: { ...sampleShipping },
      paymentInfo: {
        method: paymentMethod,
        status: 'PENDING',
        transactionUuid: paymentMethod === 'ESEWA' ? `NP-202612-${numSuffix}-17000000` : '',
        transactions: [],
      },
      orderStatus: 'PENDING',
      orderTimeline: [],
      customerNote: 'Please call before arrival <script>alert(1)</script>',
      notifications: {
        customerOrderConfirmationSentAt: null,
        adminNewOrderSentAt: null,
      },
      createdAt: new Date('2026-12-11T05:30:00.000Z'),
    };
    ordersStore.push(doc);
    return doc;
  };

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/orders', orderRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use(notFound);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const customerToken = authService.generateToken(mockCustomer);

  try {
    // ====================================================
    // 1. Verify Business Location Across All Email Templates
    // ====================================================
    console.log('\n--- 1. Email Footer Location Validation (Birgunj, Nepal) ---');
    process.env.ADMIN_EMAIL = 'admin-alerts@nepalprotein.com';
    const year = new Date().getFullYear();
    const expectedFooter = `© ${year} Nepal Protein. All rights reserved. Birgunj, Nepal.`;

    await emailService.sendVerificationOtp({ email: 'user@example.com', name: 'Test User', otp: '123456' });
    const verifyEmail = sentEmails.pop();
    assert(verifyEmail.html.includes(expectedFooter), 'Verification OTP email footer shows Birgunj, Nepal');
    assert(!verifyEmail.html.includes('Kathmandu, Nepal'), 'Verification OTP email does not contain Kathmandu, Nepal');

    await emailService.sendPasswordResetOtp({ email: 'user@example.com', name: 'Test User', otp: '654321' });
    const resetEmail = sentEmails.pop();
    assert(resetEmail.html.includes(expectedFooter), 'Password reset email footer shows Birgunj, Nepal');
    assert(!resetEmail.html.includes('Kathmandu, Nepal'), 'Password reset email does not contain Kathmandu, Nepal');

    await emailService.sendContactNotification({
      name: 'Visitor',
      email: 'visitor@example.com',
      subject: 'Hello',
      message: 'Test inquiry',
      toEmail: 'admin-alerts@nepalprotein.com',
    });
    const contactEmail = sentEmails.pop();
    assert(contactEmail.html.includes(expectedFooter), 'Contact notification email footer shows Birgunj, Nepal');

    // Verify customer shipping address in Kathmandu stays Kathmandu while business footer is Birgunj
    const sampleOrder = {
      _id: new mongoose.Types.ObjectId().toString(),
      orderNumber: 'NP-202612-777001',
      items: [{ name: 'Whey Isolate', price: 9000, quantity: 1, subtotal: 9000 }],
      pricing: { itemsSubtotal: 9000, couponDiscount: 0, deliveryFee: 100, grandTotal: 9100 },
      shippingAddress: { ...sampleShipping },
      paymentInfo: { method: 'COD', status: 'PENDING' },
      createdAt: new Date(),
    };
    await emailService.sendOrderConfirmation({ order: sampleOrder, user: mockCustomer });
    const custConfEmail = sentEmails.pop();
    assert(custConfEmail.html.includes(expectedFooter), 'Customer order confirmation footer displays Birgunj, Nepal');
    assert(
      custConfEmail.html.includes('New Baneshwor Chowk, Kathmandu Metropolitan, Kathmandu, Bagmati'),
      'Customer shipping address in Kathmandu remains unchanged'
    );

    // ====================================================
    // 2. ADMIN_EMAIL Requirement & Missing Env Safety
    // ====================================================
    console.log('\n--- 2. ADMIN_EMAIL Configuration & Template Content ---');
    sentEmails.length = 0;
    delete process.env.ADMIN_EMAIL;
    ENV.ADMIN.EMAIL = '';
    const skippedRes = await emailService.sendAdminNewOrderNotification({ order: sampleOrder, user: mockCustomer });
    assert(skippedRes.skipped === true && sentEmails.length === 0, 'Skips admin order email gracefully when ADMIN_EMAIL is unset');

    process.env.ADMIN_EMAIL = 'admin-alerts@nepalprotein.com';
    ENV.ADMIN.EMAIL = 'admin-alerts@nepalprotein.com';
    sentEmails.length = 0;

    // ====================================================
    // 3. COD Order End-to-End Notifications
    // ====================================================
    console.log('\n--- 3. COD Order Customer + Admin Notifications ---');
    const codRes = await fetch(`${baseUrl}/api/orders/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({
        items: [{ productId: '1', quantity: 1 }],
        shippingAddress: sampleShipping,
        paymentMethod: 'COD',
      }),
    });
    assert(codRes.status === 201, 'COD order checkout returns 201 Created');

    // Allow microtasks/async dispatch to finish
    await new Promise((r) => setTimeout(r, 30));

    const codCustomerEmail = sentEmails.find((e) => e.to === mockCustomer.email);
    const codAdminEmail = sentEmails.find((e) => e.to === 'admin-alerts@nepalprotein.com');
    assert(Boolean(codCustomerEmail), 'COD order sends confirmation email to customer');
    assert(Boolean(codAdminEmail), 'COD order sends notification email to ADMIN_EMAIL');
    assert(sentEmails.length === 2, 'Exactly 2 emails dispatched for COD order (1 customer + 1 admin)');

    // Verify all required fields in Admin email
    assert(codAdminEmail.html.includes('New Order Received'), 'Admin email contains New Order Received heading');
    assert(codAdminEmail.html.includes('NP-202612-'), 'Admin email contains order number without #');
    assert(codAdminEmail.html.includes('Aarav Sharma'), 'Admin email contains customer name');
    assert(codAdminEmail.html.includes('aarav@example.com'), 'Admin email contains customer email');
    assert(codAdminEmail.html.includes('9811112222'), 'Admin email contains customer phone');
    assert(
      codAdminEmail.html.includes('New Baneshwor Chowk, Ward 10, Kathmandu Metropolitan, Kathmandu, Bagmati') &&
        codAdminEmail.html.includes('Opposite BICC Hall'),
      'Admin email contains complete delivery address and preserves customer district'
    );
    assert(
      codAdminEmail.html.includes('Gold Standard Whey Protein') && codAdminEmail.html.includes('Creatine Monohydrate'),
      'Admin email lists ordered product names'
    );
    assert(codAdminEmail.html.includes('>2<') && codAdminEmail.html.includes('Rs. 11,500') && codAdminEmail.html.includes('Rs. 2,500'), 'Admin email shows quantities and individual unit prices');
    assert(codAdminEmail.html.includes('16,500'), 'Admin email shows subtotal');
    assert(codAdminEmail.html.includes('150'), 'Admin email shows delivery charge');
    assert(codAdminEmail.html.includes('16,150'), 'Admin email shows grand total');
    assert(codAdminEmail.html.includes('COD'), 'Admin email shows payment method COD');
    assert(codAdminEmail.html.includes('PENDING'), 'Admin email shows payment status PENDING');
    assert(codAdminEmail.html.includes('NPT'), 'Admin email shows formatted order date');
    assert(codAdminEmail.html.includes('/admin/orders/'), 'Admin email includes button linking to /admin/orders/:id');
    assert(!codAdminEmail.html.includes('<script>alert(1)</script>'), 'Admin email escapes HTML/XSS in customer note');
    assert(codAdminEmail.html.includes(expectedFooter), 'Admin email footer shows Birgunj, Nepal');

    // Duplicate guard check on COD order
    sentEmails.length = 0;
    const codOrder = ordersStore[0];
    await orderService.dispatchOrderNotifications({ order: codOrder, user: mockCustomer });
    assert(sentEmails.length === 0, 'Repeated dispatchOrderNotifications call does NOT send duplicate customer/admin emails');

    // ====================================================
    // 4. eSewa Order Verification Flow + Duplicate Callback
    // ====================================================
    console.log('\n--- 4. eSewa Order Payment Verification Notifications ---');
    sentEmails.length = 0;
    const esewaInitRes = await fetch(`${baseUrl}/api/orders/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({
        items: [{ productId: '1', quantity: 1 }],
        shippingAddress: sampleShipping,
        paymentMethod: 'ESEWA',
      }),
    });
    assert(esewaInitRes.status === 201, 'eSewa checkout returns 201 Created');
    await new Promise((r) => setTimeout(r, 20));
    assert(sentEmails.length === 0, 'Unpaid eSewa order creation does not prematurely send confirmation emails');

    const esewaOrder = ordersStore[1];
    paymentService.verifyEsewaTransaction = async () => ({
      isVerified: true,
      transactionId: 'ESEWA-TX-EMAIL-01',
      transactionUuid: esewaOrder.paymentInfo.transactionUuid,
      totalAmount: esewaOrder.pricing.grandTotal,
    });

    const verifyRes = await fetch(`${baseUrl}/api/payments/esewa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'valid-esewa-data' }),
    });
    assert(verifyRes.status === 200, 'eSewa payment verification succeeds with 200 OK');
    await new Promise((r) => setTimeout(r, 30));

    const esewaCustEmail = sentEmails.find((e) => e.to === mockCustomer.email);
    const esewaAdminEmail = sentEmails.find((e) => e.to === 'admin-alerts@nepalprotein.com');
    assert(Boolean(esewaCustEmail), 'Verified eSewa order sends confirmation email to customer');
    assert(Boolean(esewaAdminEmail), 'Verified eSewa order sends notification email to admin');
    assert(sentEmails.length === 2, 'Exactly 2 emails dispatched after eSewa verification');
    assert(esewaAdminEmail.html.includes('eSewa') && esewaAdminEmail.html.includes('PAID'), 'eSewa admin email displays eSewa method and PAID status');

    // Duplicate eSewa verification callback must NOT resend emails
    sentEmails.length = 0;
    const verifyDupRes = await fetch(`${baseUrl}/api/payments/esewa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'valid-esewa-data' }),
    });
    assert(verifyDupRes.status === 200, 'Duplicate eSewa callback returns idempotent 200 OK');
    await new Promise((r) => setTimeout(r, 20));
    assert(sentEmails.length === 0, 'Duplicate eSewa callback does NOT resend customer or admin emails');

    // ====================================================
    // 4b. Switch Unpaid eSewa Order to COD
    // ====================================================
    console.log('\n--- 4b. Switch eSewa to COD Notifications & Deduplication ---');
    sentEmails.length = 0;
    const pendingEsewaRes = await fetch(`${baseUrl}/api/orders/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({
        items: [{ productId: '1', quantity: 1 }],
        shippingAddress: sampleShipping,
        paymentMethod: 'ESEWA',
      }),
    });
    const pendingEsewaBody = await pendingEsewaRes.json();
    const pendingOrderId = pendingEsewaBody.data.order._id;

    const switchCodRes = await fetch(`${baseUrl}/api/payments/switch-to-cod`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({ orderId: pendingOrderId }),
    });
    assert(switchCodRes.status === 200, 'Switch to COD returns 200 OK');
    await new Promise((r) => setTimeout(r, 30));
    assert(sentEmails.length === 2, 'Switch to COD sends both customer and admin notifications (2 emails)');

    sentEmails.length = 0;
    const switchedOrder = ordersStore.find((o) => o._id === pendingOrderId);
    await orderService.dispatchOrderNotifications({ order: switchedOrder, user: mockCustomer });
    assert(sentEmails.length === 0, 'Repeat dispatch after switch-to-cod does not duplicate notifications');

    // ====================================================
    // 5. Email Failure Must Not Fail Order Creation
    // ====================================================
    console.log('\n--- 5. Resilience When Email Service Throws ---');
    emailService.sendMail = async () => {
      throw new Error('Simulated SMTP outage');
    };
    const failSafeOrderRes = await fetch(`${baseUrl}/api/orders/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `token=${customerToken}` },
      body: JSON.stringify({
        items: [{ productId: '1', quantity: 1 }],
        shippingAddress: sampleShipping,
        paymentMethod: 'COD',
      }),
    });
    assert(failSafeOrderRes.status === 201, 'Order creation still succeeds (201 Created) even if email dispatch throws');
  } finally {
    if (savedAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = savedAdminEmail;
    ENV.ADMIN.EMAIL = savedEnvConfigAdminEmail;

    emailService.sendMail = origSendMail;
    orderService.createOrder = origCreateOrder;
    paymentService.verifyEsewaTransaction = origVerifyEsewa;
    User.findById = origUserFindById;
    Order.findById = origOrderFindById;
    Order.findOne = origOrderFindOne;
    Order.findOneAndUpdate = origOrderFindOneAndUpdate;
    await new Promise((resolve) => server.close(resolve));
  }

  console.log('====================================================');
  console.log(`Summary: ${passedTests} / ${totalTests} tests passed successfully.`);
  console.log('====================================================');

  if (passedTests !== totalTests) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
