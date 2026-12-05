import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import api from '../../services/api';
import { formatNpr } from '../../utils/currency';
import { formatOrderNumber } from '../../utils/orderNumber';
import {
  PAYMENT_STATUS_BADGE_CLASSES,
  formatPaymentStatusLabel,
} from '../../utils/paymentStatus';

export const PaymentStatusModal = ({
  isOpen,
  order,
  targetStatus,
  onClose,
  onSuccess,
}) => {
  const [note, setNote] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [refundReference, setRefundReference] = useState('');
  const [verificationType, setVerificationType] = useState('NEW_PAYMENT');
  const [verificationReference, setVerificationReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (isOpen) {
      setNote('');
      setConfirmChecked(false);
      setRefundReference('');
      setVerificationType('NEW_PAYMENT');
      setVerificationReference('');
      setErrorMsg('');
    }
  }, [isOpen, order?._id, targetStatus]);

  if (!isOpen || !order || !targetStatus) return null;

  const currentStatus = order.paymentInfo?.status || 'PENDING';
  const isRefundedSource = ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(currentStatus);
  const isPaidTarget = targetStatus === 'PAID';
  const isRefundTarget = targetStatus === 'REFUNDED';
  const requiresConfirmationCheckbox = isPaidTarget || isRefundTarget;
  const requiresRefundRestorationVerification = isRefundedSource && isPaidTarget;

  const getRevenueImpactNotice = () => {
    const totalStr = formatNpr(order.pricing?.grandTotal || 0);
    if ((currentStatus === 'PENDING' || currentStatus === 'FAILED') && targetStatus === 'PAID') {
      return `Revenue will increase by ${totalStr}.`;
    }
    if ((currentStatus === 'PAID' || currentStatus === 'PARTIALLY_REFUNDED') && targetStatus === 'REFUNDED') {
      const paid = Number(order.paymentInfo?.paidAmount || order.pricing?.grandTotal || 0);
      const alreadyRef = Number(order.paymentInfo?.refundAmount || 0);
      const rem = Math.max(0, paid - alreadyRef);
      return `Revenue will decrease by ${formatNpr(rem)} (full refund).`;
    }
    if ((currentStatus === 'PAID' || currentStatus === 'PARTIALLY_REFUNDED') && (targetStatus === 'PENDING' || targetStatus === 'FAILED')) {
      const paid = Number(order.paymentInfo?.paidAmount || order.pricing?.grandTotal || 0);
      const alreadyRef = Number(order.paymentInfo?.refundAmount || 0);
      const net = Math.max(0, paid - alreadyRef);
      return `Previously recognized revenue (${formatNpr(net)}) will be reversed.`;
    }
    if (isRefundedSource && targetStatus === 'PAID') {
      return `Revenue (${totalStr}) will only be restored after entering a verified payment or refund reversal reference.`;
    }
    return 'No net revenue change for this transition.';
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    if (requiresConfirmationCheckbox && !confirmChecked) {
      setErrorMsg(
        isRefundTarget
          ? 'Please confirm that the refund has actually been completed.'
          : 'Please confirm this payment status change before saving.'
      );
      return;
    }

    if (requiresRefundRestorationVerification && !verificationReference.trim()) {
      setErrorMsg('Please enter a valid payment or refund reversal reference.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');

    try {
      const res = await api.patch(`/admin/orders/${order._id}/payment-status`, {
        paymentStatus: targetStatus,
        note: note.trim(),
        confirmRefundCompleted: isRefundTarget ? confirmChecked : undefined,
        refundReference: isRefundTarget ? refundReference.trim() : undefined,
        verificationType: requiresRefundRestorationVerification ? verificationType : undefined,
        verificationReference: requiresRefundRestorationVerification
          ? verificationReference.trim()
          : undefined,
      });

      onSuccess?.(res.data.data, res.data.message);
      onClose?.();
    } catch (err) {
      setErrorMsg(err.customMessage || 'Failed to update payment status.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
      <div
        role="dialog"
        aria-label="Confirm Payment Status Change"
        className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-3xl p-6 shadow-2xl space-y-4 text-xs"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-orange-500/20 text-orange-400 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-white">Confirm Payment Status Change</h3>
              <p className="text-[11px] text-slate-400 font-mono">Order {formatOrderNumber(order.orderNumber)}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Order & Transition Summary */}
        <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Payment Method:</span>
            <strong className="text-white">{order.paymentInfo?.method}</strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Order Total:</span>
            <strong className="text-white font-mono">{formatNpr(order.pricing?.grandTotal)}</strong>
          </div>
          {order.paymentInfo?.transactionId && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Transaction Ref:</span>
              <strong className="text-slate-200 font-mono truncate">{order.paymentInfo.transactionId}</strong>
            </div>
          )}
          <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2">
            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${PAYMENT_STATUS_BADGE_CLASSES[currentStatus] || PAYMENT_STATUS_BADGE_CLASSES.PENDING}`}>
              {formatPaymentStatusLabel(currentStatus)}
            </span>
            <span className="text-slate-400 font-bold">&rarr;</span>
            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${PAYMENT_STATUS_BADGE_CLASSES[targetStatus] || PAYMENT_STATUS_BADGE_CLASSES.PENDING}`}>
              {formatPaymentStatusLabel(targetStatus)}
            </span>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/30 text-orange-200 text-[11px] leading-relaxed">
          {getRevenueImpactNotice()}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px] font-semibold">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {requiresRefundRestorationVerification && (
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
              <div>
                <label className="text-[11px] font-bold text-white block mb-1">
                  Verification Type
                </label>
                <select
                  value={verificationType}
                  onChange={(e) => setVerificationType(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-orange-500"
                >
                  <option value="NEW_PAYMENT">New Valid Payment Received</option>
                  <option value="REFUND_REVERSAL">Refund Reversal / Cancelled Refund</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-bold text-white block mb-1">
                  Verified Reference ID *
                </label>
                <input
                  type="text"
                  required
                  value={verificationReference}
                  onChange={(e) => setVerificationReference(e.target.value)}
                  placeholder="Enter gateway transaction or reversal reference"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
                />
              </div>
            </div>
          )}

          {isRefundTarget && (
            <div>
              <label className="text-[11px] font-bold text-white block mb-1">
                Refund Reference (Optional)
              </label>
              <input
                type="text"
                value={refundReference}
                onChange={(e) => setRefundReference(e.target.value)}
                placeholder="e.g. eSewa refund ID or bank transfer ref"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
              />
            </div>
          )}

          <div>
            <label className="text-[11px] font-bold text-white block mb-1">
              Admin Note / Reason (Optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Cash collected by rider / Verified bank settlement"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
            />
          </div>

          {requiresConfirmationCheckbox && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5 rounded border-slate-600 text-orange-500 focus:ring-orange-500"
              />
              <span className="text-[11px] text-slate-200 leading-relaxed">
                {isRefundTarget
                  ? 'I confirm that the refund has actually been completed and returned to the customer.'
                  : order.paymentInfo?.method === 'ESEWA'
                  ? 'I confirm this payment should be manually marked as Paid (note: manual changes do not verify gateway settlement automatically).'
                  : 'I confirm that the full payment amount has been collected.'}
              </span>
            </label>
          )}

          <div className="flex items-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-black text-xs flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>{submitting ? 'Updating...' : 'Confirm Change'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
