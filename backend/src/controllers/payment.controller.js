import { paymentService } from '../services/payment.service.js';
import { orderService } from '../services/order.service.js';
import { Order } from '../models/Order.js';
import { User } from '../models/User.js';

export const initiateEsewa = async (req, res, next) => {
  try {
    const { orderId } = req.body;
    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (order.customer.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }

    if (['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(order.paymentInfo?.status)) {
      return res.status(400).json({ success: false, message: 'This order has already been paid.' });
    }

    const payload = await paymentService.createEsewaPaymentPayload({
      order,
    });

    res.status(200).json({ success: true, data: payload });
  } catch (error) {
    next(error);
  }
};

export const verifyEsewa = async (req, res, next) => {
  try {
    const { data } = req.body; // Encoded base64 payload from eSewa

    if (!data) {
      return res.status(400).json({ success: false, message: 'Missing payment response data.' });
    }

    const verificationResult = await paymentService.verifyEsewaTransaction({
      encodedResponseData: data,
    });

    const transactionUuid = verificationResult.transactionUuid;
    const baseOrderNumber = transactionUuid ? transactionUuid.replace(/-\d+(-\d+)?$/, '') : '';

    let order = null;
    if (transactionUuid) {
      order = await Order.findOne({
        $or: [
          { 'paymentInfo.transactionUuid': transactionUuid },
          { orderNumber: transactionUuid },
          ...(baseOrderNumber ? [{ orderNumber: baseOrderNumber }] : []),
        ],
      });
    }

    if (!verificationResult.isVerified) {
      // Only mark as FAILED if gateway verification actually failed (not transient outage) and order is still PENDING
      if (order && !verificationResult.isUnavailable && order.paymentInfo?.status === 'PENDING') {
        const failNow = new Date();
        const failReason = verificationResult.message || 'eSewa payment verification failed.';
        await Order.findOneAndUpdate(
          {
            _id: order._id,
            'paymentInfo.status': 'PENDING',
          },
          {
            $set: {
              'paymentInfo.status': 'FAILED',
              'paymentInfo.failureReason': failReason,
              'paymentInfo.failedAt': failNow,
            },
            $push: {
              orderTimeline: {
                status: order.orderStatus,
                note: `eSewa payment failed: ${failReason}`,
                updatedAt: failNow,
              },
            },
          }
        );
      }

      return res.status(400).json({
        success: false,
        isUnavailable: !!verificationResult.isUnavailable,
        message: verificationResult.message || 'Payment verification failed.',
        orderId: order?._id,
        orderNumber: order?.orderNumber,
      });
    }

    const { transactionId, totalAmount } = verificationResult;

    if (!order) {
      return res.status(404).json({ success: false, message: 'Associated order not found for this transaction.' });
    }

    // Verify exact grand total match
    if (Math.round(order.pricing.grandTotal) !== Math.round(totalAmount)) {
      return res.status(400).json({
        success: false,
        message: `Payment amount mismatch. Expected: Rs. ${order.pricing.grandTotal}, Received: Rs. ${totalAmount}`,
        orderId: order._id,
        orderNumber: order.orderNumber,
      });
    }

    // NP-SEC-03: Prevent duplicate transaction IDs across different orders
    const existingTxOrder = await Order.findOne({
      _id: { $ne: order._id },
      'paymentInfo.transactionId': transactionId,
    });
    if (existingTxOrder) {
      return res.status(400).json({
        success: false,
        message: `Duplicate transaction ID detected. Transaction ${transactionId} has already been recorded for another order.`,
        orderId: order._id,
        orderNumber: order.orderNumber,
      });
    }

    // NP-SEC-03: Handle idempotent repeated callbacks for already-paid / refunded orders
    if (['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(order.paymentInfo?.status)) {
      if (order.paymentInfo.transactionId === transactionId) {
        return res.status(200).json({
          success: true,
          message: 'Payment already verified for this order.',
          data: {
            orderId: order._id,
            orderNumber: order.orderNumber,
            transactionId,
            grandTotal: order.pricing.grandTotal,
            paymentStatus: order.paymentInfo.status,
          },
        });
      } else {
        return res.status(400).json({
          success: false,
          message: 'This order has already been paid with a different transaction ID.',
          orderId: order._id,
          orderNumber: order.orderNumber,
        });
      }
    }

    // NP-SEC-03: Atomic state update to prevent race conditions from concurrent callbacks
    const now = new Date();
    const txIdempotencyKey = `esewa-${transactionId}`;
    let updatedOrder;
    try {
      updatedOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          'paymentInfo.status': { $in: ['PENDING', 'FAILED'] },
          'paymentInfo.transactions.idempotencyKey': { $ne: txIdempotencyKey },
        },
        {
          $set: {
            'paymentInfo.status': 'PAID',
            'paymentInfo.transactionId': transactionId,
            'paymentInfo.transactionUuid': transactionUuid,
            'paymentInfo.paidAmount': Number(order.pricing.grandTotal),
            'paymentInfo.paidAt': now,
            'paymentInfo.failureReason': '',
            'paymentInfo.failedAt': null,
            orderStatus: 'CONFIRMED',
          },
          $push: {
            'paymentInfo.transactions': {
              type: 'PAYMENT',
              method: 'ESEWA',
              transactionRef: transactionId,
              amount: Number(order.pricing.grandTotal),
              status: 'PAID',
              idempotencyKey: txIdempotencyKey,
              note: `Payment verified via eSewa (Ref: ${transactionId})`,
              recordedAt: now,
            },
            orderTimeline: {
              status: 'CONFIRMED',
              note: `Payment verified via eSewa (Ref: ${transactionId})`,
              updatedAt: now,
            },
          },
        },
        { new: true }
      );
    } catch (dbErr) {
      if (dbErr.code === 11000) {
        return res.status(400).json({
          success: false,
          message: `Duplicate transaction ID detected: ${transactionId}. This payment was already recorded.`,
          orderId: order._id,
          orderNumber: order.orderNumber,
        });
      }
      throw dbErr;
    }

    if (!updatedOrder) {
      // Another concurrent callback updated the order simultaneously
      const freshOrder = await Order.findById(order._id);
      if (freshOrder && freshOrder.paymentInfo?.transactionId === transactionId) {
        return res.status(200).json({
          success: true,
          message: 'Payment already verified for this order.',
          data: {
            orderId: freshOrder._id,
            orderNumber: freshOrder.orderNumber,
            transactionId,
            grandTotal: freshOrder.pricing.grandTotal,
          },
        });
      }
      return res.status(400).json({
        success: false,
        message: 'Order status conflict: payment could not be processed.',
      });
    }

    // Dispatch customer confirmation and admin notification emails once
    const customer = await User.findById(updatedOrder.customer);
    if (customer) {
      orderService.dispatchOrderNotifications({ order: updatedOrder, user: customer }).catch(() => {});
    }

    res.status(200).json({
      success: true,
      message: 'Payment verified and order confirmed successfully!',
      data: {
        orderId: updatedOrder._id,
        orderNumber: updatedOrder.orderNumber,
        transactionId,
        grandTotal: updatedOrder.pricing.grandTotal,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const switchToCod = async (req, res, next) => {
  try {
    const { orderId } = req.body;
    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (order.customer.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }

    if (['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(order.paymentInfo.status)) {
      return res.status(400).json({ success: false, message: 'This order is already marked as paid.' });
    }

    if (!['PENDING'].includes(order.orderStatus)) {
      return res.status(400).json({ success: false, message: `Cannot change payment method for order in '${order.orderStatus}' status.` });
    }

    order.paymentInfo.method = 'COD';
    order.paymentInfo.status = 'PENDING';
    order.paymentInfo.failureReason = '';
    order.paymentInfo.failedAt = null;
    order.orderTimeline.push({
      status: 'PENDING',
      note: 'Payment method switched to Cash on Delivery (COD) following payment gateway issue',
      updatedAt: new Date(),
    });
    await order.save();

    // Dispatch customer confirmation and admin notification emails once for COD
    const customer = await User.findById(order.customer);
    if (customer) {
      orderService.dispatchOrderNotifications({ order, user: customer }).catch(() => {});
    }

    res.status(200).json({
      success: true,
      message: 'Order switched to Cash on Delivery (COD) successfully!',
      data: {
        orderId: order._id,
        orderNumber: order.orderNumber,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const markEsewaFailed = async (req, res, next) => {
  try {
    const { orderId, reason } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'Order ID is required.' });
    }

    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    if (order.customer.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }

    // Never downgrade an already paid/refunded order
    if (['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(order.paymentInfo?.status)) {
      return res.status(200).json({
        success: true,
        message: 'Order payment is already recorded.',
        data: { orderId: order._id, paymentStatus: order.paymentInfo.status },
      });
    }

    const now = new Date();
    const failReason = typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Customer cancelled or payment failed at eSewa gateway.';

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        'paymentInfo.method': 'ESEWA',
        'paymentInfo.status': 'PENDING',
      },
      {
        $set: {
          'paymentInfo.status': 'FAILED',
          'paymentInfo.failureReason': failReason,
          'paymentInfo.failedAt': now,
        },
        $push: {
          orderTimeline: {
            status: order.orderStatus,
            note: failReason,
            updatedAt: now,
          },
        },
      },
      { new: true }
    );

    res.status(200).json({
      success: true,
      message: 'Payment status updated to FAILED.',
      data: {
        orderId: order._id,
        paymentStatus: updatedOrder?.paymentInfo?.status || order.paymentInfo?.status,
      },
    });
  } catch (error) {
    next(error);
  }
};
