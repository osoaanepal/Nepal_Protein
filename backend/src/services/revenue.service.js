import mongoose from 'mongoose';
import { Order } from '../models/Order.js';
import { User } from '../models/User.js';
import { Product } from '../models/Product.js';

export const PAYMENT_STATUSES = [
  'PENDING',
  'PAID',
  'FAILED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

export const REVENUE_ELIGIBLE_PAYMENT_STATUSES = [
  'PAID',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

const roundCurrency = (value) => Math.round((Number(value) || 0) * 100) / 100;

const createHttpError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/**
 * Pure helper: get verified paid amount for a single order.
 * Pending, Failed, and unpaid Cancelled orders always contribute 0.
 */
export const getOrderPaidAmount = (order) => {
  if (!order) return 0;
  const status = order.paymentInfo?.status;
  if (!REVENUE_ELIGIBLE_PAYMENT_STATUSES.includes(status)) {
    return 0;
  }

  const explicitPaid = Number(order.paymentInfo?.paidAmount);
  if (!isNaN(explicitPaid) && explicitPaid > 0) {
    return roundCurrency(explicitPaid);
  }

  // Backward-compatible fallback for historical orders already marked PAID/REFUNDED
  return roundCurrency(order.pricing?.grandTotal || 0);
};

/**
 * Pure helper: get confirmed refunded amount for a single order.
 * Unpaid orders and pending/requested refunds never deduct from revenue.
 */
export const getOrderRefundedAmount = (order) => {
  if (!order) return 0;
  const status = order.paymentInfo?.status;
  if (!['PARTIALLY_REFUNDED', 'REFUNDED'].includes(status)) {
    return 0;
  }

  const paid = getOrderPaidAmount(order);
  if (paid <= 0) return 0;

  const explicitRefund = Number(order.paymentInfo?.refundAmount);
  if (!isNaN(explicitRefund) && explicitRefund > 0) {
    return Math.min(paid, roundCurrency(explicitRefund));
  }

  // Backward-compatible fallback for historical REFUNDED orders without explicit refundAmount
  if (status === 'REFUNDED') {
    return paid;
  }

  return 0;
};

/**
 * Pure helper: Net Revenue = Successfully Paid Amount - Successfully Refunded Amount
 */
export const getOrderNetRevenue = (order) => {
  const paid = getOrderPaidAmount(order);
  const refunded = getOrderRefundedAmount(order);
  return roundCurrency(Math.max(0, paid - refunded));
};

/**
 * Calculate comprehensive revenue metrics from an array of order documents
 */
export const calculateRevenueSummaryFromOrders = (orders = []) => {
  let grossPaidAmount = 0;
  let totalRefundedAmount = 0;
  let pendingPaymentAmount = 0;
  let paidOrdersCount = 0;
  let partiallyRefundedOrdersCount = 0;
  let refundedOrdersCount = 0;
  let pendingPaymentCount = 0;
  let failedPaymentCount = 0;

  for (const order of orders) {
    const status = order?.paymentInfo?.status || 'PENDING';
    const paid = getOrderPaidAmount(order);
    const refunded = getOrderRefundedAmount(order);

    grossPaidAmount += paid;
    totalRefundedAmount += refunded;

    if (status === 'PAID') {
      paidOrdersCount += 1;
    } else if (status === 'PARTIALLY_REFUNDED') {
      partiallyRefundedOrdersCount += 1;
    } else if (status === 'REFUNDED') {
      refundedOrdersCount += 1;
    } else if (status === 'FAILED') {
      failedPaymentCount += 1;
    } else if (status === 'PENDING') {
      pendingPaymentCount += 1;
      if (order?.orderStatus !== 'CANCELLED') {
        pendingPaymentAmount += Number(order?.pricing?.grandTotal || 0);
      }
    }
  }

  const totalRevenue = roundCurrency(Math.max(0, grossPaidAmount - totalRefundedAmount));

  return {
    totalRevenue,
    grossPaidAmount: roundCurrency(grossPaidAmount),
    totalRefundedAmount: roundCurrency(totalRefundedAmount),
    pendingPaymentAmount: roundCurrency(pendingPaymentAmount),
    paidOrdersCount,
    partiallyRefundedOrdersCount,
    refundedOrdersCount,
    pendingPaymentCount,
    failedPaymentCount,
  };
};

/**
 * Shared MongoDB aggregation stage computing verified paid, refunded, and net revenue per order
 */
export const buildRevenueFieldsStage = () => {
  const effectivePaidExpr = {
    $cond: [
      { $in: ['$paymentInfo.status', REVENUE_ELIGIBLE_PAYMENT_STATUSES] },
      {
        $cond: [
          { $gt: [{ $ifNull: ['$paymentInfo.paidAmount', 0] }, 0] },
          '$paymentInfo.paidAmount',
          { $ifNull: ['$pricing.grandTotal', 0] },
        ],
      },
      0,
    ],
  };

  const rawRefundExpr = {
    $cond: [
      { $in: ['$paymentInfo.status', ['PARTIALLY_REFUNDED', 'REFUNDED']] },
      {
        $cond: [
          { $gt: [{ $ifNull: ['$paymentInfo.refundAmount', 0] }, 0] },
          '$paymentInfo.refundAmount',
          {
            $cond: [
              { $eq: ['$paymentInfo.status', 'REFUNDED'] },
              effectivePaidExpr,
              0,
            ],
          },
        ],
      },
      0,
    ],
  };

  return {
    $addFields: {
      _effectivePaid: effectivePaidExpr,
      _effectiveRefunded: {
        $min: [effectivePaidExpr, rawRefundExpr],
      },
      _effectivePaidDate: {
        $ifNull: ['$paymentInfo.paidAt', '$createdAt'],
      },
    },
  };
};

export const revenueService = {
  /**
   * Compute full payment-based dashboard analytics using MongoDB aggregations
   */
  getDashboardRevenueAnalytics: async () => {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [
      totalOrders,
      pendingOrders,
      deliveredOrders,
      totalCustomers,
      totalProducts,
      lowStockProducts,
      revenueResult,
      pendingPaymentResult,
      ordersByStatus,
      paymentStatusAgg,
      recentOrders,
      revenueTrends,
    ] = await Promise.all([
      Order.countDocuments(),
      Order.countDocuments({ orderStatus: 'PENDING' }),
      Order.countDocuments({ orderStatus: 'DELIVERED' }),
      User.countDocuments({ role: 'customer' }),
      Product.countDocuments({ status: 'published' }),
      Product.countDocuments({
        status: 'published',
        $expr: { $lte: ['$stock', '$lowStockThreshold'] },
      }),
      // Net Revenue = Verified Paid Amount - Confirmed Refunded Amount
      Order.aggregate([
        { $match: { 'paymentInfo.status': { $in: REVENUE_ELIGIBLE_PAYMENT_STATUSES } } },
        buildRevenueFieldsStage(),
        {
          $group: {
            _id: null,
            grossPaidAmount: { $sum: '$_effectivePaid' },
            totalRefundedAmount: { $sum: '$_effectiveRefunded' },
            totalRevenue: {
              $sum: { $max: [0, { $subtract: ['$_effectivePaid', '$_effectiveRefunded'] }] },
            },
          },
        },
      ]),
      // Pending collection amount (non-cancelled pending orders)
      Order.aggregate([
        {
          $match: {
            'paymentInfo.status': 'PENDING',
            orderStatus: { $ne: 'CANCELLED' },
          },
        },
        {
          $group: {
            _id: null,
            pendingPaymentAmount: { $sum: '$pricing.grandTotal' },
            pendingPaymentCount: { $sum: 1 },
          },
        },
      ]),
      // Fulfillment status breakdown
      Order.aggregate([
        { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
      ]),
      // Payment status breakdown
      Order.aggregate([
        buildRevenueFieldsStage(),
        {
          $group: {
            _id: '$paymentInfo.status',
            count: { $sum: 1 },
            amount: {
              $sum: {
                $cond: [
                  { $in: ['$paymentInfo.status', REVENUE_ELIGIBLE_PAYMENT_STATUSES] },
                  { $max: [0, { $subtract: ['$_effectivePaid', '$_effectiveRefunded'] }] },
                  '$pricing.grandTotal',
                ],
              },
            },
          },
        },
      ]),
      // 5 most recent orders
      Order.find()
        .populate('customer', 'name email phone')
        .sort({ createdAt: -1 })
        .limit(5),
      // 30-day payment-based daily revenue trend
      Order.aggregate([
        {
          $match: {
            'paymentInfo.status': { $in: REVENUE_ELIGIBLE_PAYMENT_STATUSES },
          },
        },
        buildRevenueFieldsStage(),
        {
          $match: {
            _effectivePaidDate: { $gte: thirtyDaysAgo },
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$_effectivePaidDate' } },
            dailyRevenue: {
              $sum: { $max: [0, { $subtract: ['$_effectivePaid', '$_effectiveRefunded'] }] },
            },
            grossPaid: { $sum: '$_effectivePaid' },
            refunded: { $sum: '$_effectiveRefunded' },
            ordersCount: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const revDoc = revenueResult[0] || {};
    const grossPaidAmount = roundCurrency(revDoc.grossPaidAmount || 0);
    const totalRefundedAmount = roundCurrency(revDoc.totalRefundedAmount || 0);
    const totalRevenue = roundCurrency(Math.max(0, revDoc.totalRevenue ?? (grossPaidAmount - totalRefundedAmount)));
    const pendingPaymentAmount = roundCurrency(pendingPaymentResult[0]?.pendingPaymentAmount || 0);
    const pendingPaymentCount = pendingPaymentResult[0]?.pendingPaymentCount || 0;

    const paymentStatusBreakdown = paymentStatusAgg.reduce((acc, item) => {
      const key = item._id || 'PENDING';
      acc[key] = {
        count: item.count,
        amount: roundCurrency(item.amount || 0),
      };
      return acc;
    }, {});

    return {
      summary: {
        totalRevenue,
        grossPaidAmount,
        totalRefundedAmount,
        pendingPaymentAmount,
        pendingPaymentCount,
        totalOrders,
        pendingOrders,
        deliveredOrders,
        totalCustomers,
        totalProducts,
        lowStockProducts,
      },
      ordersByStatus: ordersByStatus.reduce((acc, curr) => {
        acc[curr._id] = curr.count;
        return acc;
      }, {}),
      paymentStatusBreakdown,
      revenueTrends,
      recentOrders,
    };
  },

  /**
   * Compute customer order count and verified net spend (paid - refunded)
   */
  getCustomerOrderStats: async (customerId) => {
    const [countResult, spendResult] = await Promise.all([
      Order.countDocuments({ customer: customerId, orderStatus: { $ne: 'CANCELLED' } }),
      Order.aggregate([
        {
          $match: {
            customer: customerId,
            'paymentInfo.status': { $in: REVENUE_ELIGIBLE_PAYMENT_STATUSES },
          },
        },
        buildRevenueFieldsStage(),
        {
          $group: {
            _id: null,
            totalSpend: {
              $sum: { $max: [0, { $subtract: ['$_effectivePaid', '$_effectiveRefunded'] }] },
            },
          },
        },
      ]),
    ]);

    return {
      orderCount: countResult || 0,
      totalSpend: roundCurrency(spendResult[0]?.totalSpend || 0),
    };
  },

  /**
   * Atomically confirm Cash on Delivery (COD) payment collection by an admin.
   * Idempotent: clicking Paid twice never creates duplicate ledger entries or double revenue.
   */
  confirmCodPayment: async ({ orderId, adminId, transactionRef = '', note = '' }) => {
    if (!mongoose.Types.ObjectId.isValid(String(orderId))) {
      throw createHttpError('Invalid order ID format.', 400);
    }

    const order = await Order.findById(orderId);
    if (!order) {
      throw createHttpError('Order not found.', 404);
    }

    const currentStatus = order.paymentInfo?.status || 'PENDING';

    // Idempotent handling if already paid/refunded
    if (currentStatus === 'PAID') {
      return {
        order,
        alreadyPaid: true,
        message: 'Payment has already been confirmed for this order.',
      };
    }

    if (['PARTIALLY_REFUNDED', 'REFUNDED'].includes(currentStatus)) {
      throw createHttpError(`Cannot mark an order in '${currentStatus}' payment status as Paid.`, 400);
    }

    if (order.orderStatus === 'CANCELLED') {
      throw createHttpError('Cannot confirm payment collection for a cancelled order.', 400);
    }

    const now = new Date();
    const amountToCollect = roundCurrency(order.pricing?.grandTotal || 0);
    const cleanRef =
      typeof transactionRef === 'string' && transactionRef.trim()
        ? transactionRef.trim()
        : order.paymentInfo?.transactionId || `COD-${order.orderNumber}`;
    const existingTxCount = Array.isArray(order.paymentInfo?.transactions)
      ? order.paymentInfo.transactions.length
      : 0;
    const idempotencyKey = `cod-confirm-${String(order._id)}-${existingTxCount}`;
    const timelineNote =
      typeof note === 'string' && note.trim()
        ? note.trim()
        : `COD payment of Rs. ${amountToCollect} confirmed by Admin (Ref: ${cleanRef})`;

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        'paymentInfo.status': { $in: ['PENDING', 'FAILED'] },
        orderStatus: { $ne: 'CANCELLED' },
        'paymentInfo.transactions.idempotencyKey': { $ne: idempotencyKey },
      },
      {
        $set: {
          'paymentInfo.status': 'PAID',
          'paymentInfo.transactionId': cleanRef,
          'paymentInfo.paidAmount': amountToCollect,
          'paymentInfo.paidAt': order.paymentInfo?.paidAt || now,
          'paymentInfo.confirmedBy': adminId,
          'paymentInfo.confirmedAt': now,
          'paymentInfo.paymentStatusUpdatedBy': adminId,
          'paymentInfo.paymentStatusUpdatedAt': now,
          'paymentInfo.refundAmount': 0,
          'paymentInfo.refundStatus': 'NONE',
          'paymentInfo.failureReason': '',
          'paymentInfo.failedAt': null,
        },
        $push: {
          'paymentInfo.transactions': {
            type: 'PAYMENT',
            method: order.paymentInfo?.method || 'COD',
            transactionRef: cleanRef,
            amount: amountToCollect,
            status: 'PAID',
            idempotencyKey,
            note: timelineNote,
            recordedBy: adminId,
            recordedAt: now,
          },
          orderTimeline: {
            status: order.orderStatus,
            note: timelineNote,
            updatedAt: now,
          },
        },
      },
      { new: true }
    );

    if (!updatedOrder) {
      const freshOrder = await Order.findById(order._id);
      if (freshOrder && freshOrder.paymentInfo?.status === 'PAID') {
        return {
          order: freshOrder,
          alreadyPaid: true,
          message: 'Payment has already been confirmed for this order.',
        };
      }
      throw createHttpError('Order payment could not be confirmed due to a concurrent state change.', 409);
    }

    return {
      order: updatedOrder,
      alreadyPaid: false,
      message: 'Payment confirmed successfully.',
    };
  },

  /**
   * Record a pending/requested refund without subtracting revenue.
   */
  requestOrderRefund: async ({ orderId, adminId, reason = '' }) => {
    if (!mongoose.Types.ObjectId.isValid(String(orderId))) {
      throw createHttpError('Invalid order ID format.', 400);
    }

    const order = await Order.findById(orderId);
    if (!order) {
      throw createHttpError('Order not found.', 404);
    }

    if (!['PAID', 'PARTIALLY_REFUNDED'].includes(order.paymentInfo?.status)) {
      throw createHttpError('Only paid or partially refunded orders can have a refund request.', 400);
    }

    const now = new Date();
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        'paymentInfo.status': { $in: ['PAID', 'PARTIALLY_REFUNDED'] },
      },
      {
        $set: {
          'paymentInfo.refundStatus': 'PENDING',
          ...(cleanReason ? { 'paymentInfo.refundReason': cleanReason } : {}),
        },
        $push: {
          orderTimeline: {
            status: order.orderStatus,
            note: cleanReason
              ? `Refund requested (pending confirmation): ${cleanReason}`
              : 'Refund requested (pending confirmation)',
            updatedAt: now,
          },
        },
      },
      { new: true }
    );

    return {
      order: updatedOrder,
      message: 'Refund request recorded as pending. Revenue will update only after refund confirmation.',
    };
  },

  /**
   * Atomically confirm a full or partial refund for a paid order.
   * Preserves original payment history and guards against duplicate refund deductions.
   */
  processOrderRefund: async ({
    orderId,
    adminId,
    amount,
    reason = '',
    refundReference = '',
    idempotencyKey = '',
  }) => {
    if (!mongoose.Types.ObjectId.isValid(String(orderId))) {
      throw createHttpError('Invalid order ID format.', 400);
    }

    const refundAmt = roundCurrency(amount);
    if (isNaN(refundAmt) || refundAmt <= 0) {
      throw createHttpError('Refund amount must be greater than 0.', 400);
    }

    const order = await Order.findById(orderId);
    if (!order) {
      throw createHttpError('Order not found.', 404);
    }

    const currentStatus = order.paymentInfo?.status || 'PENDING';

    // Idempotency check before status check (handles duplicate callback after full refund)
    const cleanRef =
      typeof refundReference === 'string' && refundReference.trim()
        ? refundReference.trim()
        : '';
    const txKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim()
        ? idempotencyKey.trim()
        : cleanRef
        ? `refund-ref-${cleanRef}`
        : `refund-${String(order._id)}-${roundCurrency(order.paymentInfo?.refundAmount || 0)}-${refundAmt}`;

    const existingDuplicate = (order.paymentInfo?.transactions || []).find(
      (tx) => tx.type === 'REFUND' && tx.idempotencyKey === txKey
    );
    if (existingDuplicate) {
      return {
        order,
        duplicate: true,
        refundedAmount: existingDuplicate.amount,
        message: 'Refund with this reference has already been processed.',
      };
    }

    // Strictly reject unpaid orders
    if (!['PAID', 'PARTIALLY_REFUNDED'].includes(currentStatus)) {
      if (currentStatus === 'REFUNDED') {
        throw createHttpError('This order has already been fully refunded.', 400);
      }
      throw createHttpError(
        `Cannot process refund for an order with '${currentStatus}' payment status. Only paid orders can be refunded.`,
        400
      );
    }

    const paidAmount = getOrderPaidAmount(order);
    if (paidAmount <= 0) {
      throw createHttpError('Cannot process refund for an unpaid order.', 400);
    }

    const currentRefunded = roundCurrency(order.paymentInfo?.refundAmount || 0);
    const remainingRefundable = roundCurrency(paidAmount - currentRefunded);

    if (remainingRefundable <= 0) {
      throw createHttpError('This order has already been fully refunded.', 400);
    }

    if (refundAmt > remainingRefundable) {
      throw createHttpError(
        `Refund amount (Rs. ${refundAmt}) exceeds remaining refundable balance (Rs. ${remainingRefundable}).`,
        400
      );
    }

    const newRefundAmount = roundCurrency(currentRefunded + refundAmt);
    const isFullRefund = newRefundAmount >= paidAmount;
    const nextPaymentStatus = isFullRefund ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    const now = new Date();
    const finalRefundRef =
      cleanRef || `REF-${order.orderNumber}-${Date.now()}`;
    const cleanReason =
      typeof reason === 'string' && reason.trim() ? reason.trim() : 'Confirmed refund';
    const timelineNote = `Refund of Rs. ${refundAmt} confirmed (${nextPaymentStatus}, Ref: ${finalRefundRef}) — ${cleanReason}`;

    const refundAmountLock =
      currentRefunded === 0 ? { $in: [0, null] } : order.paymentInfo?.refundAmount;

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        'paymentInfo.status': { $in: ['PAID', 'PARTIALLY_REFUNDED'] },
        'paymentInfo.refundAmount': refundAmountLock,
        'paymentInfo.transactions.idempotencyKey': { $ne: txKey },
      },
      {
        $set: {
          'paymentInfo.status': nextPaymentStatus,
          'paymentInfo.refundAmount': newRefundAmount,
          'paymentInfo.refundStatus': nextPaymentStatus,
          'paymentInfo.refundReference': finalRefundRef,
          'paymentInfo.refundReason': cleanReason,
          'paymentInfo.refundedAt': now,
          'paymentInfo.refundedBy': adminId,
          'paymentInfo.paymentStatusUpdatedBy': adminId,
          'paymentInfo.paymentStatusUpdatedAt': now,
        },
        $push: {
          'paymentInfo.transactions': {
            type: 'REFUND',
            method: order.paymentInfo?.method || 'COD',
            transactionRef: finalRefundRef,
            amount: refundAmt,
            status: nextPaymentStatus,
            idempotencyKey: txKey,
            note: timelineNote,
            recordedBy: adminId,
            recordedAt: now,
          },
          orderTimeline: {
            status: order.orderStatus,
            note: timelineNote,
            updatedAt: now,
          },
        },
      },
      { new: true }
    );

    if (!updatedOrder) {
      const freshOrder = await Order.findById(order._id);
      const dupAfterRace = (freshOrder?.paymentInfo?.transactions || []).find(
        (tx) => tx.type === 'REFUND' && tx.idempotencyKey === txKey
      );
      if (dupAfterRace) {
        return {
          order: freshOrder,
          duplicate: true,
          refundedAmount: dupAfterRace.amount,
          message: 'Refund with this reference has already been processed.',
        };
      }
      throw createHttpError('Refund could not be processed due to a concurrent update. Please refresh and try again.', 409);
    }

    return {
      order: updatedOrder,
      duplicate: false,
      refundedAmount: refundAmt,
      totalRefundedAmount: newRefundAmount,
      message: isFullRefund
        ? 'Full refund confirmed successfully.'
        : `Partial refund of Rs. ${refundAmt} confirmed successfully.`,
    };
  },

  /**
   * Admin manual payment status management supporting:
   * PENDING, PAID, FAILED, REFUNDED with full audit & revenue integrity rules.
   */
  updatePaymentStatusByAdmin: async ({
    orderId,
    adminId,
    paymentStatus,
    note = '',
    confirmRefundCompleted = false,
    refundReference = '',
    verificationType = '',
    verificationReference = '',
  }) => {
    const ALLOWED_MANUAL_STATUSES = ['PENDING', 'PAID', 'FAILED', 'REFUNDED'];

    if (!mongoose.Types.ObjectId.isValid(String(orderId))) {
      throw createHttpError('Invalid order ID format.', 400);
    }

    const targetStatus =
      typeof paymentStatus === 'string' ? paymentStatus.trim().toUpperCase() : '';

    if (!ALLOWED_MANUAL_STATUSES.includes(targetStatus)) {
      throw createHttpError(
        `Invalid payment status '${paymentStatus}'. Allowed values: PENDING, PAID, FAILED, REFUNDED.`,
        400
      );
    }

    const order = await Order.findById(orderId);
    if (!order) {
      throw createHttpError('Order not found.', 404);
    }

    const currentStatus = order.paymentInfo?.status || 'PENDING';
    if (currentStatus === targetStatus) {
      return {
        order,
        unchanged: true,
        message: `Payment status is already ${targetStatus}.`,
      };
    }

    const now = new Date();
    const grandTotal = roundCurrency(order.pricing?.grandTotal || 0);
    const cleanNote = typeof note === 'string' ? note.trim() : '';
    const txCount = Array.isArray(order.paymentInfo?.transactions)
      ? order.paymentInfo.transactions.length
      : 0;

    // 1. Target = PAID
    if (targetStatus === 'PAID') {
      if (['REFUNDED', 'PARTIALLY_REFUNDED'].includes(currentStatus)) {
        const cleanVerifType =
          typeof verificationType === 'string' ? verificationType.trim().toUpperCase() : '';
        const cleanVerifRef =
          typeof verificationReference === 'string' ? verificationReference.trim() : '';

        if (
          !['NEW_PAYMENT', 'REFUND_REVERSAL'].includes(cleanVerifType) ||
          !cleanVerifRef
        ) {
          throw createHttpError(
            'Restoring a refunded order to PAID requires a verified new payment or refund reversal reference.',
            400
          );
        }

        const txType = cleanVerifType === 'REFUND_REVERSAL' ? 'REVERSAL' : 'PAYMENT';
        const timelineMsg =
          cleanNote ||
          `Payment restored to PAID (${cleanVerifType.replace(/_/g, ' ')}, Ref: ${cleanVerifRef}) by Admin`;

        const updatedOrder = await Order.findOneAndUpdate(
          {
            _id: order._id,
            'paymentInfo.status': currentStatus,
          },
          {
            $set: {
              'paymentInfo.status': 'PAID',
              'paymentInfo.paidAmount': grandTotal,
              'paymentInfo.paidAt': now,
              'paymentInfo.confirmedBy': adminId,
              'paymentInfo.confirmedAt': now,
              'paymentInfo.refundAmount': 0,
              'paymentInfo.refundStatus': 'NONE',
              'paymentInfo.failureReason': '',
              'paymentInfo.failedAt': null,
              'paymentInfo.paymentStatusUpdatedBy': adminId,
              'paymentInfo.paymentStatusUpdatedAt': now,
              ...(cleanVerifType === 'NEW_PAYMENT'
                ? { 'paymentInfo.transactionId': cleanVerifRef }
                : {}),
            },
            $push: {
              'paymentInfo.transactions': {
                type: txType,
                method: order.paymentInfo?.method || 'COD',
                transactionRef: cleanVerifRef,
                amount: grandTotal,
                status: 'PAID',
                idempotencyKey: `manual-restore-paid-${String(order._id)}-${txCount}`,
                note: timelineMsg,
                recordedBy: adminId,
                recordedAt: now,
              },
              orderTimeline: {
                status: order.orderStatus,
                note: timelineMsg,
                updatedAt: now,
              },
            },
          },
          { new: true }
        );

        if (!updatedOrder) {
          throw createHttpError('Concurrent payment status update detected. Please refresh and try again.', 409);
        }

        return {
          order: updatedOrder,
          unchanged: false,
          message: 'Payment status restored to PAID after verification.',
        };
      }

      // Pending -> Paid or Failed -> Paid
      const isCod = order.paymentInfo?.method === 'COD';
      const defaultTxRef = isCod
        ? order.paymentInfo?.transactionId || `COD-${order.orderNumber}`
        : order.paymentInfo?.transactionId || '';
      const txNote =
        cleanNote ||
        (isCod
          ? `COD payment of Rs. ${grandTotal} confirmed by Admin`
          : `Manually marked PAID by Admin (manual status update; verify gateway separately)`);

      const updatedOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          'paymentInfo.status': currentStatus,
        },
        {
          $set: {
            'paymentInfo.status': 'PAID',
            'paymentInfo.paidAmount': grandTotal,
            'paymentInfo.paidAt': order.paymentInfo?.paidAt || now,
            'paymentInfo.confirmedBy': adminId,
            'paymentInfo.confirmedAt': now,
            'paymentInfo.refundAmount': 0,
            'paymentInfo.refundStatus': 'NONE',
            'paymentInfo.failureReason': '',
            'paymentInfo.failedAt': null,
            'paymentInfo.paymentStatusUpdatedBy': adminId,
            'paymentInfo.paymentStatusUpdatedAt': now,
            ...(defaultTxRef ? { 'paymentInfo.transactionId': defaultTxRef } : {}),
          },
          $push: {
            'paymentInfo.transactions': {
              type: 'PAYMENT',
              method: order.paymentInfo?.method || 'COD',
              transactionRef: defaultTxRef || `MANUAL-PAID-${order.orderNumber}`,
              amount: grandTotal,
              status: 'PAID',
              idempotencyKey: `manual-paid-${String(order._id)}-${txCount}`,
              note: txNote,
              recordedBy: adminId,
              recordedAt: now,
            },
            orderTimeline: {
              status: order.orderStatus,
              note: txNote,
              updatedAt: now,
            },
          },
        },
        { new: true }
      );

      if (!updatedOrder) {
        const fresh = await Order.findById(order._id);
        if (fresh && fresh.paymentInfo?.status === 'PAID') {
          return {
            order: fresh,
            unchanged: true,
            message: 'Payment status is already PAID.',
          };
        }
        throw createHttpError('Concurrent payment status update detected. Please refresh and try again.', 409);
      }

      return {
        order: updatedOrder,
        unchanged: false,
        message: 'Payment status updated to PAID.',
      };
    }

    // 2. Target = REFUNDED
    if (targetStatus === 'REFUNDED') {
      if (!['PAID', 'PARTIALLY_REFUNDED'].includes(currentStatus)) {
        throw createHttpError(
          `Cannot mark an order in '${currentStatus}' payment status as Refunded. Only Paid or Partially Refunded orders can be refunded.`,
          400
        );
      }

      if (confirmRefundCompleted !== true) {
        throw createHttpError(
          'Please confirm that the refund has actually been completed before marking the order as Refunded.',
          400
        );
      }

      const paidAmount = getOrderPaidAmount(order);
      const currentRefunded = roundCurrency(order.paymentInfo?.refundAmount || 0);
      const remainingRefundable = roundCurrency(Math.max(0, paidAmount - currentRefunded));

      if (remainingRefundable <= 0) {
        throw createHttpError('This order has already been fully refunded.', 400);
      }

      const result = await revenueService.processOrderRefund({
        orderId: order._id,
        adminId,
        amount: remainingRefundable,
        reason: cleanNote || 'Full refund confirmed by Admin',
        refundReference,
        idempotencyKey: `manual-full-refund-${String(order._id)}-${txCount}`,
      });

      return {
        order: result.order,
        unchanged: false,
        message: 'Payment status updated to REFUNDED.',
      };
    }

    // 3. Target = PENDING or FAILED
    const wasRecognized = ['PAID', 'PARTIALLY_REFUNDED'].includes(currentStatus);
    const previousNet = getOrderNetRevenue(order);
    const auditType = wasRecognized ? 'REVERSAL' : 'STATUS_CHANGE';
    const auditNote =
      cleanNote ||
      (wasRecognized
        ? `Payment status changed from ${currentStatus} to ${targetStatus} by Admin (recognized revenue of Rs. ${previousNet} reversed)`
        : `Payment status changed from ${currentStatus} to ${targetStatus} by Admin`);

    const setFields = {
      'paymentInfo.status': targetStatus,
      'paymentInfo.paidAmount': 0,
      'paymentInfo.refundAmount': 0,
      'paymentInfo.refundStatus': 'NONE',
      'paymentInfo.paymentStatusUpdatedBy': adminId,
      'paymentInfo.paymentStatusUpdatedAt': now,
    };

    if (targetStatus === 'FAILED') {
      setFields['paymentInfo.failedAt'] = now;
      setFields['paymentInfo.failureReason'] = cleanNote || 'Marked Failed by Admin';
    } else {
      setFields['paymentInfo.failedAt'] = null;
      setFields['paymentInfo.failureReason'] = '';
    }

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        'paymentInfo.status': currentStatus,
      },
      {
        $set: setFields,
        $push: {
          'paymentInfo.transactions': {
            type: auditType,
            method: order.paymentInfo?.method || 'COD',
            transactionRef: order.paymentInfo?.transactionId || `STATUS-${order.orderNumber}`,
            amount: wasRecognized ? previousNet : 0,
            status: targetStatus,
            idempotencyKey: `manual-${targetStatus.toLowerCase()}-${String(order._id)}-${txCount}`,
            note: auditNote,
            recordedBy: adminId,
            recordedAt: now,
          },
          orderTimeline: {
            status: order.orderStatus,
            note: auditNote,
            updatedAt: now,
          },
        },
      },
      { new: true }
    );

    if (!updatedOrder) {
      throw createHttpError('Concurrent payment status update detected. Please refresh and try again.', 409);
    }

    return {
      order: updatedOrder,
      unchanged: false,
      message: `Payment status updated to ${targetStatus}.`,
    };
  },

  /**
   * Safely reconcile historical orders ONLY when payment status is already reliably established
   * (already PAID, PARTIALLY_REFUNDED, or REFUNDED). Never marks PENDING/COD orders as Paid.
   */
  reconcileHistoricalPayments: async () => {
    const orders = await Order.find({
      'paymentInfo.status': { $in: REVENUE_ELIGIBLE_PAYMENT_STATUSES },
    });

    let reconciledCount = 0;

    for (const order of orders) {
      let modified = false;
      const grandTotal = roundCurrency(order.pricing?.grandTotal || 0);

      if (!order.paymentInfo.paidAmount || order.paymentInfo.paidAmount <= 0) {
        order.paymentInfo.paidAmount = grandTotal;
        modified = true;
      }

      if (!order.paymentInfo.paidAt) {
        order.paymentInfo.paidAt = order.updatedAt || order.createdAt || new Date();
        modified = true;
      }

      if (
        order.paymentInfo.status === 'REFUNDED' &&
        (!order.paymentInfo.refundAmount || order.paymentInfo.refundAmount <= 0)
      ) {
        order.paymentInfo.refundAmount = order.paymentInfo.paidAmount;
        order.paymentInfo.refundStatus = 'REFUNDED';
        if (!order.paymentInfo.refundedAt) {
          order.paymentInfo.refundedAt = order.updatedAt || new Date();
        }
        modified = true;
      }

      if (!Array.isArray(order.paymentInfo.transactions) || order.paymentInfo.transactions.length === 0) {
        order.paymentInfo.transactions = [
          {
            type: 'PAYMENT',
            method: order.paymentInfo.method,
            transactionRef: order.paymentInfo.transactionId || `LEGACY-${order.orderNumber}`,
            amount: order.paymentInfo.paidAmount,
            status: 'PAID',
            idempotencyKey: `legacy-payment-${order._id}`,
            note: 'Historical verified payment reconciled',
            recordedAt: order.paymentInfo.paidAt,
          },
        ];

        if (order.paymentInfo.refundAmount > 0) {
          order.paymentInfo.transactions.push({
            type: 'REFUND',
            method: order.paymentInfo.method,
            transactionRef: order.paymentInfo.refundReference || `LEGACY-REF-${order.orderNumber}`,
            amount: order.paymentInfo.refundAmount,
            status: order.paymentInfo.status,
            idempotencyKey: `legacy-refund-${order._id}`,
            note: 'Historical refund reconciled',
            recordedAt: order.paymentInfo.refundedAt || new Date(),
          });
        }
        modified = true;
      }

      if (modified) {
        await order.save();
        reconciledCount += 1;
      }
    }

    return {
      inspectedCount: orders.length,
      reconciledCount,
    };
  },
};
