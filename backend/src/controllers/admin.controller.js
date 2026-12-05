import { Order } from '../models/Order.js';
import { User } from '../models/User.js';
import { Product } from '../models/Product.js';
import { inventoryService } from '../services/inventory.service.js';
import { revenueService } from '../services/revenue.service.js';
import { getPaginationParams, buildPaginationMetadata } from '../utils/pagination.js';
import { escapeRegex } from '../utils/security.js';

export const getDashboardAnalytics = async (req, res, next) => {
  try {
    const data = await revenueService.getDashboardRevenueAnalytics();

    res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminOrders = async (req, res, next) => {
  try {
    const { status, paymentStatus, search } = req.query;
    const { page, limit, skip } = getPaginationParams(req.query, {
      defaultLimit: 15,
      maxLimit: 100,
    });
    const query = {};

    if (status && status !== 'ALL') query.orderStatus = status;
    if (paymentStatus && paymentStatus !== 'ALL') query['paymentInfo.status'] = paymentStatus;

    if (search && search.trim()) {
      const trimmedSearch = search.trim();
      const safeSearch = escapeRegex(trimmedSearch);
      const safeOrderSearch = escapeRegex(trimmedSearch.replace(/^#+/, ''));
      query.$or = [
        { orderNumber: { $regex: safeOrderSearch || safeSearch, $options: 'i' } },
        { 'shippingAddress.fullName': { $regex: safeSearch, $options: 'i' } },
        { 'shippingAddress.phone': { $regex: safeSearch, $options: 'i' } },
      ];
    }

    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate('customer', 'name email phone')
        .populate('paymentInfo.paymentStatusUpdatedBy', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Order.countDocuments(query),
    ]);

    res.status(200).json({
      success: true,
      data: orders,
      pagination: buildPaginationMetadata(total, page, limit),
    });
  } catch (error) {
    next(error);
  }
};

export const updateOrderStatusAdmin = async (req, res, next) => {
  try {
    const {
      orderStatus,
      paymentStatus,
      adminNotes,
      note,
      confirmRefundCompleted,
      refundReference,
      verificationType,
      verificationReference,
    } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const previousStatus = order.orderStatus;

    if (orderStatus && orderStatus !== order.orderStatus) {
      // If status changing to CANCELLED from non-cancelled, release stock
      if (orderStatus === 'CANCELLED' && previousStatus !== 'CANCELLED') {
        await inventoryService.releaseStock(order.items);
      }
      // If transitioning from CANCELLED to active, re-reserve stock
      if (previousStatus === 'CANCELLED' && orderStatus !== 'CANCELLED') {
        await inventoryService.reserveStock(order.items);
      }

      order.orderStatus = orderStatus;
      order.orderTimeline.push({
        status: orderStatus,
        note: note || `Order status updated to ${orderStatus} by Admin`,
        updatedAt: new Date(),
      });
    }

    if (adminNotes !== undefined) {
      order.adminNotes = adminNotes;
    }

    await order.save();

    if (paymentStatus && paymentStatus !== order.paymentInfo?.status) {
      await revenueService.updatePaymentStatusByAdmin({
        orderId: order._id,
        adminId: req.user._id,
        paymentStatus,
        note,
        confirmRefundCompleted,
        refundReference,
        verificationType,
        verificationReference,
      });
    }

    const populatedOrder = await Order.findById(order._id)
      .populate('customer', 'name email phone')
      .populate('paymentInfo.confirmedBy', 'name email')
      .populate('paymentInfo.refundedBy', 'name email')
      .populate('paymentInfo.paymentStatusUpdatedBy', 'name email')
      .populate('paymentInfo.transactions.recordedBy', 'name email');

    res.status(200).json({
      success: true,
      message: 'Order updated successfully',
      data: populatedOrder || order,
    });
  } catch (error) {
    next(error);
  }
};

export const updateOrderPaymentStatusAdmin = async (req, res, next) => {
  try {
    const {
      paymentStatus,
      note,
      confirmRefundCompleted,
      refundReference,
      verificationType,
      verificationReference,
    } = req.body || {};

    const result = await revenueService.updatePaymentStatusByAdmin({
      orderId: req.params.id,
      adminId: req.user._id,
      paymentStatus,
      note,
      confirmRefundCompleted,
      refundReference,
      verificationType,
      verificationReference,
    });

    const populatedOrder = await Order.findById(result.order._id)
      .populate('customer', 'name email phone')
      .populate('paymentInfo.confirmedBy', 'name email')
      .populate('paymentInfo.refundedBy', 'name email')
      .populate('paymentInfo.paymentStatusUpdatedBy', 'name email')
      .populate('paymentInfo.transactions.recordedBy', 'name email');

    res.status(200).json({
      success: true,
      unchanged: result.unchanged,
      message: result.message,
      data: populatedOrder || result.order,
    });
  } catch (error) {
    next(error);
  }
};

export const confirmOrderPaymentAdmin = async (req, res, next) => {
  try {
    const { transactionRef, note } = req.body || {};
    const result = await revenueService.confirmCodPayment({
      orderId: req.params.id,
      adminId: req.user._id,
      transactionRef,
      note,
    });

    const populatedOrder = await Order.findById(result.order._id)
      .populate('customer', 'name email phone')
      .populate('paymentInfo.confirmedBy', 'name email')
      .populate('paymentInfo.refundedBy', 'name email')
      .populate('paymentInfo.transactions.recordedBy', 'name email');

    res.status(200).json({
      success: true,
      alreadyPaid: result.alreadyPaid,
      message: result.message,
      data: populatedOrder || result.order,
    });
  } catch (error) {
    next(error);
  }
};

export const requestOrderRefundAdmin = async (req, res, next) => {
  try {
    const { reason } = req.body || {};
    const result = await revenueService.requestOrderRefund({
      orderId: req.params.id,
      adminId: req.user._id,
      reason,
    });

    const populatedOrder = await Order.findById(result.order._id)
      .populate('customer', 'name email phone')
      .populate('paymentInfo.confirmedBy', 'name email')
      .populate('paymentInfo.refundedBy', 'name email')
      .populate('paymentInfo.transactions.recordedBy', 'name email');

    res.status(200).json({
      success: true,
      message: result.message,
      data: populatedOrder || result.order,
    });
  } catch (error) {
    next(error);
  }
};

export const processOrderRefundAdmin = async (req, res, next) => {
  try {
    const { amount, reason, refundReference, idempotencyKey } = req.body || {};
    const result = await revenueService.processOrderRefund({
      orderId: req.params.id,
      adminId: req.user._id,
      amount,
      reason,
      refundReference,
      idempotencyKey,
    });

    const populatedOrder = await Order.findById(result.order._id)
      .populate('customer', 'name email phone')
      .populate('paymentInfo.confirmedBy', 'name email')
      .populate('paymentInfo.refundedBy', 'name email')
      .populate('paymentInfo.transactions.recordedBy', 'name email');

    res.status(200).json({
      success: true,
      duplicate: result.duplicate,
      refundedAmount: result.refundedAmount,
      message: result.message,
      data: populatedOrder || result.order,
    });
  } catch (error) {
    next(error);
  }
};

export const reconcilePaymentsAdmin = async (req, res, next) => {
  try {
    const result = await revenueService.reconcileHistoricalPayments();
    res.status(200).json({
      success: true,
      message: `Inspected ${result.inspectedCount} verified orders and reconciled ${result.reconciledCount} records.`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const getAdminCustomers = async (req, res, next) => {
  try {
    const { search } = req.query;
    const { page, limit, skip } = getPaginationParams(req.query, {
      defaultLimit: 15,
      maxLimit: 100,
    });
    const query = { role: 'customer' };

    if (search && search.trim()) {
      const safeSearch = escapeRegex(search.trim());
      query.$or = [
        { name: { $regex: safeSearch, $options: 'i' } },
        { email: { $regex: safeSearch, $options: 'i' } },
        { phone: { $regex: safeSearch, $options: 'i' } },
      ];
    }

    const [customers, total] = await Promise.all([
      User.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      User.countDocuments(query),
    ]);

    // Attach verified payment-based order metrics to each customer
    const enrichedCustomers = await Promise.all(
      customers.map(async (cust) => {
        const orderStats = await revenueService.getCustomerOrderStats(cust._id);

        return {
          ...cust,
          orderCount: orderStats.orderCount || 0,
          totalSpend: orderStats.totalSpend || 0,
        };
      })
    );

    res.status(200).json({
      success: true,
      data: enrichedCustomers,
      pagination: buildPaginationMetadata(total, page, limit),
    });
  } catch (error) {
    next(error);
  }
};

export const toggleCustomerActive = async (req, res, next) => {
  try {
    const customer = await User.findById(req.params.id);
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found' });

    customer.isActive = !customer.isActive;
    await customer.save();

    res.status(200).json({
      success: true,
      message: `Customer ${customer.isActive ? 'activated' : 'deactivated'} successfully`,
      data: customer,
    });
  } catch (error) {
    next(error);
  }
};
