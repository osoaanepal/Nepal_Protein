import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Save,
  CheckCircle2,
  AlertCircle,
  CreditCard,
  RotateCcw,
  Clock,
} from 'lucide-react';
import api from '../../services/api';
import { formatNpr } from '../../utils/currency';
import { formatOrderNumber } from '../../utils/orderNumber';
import { PaymentStatusModal } from '../../components/admin/PaymentStatusModal';
import {
  ADMIN_SELECTABLE_PAYMENT_STATUSES,
  PAYMENT_STATUS_BADGE_CLASSES,
  formatPaymentStatusLabel,
} from '../../utils/paymentStatus';

export const AdminOrderDetailPage = () => {
  const { id } = useParams();

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [processingRefund, setProcessingRefund] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Fulfillment Form State (independent from payment status)
  const [orderStatus, setOrderStatus] = useState('PENDING');
  const [adminNotes, setAdminNotes] = useState('');
  const [timelineNote, setTimelineNote] = useState('');

  // Manual Payment Status Selector & Modal
  const [selectedPaymentStatus, setSelectedPaymentStatus] = useState('PENDING');
  const [paymentModalTarget, setPaymentModalTarget] = useState(null);

  // Refund Management State
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReference, setRefundReference] = useState('');
  const [refundReason, setRefundReason] = useState('');

  const syncOrderState = (ord) => {
    setOrder(ord);
    setOrderStatus(ord.orderStatus);
    setSelectedPaymentStatus(ord.paymentInfo?.status || 'PENDING');
    setAdminNotes(ord.adminNotes || '');
    const paid = Number(
      ord.paymentInfo?.paidAmount ||
        (['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(ord.paymentInfo?.status)
          ? ord.pricing?.grandTotal
          : 0)
    );
    const refunded = Number(ord.paymentInfo?.refundAmount || 0);
    const remaining = Math.max(0, paid - refunded);
    setRefundAmount(remaining > 0 ? String(remaining) : '');
  };

  useEffect(() => {
    const fetchOrder = async () => {
      try {
        const res = await api.get(`/orders/${id}`);
        syncOrderState(res.data.data);
      } catch (err) {
        console.error('Failed to load order:', err);
        setErrorMessage(err.customMessage || 'Failed to load order details.');
      } finally {
        setLoading(false);
      }
    };
    fetchOrder();
  }, [id]);

  const handleSaveFulfillment = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    setErrorMessage('');

    try {
      const res = await api.put(`/admin/orders/${id}/status`, {
        orderStatus,
        adminNotes,
        note: timelineNote || `Status updated to ${orderStatus} by Admin`,
      });

      syncOrderState(res.data.data);
      setMessage('Order fulfillment details updated successfully!');
      setTimelineNote('');
    } catch (err) {
      setErrorMessage(err.customMessage || 'Failed to update order');
    } finally {
      setSaving(false);
    }
  };

  const handleRequestRefund = async () => {
    if (processingRefund) return;
    setProcessingRefund(true);
    setMessage('');
    setErrorMessage('');

    try {
      const res = await api.post(`/admin/orders/${id}/refund-request`, {
        reason: refundReason || 'Refund requested for review',
      });
      syncOrderState(res.data.data);
      setMessage(res.data.message || 'Refund request recorded as pending.');
    } catch (err) {
      setErrorMessage(err.customMessage || 'Failed to record refund request.');
    } finally {
      setProcessingRefund(false);
    }
  };

  const handleConfirmRefund = async (e) => {
    e.preventDefault();
    if (processingRefund) return;

    if (!canProcessRefund) {
      setErrorMessage(
        payStatus === 'REFUNDED'
          ? 'This order has already been fully refunded.'
          : 'Only Paid or Partially Refunded orders can be refunded.'
      );
      return;
    }

    const numericAmt = Number(refundAmount);
    if (!numericAmt || isNaN(numericAmt) || numericAmt <= 0) {
      setErrorMessage('Please enter a valid refund amount greater than 0.');
      return;
    }

    if (numericAmt > remainingRefundable) {
      setErrorMessage(`Refund amount cannot exceed remaining refundable balance (${formatNpr(remainingRefundable)}).`);
      return;
    }

    setProcessingRefund(true);
    setMessage('');
    setErrorMessage('');

    const idempotencyKey = `adm-ref-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const res = await api.post(`/admin/orders/${id}/refund`, {
        amount: numericAmt,
        refundReference,
        reason: refundReason || 'Admin confirmed refund',
        idempotencyKey,
      });
      syncOrderState(res.data.data);
      setMessage(res.data.message || 'Refund processed successfully!');
      setRefundReference('');
      setRefundReason('');
    } catch (err) {
      setErrorMessage(err.customMessage || 'Failed to process refund.');
    } finally {
      setProcessingRefund(false);
    }
  };

  const handleOpenManualStatusModal = (e) => {
    e.preventDefault();
    const currentStatus = order?.paymentInfo?.status || 'PENDING';
    if (!selectedPaymentStatus || selectedPaymentStatus === currentStatus) return;
    setPaymentModalTarget(selectedPaymentStatus);
  };

  if (loading) {
    return (
      <div className="p-12 text-center">
        <div className="w-8 h-8 border-3 border-orange-500 border-t-transparent rounded-full animate-spin mx-auto" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="p-12 text-center text-white space-y-2">
        <p>Order not found</p>
        <Link to="/admin/orders" className="text-xs text-orange-400 underline">Back to Orders</Link>
      </div>
    );
  }

  const payStatus = order.paymentInfo?.status || 'PENDING';
  const isPaidOrRefunded = ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(payStatus);
  const paidAmount = isPaidOrRefunded
    ? Number(order.paymentInfo?.paidAmount || order.pricing?.grandTotal || 0)
    : 0;
  const refundedAmount = ['PARTIALLY_REFUNDED', 'REFUNDED'].includes(payStatus)
    ? Number(order.paymentInfo?.refundAmount || (payStatus === 'REFUNDED' ? paidAmount : 0))
    : 0;
  const netCollected = Math.max(0, paidAmount - refundedAmount);
  const remainingRefundable = Math.max(0, paidAmount - refundedAmount);
  const canProcessRefund =
    ['PAID', 'PARTIALLY_REFUNDED'].includes(payStatus) && remainingRefundable > 0;
  const lastPaymentUpdateAt =
    order.paymentInfo?.paymentStatusUpdatedAt ||
    order.paymentInfo?.paidAt ||
    order.paymentInfo?.refundedAt ||
    order.paymentInfo?.failedAt;

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <Link to="/admin/orders" className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white">
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-xl font-black text-white font-mono">Order {formatOrderNumber(order.orderNumber)}</h1>
            <p className="text-xs text-slate-400">Placed on {new Date(order.createdAt).toLocaleString()}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`px-3 py-1 rounded-full text-[11px] font-bold border ${
              PAYMENT_STATUS_BADGE_CLASSES[payStatus] || PAYMENT_STATUS_BADGE_CLASSES.PENDING
            }`}
          >
            Payment: {formatPaymentStatusLabel(payStatus)}
          </span>
          <span className="px-3 py-1 rounded-full text-[11px] font-bold bg-slate-800 text-white border border-slate-700">
            Order: {order.orderStatus}
          </span>
        </div>
      </div>

      {message && (
        <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{message}</span>
        </div>
      )}

      {errorMessage && (
        <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-2xl text-xs text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Items, Payment Summary & Shipping Details */}
        <div className="lg:col-span-7 space-y-6">
          {/* Items */}
          <div className="p-4 sm:p-6 bg-slate-900 border border-slate-800 rounded-3xl space-y-4">
            <h2 className="text-xs font-bold text-orange-400 uppercase tracking-wider">Ordered Products</h2>
            <div className="divide-y divide-slate-800 overflow-hidden">
              {order.items?.map((item, idx) => (
                <div key={idx} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <img src={item.image} alt="" className="w-10 h-10 object-cover rounded-lg bg-slate-950 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-bold text-white truncate">{item.name}</p>
                      {item.variantName && <p className="text-[10px] text-orange-400 truncate">{item.variantName}</p>}
                      <p className="text-[10px] text-slate-400">Qty: {item.quantity} × {formatNpr(item.price)}</p>
                    </div>
                  </div>
                  <span className="font-bold text-white self-end sm:self-auto shrink-0">{formatNpr(item.subtotal)}</span>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-slate-800 flex justify-between text-sm font-bold text-white">
              <span>Grand Total:</span>
              <span>{formatNpr(order.pricing?.grandTotal)}</span>
            </div>
          </div>

          {/* Payment & Revenue Accounting Summary */}
          <div className="p-4 sm:p-6 bg-slate-900 border border-slate-800 rounded-3xl space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold text-orange-400 uppercase tracking-wider flex items-center gap-1.5">
                <CreditCard className="w-4 h-4" />
                <span>Payment &amp; Refund Accounting</span>
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                  PAYMENT_STATUS_BADGE_CLASSES[payStatus] || PAYMENT_STATUS_BADGE_CLASSES.PENDING
                }`}
              >
                {formatPaymentStatusLabel(payStatus)}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Method</span>
                <strong className="text-white text-xs">{order.paymentInfo?.method}</strong>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Order Total</span>
                <strong className="text-white font-mono text-xs">{formatNpr(order.pricing?.grandTotal)}</strong>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Net Revenue</span>
                <strong className="text-orange-400 font-mono text-xs">{formatNpr(netCollected)}</strong>
              </div>
            </div>

            <div className="space-y-1.5 text-slate-300 pt-1">
              {order.paymentInfo?.transactionId && (
                <p>Transaction Ref: <strong className="font-mono text-white">{order.paymentInfo.transactionId}</strong></p>
              )}
              {order.paymentInfo?.paidAt && (
                <p>Paid At: <strong className="text-white">{new Date(order.paymentInfo.paidAt).toLocaleString()}</strong></p>
              )}
              {lastPaymentUpdateAt && (
                <p>
                  Last Payment Update: <strong className="text-white">{new Date(lastPaymentUpdateAt).toLocaleString()}</strong>
                  {order.paymentInfo?.paymentStatusUpdatedBy &&
                    ` by ${order.paymentInfo.paymentStatusUpdatedBy.name || order.paymentInfo.paymentStatusUpdatedBy.email || 'Admin'}`}
                </p>
              )}
              {order.paymentInfo?.confirmedBy && (
                <p>
                  Confirmed By: <strong className="text-white">{order.paymentInfo.confirmedBy.name || order.paymentInfo.confirmedBy.email || 'Admin'}</strong>
                  {order.paymentInfo.confirmedAt && ` (${new Date(order.paymentInfo.confirmedAt).toLocaleString()})`}
                </p>
              )}
              {order.paymentInfo?.failureReason && (
                <p className="text-rose-400">Failure Reason: {order.paymentInfo.failureReason}</p>
              )}
              {order.paymentInfo?.refundStatus && order.paymentInfo.refundStatus !== 'NONE' && (
                <p>
                  Refund Status: <strong className="text-amber-300">{order.paymentInfo.refundStatus.replace(/_/g, ' ')}</strong>
                  {refundedAmount > 0 && ` · Refunded: ${formatNpr(refundedAmount)}`}
                </p>
              )}
              {order.paymentInfo?.refundReference && (
                <p>Refund Ref: <strong className="font-mono text-white">{order.paymentInfo.refundReference}</strong></p>
              )}
            </div>

            {/* Transaction Ledger */}
            {Array.isArray(order.paymentInfo?.transactions) && order.paymentInfo.transactions.length > 0 && (
              <div className="pt-3 border-t border-slate-800 space-y-2">
                <h3 className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">Transaction Ledger</h3>
                <div className="space-y-2">
                  {order.paymentInfo.transactions.map((tx, idx) => (
                    <div key={idx} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span
                          className={`text-[10px] font-black uppercase ${
                            tx.type === 'REFUND' || tx.type === 'REVERSAL'
                              ? 'text-rose-400'
                              : tx.type === 'STATUS_CHANGE'
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                          }`}
                        >
                          {tx.type} · {tx.method}
                        </span>
                        <p className="text-[11px] text-slate-300 truncate">{tx.note || tx.transactionRef}</p>
                        <span className="text-[10px] text-slate-500">
                          {new Date(tx.recordedAt).toLocaleString()}
                          {tx.recordedBy?.name ? ` · By ${tx.recordedBy.name}` : ''}
                        </span>
                      </div>
                      <span
                        className={`font-mono font-bold shrink-0 ${
                          tx.type === 'REFUND' || tx.type === 'REVERSAL'
                            ? 'text-rose-400'
                            : tx.type === 'STATUS_CHANGE'
                            ? 'text-slate-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        {tx.type === 'REFUND' || tx.type === 'REVERSAL'
                          ? '-'
                          : tx.type === 'STATUS_CHANGE'
                          ? ''
                          : '+'}
                        {formatNpr(tx.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Customer & Shipping */}
          <div className="p-4 sm:p-6 bg-slate-900 border border-slate-800 rounded-3xl space-y-3 text-xs">
            <h2 className="text-xs font-bold text-orange-400 uppercase tracking-wider">Delivery &amp; Customer Info</h2>
            <p className="font-bold text-white text-sm">{order.shippingAddress?.fullName}</p>
            <p className="text-slate-300">Phone: <strong className="text-white">{order.shippingAddress?.phone}</strong></p>
            <p className="text-slate-300">
              Address: {order.shippingAddress?.streetAddress}, Ward {order.shippingAddress?.ward}, {order.shippingAddress?.municipality}, {order.shippingAddress?.district}, {order.shippingAddress?.province}
            </p>
            {order.shippingAddress?.landmark && (
              <p className="text-slate-400">Landmark: {order.shippingAddress?.landmark}</p>
            )}
            {order.customerNote && (
              <p className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-amber-300 mt-2">
                Customer Note: &quot;{order.customerNote}&quot;
              </p>
            )}
          </div>
        </div>

        {/* Right Column: Unified Payment Status & Refund Management, COD Confirmation & Fulfillment */}
        <div className="lg:col-span-5 space-y-6">
          {/* Unified Payment Status & Refund Management Card */}
          <form
            onSubmit={
              selectedPaymentStatus === 'REFUNDED'
                ? handleConfirmRefund
                : handleOpenManualStatusModal
            }
            className="p-4 sm:p-6 bg-slate-900 border border-slate-800 rounded-3xl space-y-3.5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-orange-400 uppercase tracking-wider">
                Payment Status Management
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${
                  PAYMENT_STATUS_BADGE_CLASSES[payStatus] || PAYMENT_STATUS_BADGE_CLASSES.PENDING
                }`}
              >
                {formatPaymentStatusLabel(payStatus)}
              </span>
            </div>

            <div>
              <label htmlFor="manual-payment-status" className="text-xs font-bold text-white block mb-1">
                Select Payment Status
              </label>
              <select
                id="manual-payment-status"
                value={selectedPaymentStatus === 'PARTIALLY_REFUNDED' ? '' : selectedPaymentStatus}
                onChange={(e) => setSelectedPaymentStatus(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:border-orange-500 focus:outline-none transition"
              >
                {selectedPaymentStatus === 'PARTIALLY_REFUNDED' && (
                  <option value="" disabled>
                    Partially Refunded (Current)
                  </option>
                )}
                {ADMIN_SELECTABLE_PAYMENT_STATUSES.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Dynamic Refund Fields (Visible only when Refunded is selected) */}
            <div
              className={`grid transition-all duration-300 ease-in-out ${
                selectedPaymentStatus === 'REFUNDED'
                  ? 'grid-rows-[1fr] opacity-100'
                  : 'grid-rows-[0fr] opacity-0 pointer-events-none'
              }`}
              aria-hidden={selectedPaymentStatus !== 'REFUNDED'}
            >
              <div className="overflow-hidden">
                {selectedPaymentStatus === 'REFUNDED' && (
                  <div className="pt-2 space-y-3 border-t border-slate-800">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-slate-300 flex items-center gap-1.5">
                        <RotateCcw className="w-3.5 h-3.5 text-orange-400" />
                        <span>Refund Details</span>
                      </span>
                      <span className="text-slate-400 font-mono">
                        Max refundable: <strong className="text-white">{formatNpr(remainingRefundable)}</strong>
                      </span>
                    </div>

                    {!canProcessRefund && (
                      <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-amber-300">
                        {payStatus === 'REFUNDED'
                          ? 'This order has already been fully refunded.'
                          : 'Only Paid or Partially Refunded orders with a remaining balance can be refunded.'}
                      </div>
                    )}

                    <div>
                      <label htmlFor="refund-amount-input" className="text-[11px] font-bold text-white block mb-1">
                        Refund Amount (NPR)
                      </label>
                      <input
                        id="refund-amount-input"
                        type="number"
                        min="1"
                        max={remainingRefundable > 0 ? remainingRefundable : undefined}
                        step="any"
                        required={selectedPaymentStatus === 'REFUNDED'}
                        disabled={!canProcessRefund || processingRefund}
                        value={refundAmount}
                        onChange={(e) => setRefundAmount(e.target.value)}
                        className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white font-mono focus:border-orange-500 focus:outline-none disabled:opacity-50"
                      />
                    </div>

                    <div>
                      <label htmlFor="refund-reference-input" className="text-[11px] font-bold text-white block mb-1">
                        Refund Reference (Optional)
                      </label>
                      <input
                        id="refund-reference-input"
                        type="text"
                        disabled={!canProcessRefund || processingRefund}
                        value={refundReference}
                        onChange={(e) => setRefundReference(e.target.value)}
                        placeholder="e.g. ESEWA-REF-12345 or Bank Ref"
                        className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none disabled:opacity-50"
                      />
                    </div>

                    <div>
                      <label htmlFor="refund-reason-input" className="text-[11px] font-bold text-white block mb-1">
                        Reason
                      </label>
                      <input
                        id="refund-reason-input"
                        type="text"
                        disabled={!canProcessRefund || processingRefund}
                        value={refundReason}
                        onChange={(e) => setRefundReason(e.target.value)}
                        placeholder="e.g. Damaged item / Customer return"
                        className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none disabled:opacity-50"
                      />
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      {canProcessRefund && order.paymentInfo?.refundStatus !== 'PENDING' && (
                        <button
                          type="button"
                          onClick={handleRequestRefund}
                          disabled={processingRefund}
                          className="flex-1 py-2.5 px-3 bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>Mark Pending</span>
                        </button>
                      )}

                      <button
                        type="submit"
                        disabled={!canProcessRefund || processingRefund}
                        className="flex-1 py-2.5 px-3 bg-orange-500 hover:bg-orange-600 text-white font-black text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-lg shadow-orange-500/20 transition disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{processingRefund ? 'Processing...' : 'Confirm Refund'}</span>
                      </button>
                    </div>

                    <p className="text-[10px] text-slate-400">
                      Pending refund requests do not change revenue. Only confirmed refunds deduct from net revenue.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {selectedPaymentStatus !== 'REFUNDED' && (
              <button
                type="submit"
                disabled={!selectedPaymentStatus || selectedPaymentStatus === payStatus}
                className="w-full py-2.5 bg-orange-500 hover:bg-orange-600 text-white font-black text-xs rounded-xl transition disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Change Payment Status
              </button>
            )}
          </form>

          {/* Independent Order Fulfillment Actions */}
          <form onSubmit={handleSaveFulfillment} className="p-4 sm:p-6 bg-slate-900 border border-slate-800 rounded-3xl space-y-4 shadow-xl">
            <h2 className="text-xs font-bold text-orange-400 uppercase tracking-wider">Fulfillment Actions</h2>

            <div>
              <label className="text-xs font-bold text-white block mb-1">Order Fulfillment Status</label>
              <select
                value={orderStatus}
                onChange={(e) => setOrderStatus(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:border-orange-500 focus:outline-none"
              >
                <option value="PENDING">PENDING</option>
                <option value="CONFIRMED">CONFIRMED</option>
                <option value="PROCESSING">PROCESSING</option>
                <option value="SHIPPED">SHIPPED</option>
                <option value="DELIVERED">DELIVERED</option>
                <option value="RETURNED">RETURNED</option>
                <option value="CANCELLED">CANCELLED (Restores Stock)</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-white block mb-1">Timeline Update Note</label>
              <input
                type="text"
                placeholder="e.g. Dispatched via Pathao Express Courier"
                value={timelineNote}
                onChange={(e) => setTimelineNote(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-400 focus:border-orange-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-white block mb-1">Internal Admin Notes (Private)</label>
              <textarea
                rows={3}
                placeholder="Private notes visible only to store managers"
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-400 focus:border-orange-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full py-3.5 bg-orange-500 hover:bg-orange-600 text-white font-black text-xs rounded-xl shadow-lg shadow-orange-500/20 flex items-center justify-center gap-2 transition active:scale-98 disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Updating...' : 'Save Fulfillment Changes'}</span>
            </button>
          </form>

          {/* Timeline History */}
          <div className="p-6 bg-slate-900 border border-slate-800 rounded-3xl space-y-3 text-xs">
            <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider">Status History</h3>
            <div className="space-y-2">
              {order.orderTimeline?.map((item, idx) => (
                <div key={idx} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80">
                  <div className="flex justify-between font-bold text-white">
                    <span>{item.status}</span>
                    <span className="text-[10px] text-slate-500 font-normal">{new Date(item.updatedAt).toLocaleString()}</span>
                  </div>
                  <p className="text-slate-400 text-[11px] mt-0.5">{item.note}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Confirmation Dialog for Manual Payment Status Change */}
      <PaymentStatusModal
        isOpen={Boolean(paymentModalTarget)}
        order={order}
        targetStatus={paymentModalTarget}
        onClose={() => {
          setPaymentModalTarget(null);
          setSelectedPaymentStatus(order.paymentInfo?.status || 'PENDING');
        }}
        onSuccess={(updatedOrd, msg) => {
          syncOrderState(updatedOrd);
          setMessage(msg || 'Payment status updated successfully!');
          setErrorMessage('');
        }}
      />
    </div>
  );
};
