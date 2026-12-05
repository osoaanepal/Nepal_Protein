export const ADMIN_SELECTABLE_PAYMENT_STATUSES = [
  { value: 'PENDING', label: 'Pending' },
  { value: 'PAID', label: 'Paid' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'REFUNDED', label: 'Refunded' },
];

export const PAYMENT_STATUS_BADGE_CLASSES = {
  PENDING: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/30',
  PAID: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  FAILED: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
  REFUNDED: 'bg-slate-500/25 text-slate-300 border-slate-500/40',
  PARTIALLY_REFUNDED: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
};

export const formatPaymentStatusLabel = (status = 'PENDING') => {
  switch (status) {
    case 'PENDING':
      return 'Pending';
    case 'PAID':
      return 'Paid';
    case 'FAILED':
      return 'Failed';
    case 'REFUNDED':
      return 'Refunded';
    case 'PARTIALLY_REFUNDED':
      return 'Partially Refunded';
    default:
      return String(status).replace(/_/g, ' ');
  }
};
