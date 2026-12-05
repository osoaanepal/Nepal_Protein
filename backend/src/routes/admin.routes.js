import express from 'express';
import {
  getDashboardAnalytics,
  getAdminOrders,
  updateOrderStatusAdmin,
  updateOrderPaymentStatusAdmin,
  confirmOrderPaymentAdmin,
  requestOrderRefundAdmin,
  processOrderRefundAdmin,
  reconcilePaymentsAdmin,
  getAdminCustomers,
  toggleCustomerActive,
} from '../controllers/admin.controller.js';
import { protect, adminOnly } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(protect, adminOnly);

router.get('/analytics/dashboard', getDashboardAnalytics);
router.get('/orders', getAdminOrders);
router.put('/orders/:id/status', updateOrderStatusAdmin);
router.patch('/orders/:id/payment-status', updateOrderPaymentStatusAdmin);
router.post('/orders/:id/confirm-payment', confirmOrderPaymentAdmin);
router.post('/orders/:id/refund-request', requestOrderRefundAdmin);
router.post('/orders/:id/refund', processOrderRefundAdmin);
router.post('/payments/reconcile', reconcilePaymentsAdmin);
router.get('/customers', getAdminCustomers);
router.put('/customers/:id/toggle-active', toggleCustomerActive);

export default router;
