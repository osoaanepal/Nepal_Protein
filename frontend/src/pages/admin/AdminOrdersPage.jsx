import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  Eye,
  MessageCircle,
  ChevronDown,
  Loader2,
  CheckCircle2,
  AlertCircle,
  X,
} from 'lucide-react';
import api from '../../services/api';
import { messageService } from '../../services/messageService';
import { formatNpr } from '../../utils/currency';
import { formatOrderNumber } from '../../utils/orderNumber';
import { AdminPagination } from '../../components/admin/AdminPagination';
import { PaymentStatusModal } from '../../components/admin/PaymentStatusModal';
import {
  ADMIN_SELECTABLE_PAYMENT_STATUSES,
  PAYMENT_STATUS_BADGE_CLASSES,
  formatPaymentStatusLabel,
} from '../../utils/paymentStatus';

export const AdminOrdersPage = () => {
  const navigate = useNavigate();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });

  // Notification & Modal State
  const [toast, setToast] = useState(null); // { type: 'success' | 'error', text: string }
  const [pendingModal, setPendingModal] = useState(null); // { order, targetStatus }

  // Row Actions Dropdown State
  const [openDropdown, setOpenDropdown] = useState(null); // { order, top, left, openUpward }
  const [messagingOrderId, setMessagingOrderId] = useState(null);

  const fetchOrders = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/admin/orders?status=${statusFilter}&paymentStatus=${paymentStatusFilter}&search=${encodeURIComponent(search)}&page=${page}&limit=15`);
      setOrders(res.data.data || []);
      setPagination(res.data.pagination || { page: 1, pages: 1, total: 0 });
    } catch (err) {
      console.error('Failed to load admin orders:', err);
      setToast({ type: 'error', text: err.customMessage || 'Failed to load orders.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setOpenDropdown(null);
    fetchOrders();
  }, [statusFilter, paymentStatusFilter, search, page]);

  // Close dropdown on outside click, Escape key, scroll, or resize
  useEffect(() => {
    if (!openDropdown) return;

    const handleMouseDown = (e) => {
      if (
        e.target.closest('[data-actions-dropdown]') ||
        e.target.closest('[data-actions-trigger]')
      ) {
        return;
      }
      if (!messagingOrderId) {
        setOpenDropdown(null);
      }
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !messagingOrderId) {
        setOpenDropdown(null);
      }
    };

    const handleViewportChange = () => {
      if (!messagingOrderId) {
        setOpenDropdown(null);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [openDropdown, messagingOrderId]);

  const handleToggleActionsDropdown = (e, ord) => {
    e.stopPropagation();
    if (messagingOrderId) return;

    if (openDropdown?.order?._id === ord._id) {
      setOpenDropdown(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 176;
    const estimatedMenuHeight = 96;
    const openUpward =
      window.innerHeight - rect.bottom < estimatedMenuHeight + 16 &&
      rect.top > estimatedMenuHeight + 16;

    const left = Math.min(
      Math.max(8, rect.right - menuWidth),
      window.innerWidth - menuWidth - 8
    );
    const top = openUpward ? rect.top - 6 : rect.bottom + 6;

    setOpenDropdown({ order: ord, top, left, openUpward });
  };

  const handleMessageCustomer = async (ord) => {
    if (messagingOrderId) return;

    const customerId =
      typeof ord.customer === 'object' ? ord.customer?._id : ord.customer;

    if (!customerId) {
      setOpenDropdown(null);
      setToast({
        type: 'error',
        text: 'Customer account is unavailable for this order.',
      });
      return;
    }

    setMessagingOrderId(ord._id);
    try {
      const data = await messageService.findOrCreateAdminConversationByCustomer(customerId);
      const conversationId = data?.conversation?._id;
      if (!conversationId) {
        throw new Error('Could not resolve a conversation ID.');
      }
      setOpenDropdown(null);
      navigate(`/admin/messages?conversation=${conversationId}`);
    } catch (err) {
      setOpenDropdown(null);
      setToast({
        type: 'error',
        text:
          err.customMessage ||
          err.message ||
          'Failed to open customer conversation.',
      });
    } finally {
      setMessagingOrderId(null);
    }
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const handlePaymentSelectChange = (ord, nextStatus) => {
    const currentStatus = ord.paymentInfo?.status || 'PENDING';
    if (nextStatus === currentStatus) return;
    setPendingModal({ order: ord, targetStatus: nextStatus });
  };

  const handlePaymentStatusUpdated = (updatedOrder, msg) => {
    if (updatedOrder) {
      setOrders((prev) =>
        prev.map((o) => (o._id === updatedOrder._id ? updatedOrder : o))
      );
    }
    setToast({ type: 'success', text: msg || 'Payment status updated successfully.' });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-black text-white">Orders &amp; Fulfillment</h1>
        <p className="text-xs text-slate-400 mt-1">Manage processing, dispatch, eSewa &amp; COD payments, and delivery fulfillment</p>
      </div>

      {/* Toast Notification */}
      {toast && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-semibold flex items-center justify-between gap-2 border ${
            toast.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="opacity-75 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="p-4 bg-slate-900 border border-slate-800 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3 w-full sm:w-auto flex-1">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            placeholder="Search by Order Number, customer name, or phone..."
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            className="w-full bg-transparent text-xs text-white placeholder-slate-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto text-xs">
          <div className="flex items-center gap-2">
            <span className="text-slate-400">Order:</span>
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-white font-semibold focus:outline-none"
            >
              <option value="ALL">All Orders</option>
              <option value="PENDING">Pending</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="PROCESSING">Processing</option>
              <option value="SHIPPED">Shipped</option>
              <option value="DELIVERED">Delivered</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-400">Payment:</span>
            <select
              value={paymentStatusFilter}
              onChange={(e) => { setPaymentStatusFilter(e.target.value); setPage(1); }}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-white font-semibold focus:outline-none"
            >
              <option value="ALL">All Payments</option>
              <option value="PENDING">Pending</option>
              <option value="PAID">Paid</option>
              <option value="FAILED">Failed</option>
              <option value="PARTIALLY_REFUNDED">Partially Refunded</option>
              <option value="REFUNDED">Refunded</option>
            </select>
          </div>
        </div>
      </div>

      {/* Orders Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs min-w-[860px]">
            <thead className="bg-slate-950 text-white uppercase font-bold border-b border-slate-800">
              <tr>
                <th className="p-4">Order Number</th>
                <th className="p-4">Customer</th>
                <th className="p-4">Date</th>
                <th className="p-4">Total (NPR)</th>
                <th className="p-4">Payment Details</th>
                <th className="p-4">Payment Status</th>
                <th className="p-4">Order Status</th>
                <th className="p-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 text-slate-300">
              {loading ? (
                <tr>
                  <td colSpan="8" className="p-8 text-center text-slate-400">Loading orders...</td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan="8" className="p-8 text-center text-slate-400">No orders matching criteria.</td>
                </tr>
              ) : (
                orders.map((ord) => {
                  const payStatus = ord.paymentInfo?.status || 'PENDING';
                  const updatedTimestamp =
                    ord.paymentInfo?.paymentStatusUpdatedAt || ord.paymentInfo?.paidAt;

                  return (
                    <tr key={ord._id} className="hover:bg-slate-800/40 transition">
                      <td className="p-4 font-mono font-bold text-white">{formatOrderNumber(ord.orderNumber)}</td>
                      <td className="p-4">
                        <span className="font-bold text-white block">{ord.shippingAddress?.fullName}</span>
                        <span className="text-[11px] text-slate-400">{ord.shippingAddress?.phone}</span>
                      </td>
                      <td className="p-4 text-slate-300">{new Date(ord.createdAt).toLocaleDateString()}</td>
                      <td className="p-4 font-bold text-white font-mono">{formatNpr(ord.pricing?.grandTotal)}</td>
                      <td className="p-4 space-y-0.5">
                        <span className="font-bold text-white block">{ord.paymentInfo?.method}</span>
                        {ord.paymentInfo?.transactionId && (
                          <span className="block text-[10px] font-mono text-slate-400 truncate max-w-[140px]">
                            Ref: {ord.paymentInfo.transactionId}
                          </span>
                        )}
                        {updatedTimestamp && (
                          <span className="block text-[10px] text-slate-500">
                            Updated {new Date(updatedTimestamp).toLocaleDateString()}
                          </span>
                        )}
                        {ord.paymentInfo?.refundAmount > 0 && (
                          <span className="block text-[10px] text-rose-400 font-mono">
                            Refunded: {formatNpr(ord.paymentInfo.refundAmount)}
                          </span>
                        )}
                      </td>
                      <td className="p-4">
                        <div className="flex flex-col gap-1.5 items-start">
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                              PAYMENT_STATUS_BADGE_CLASSES[payStatus] || PAYMENT_STATUS_BADGE_CLASSES.PENDING
                            }`}
                          >
                            {formatPaymentStatusLabel(payStatus)}
                          </span>
                          <select
                            aria-label={`Change payment status for order ${ord.orderNumber}`}
                            value={payStatus === 'PARTIALLY_REFUNDED' ? '' : payStatus}
                            onChange={(e) => {
                              if (e.target.value) {
                                handlePaymentSelectChange(ord, e.target.value);
                              }
                            }}
                            className="bg-slate-950 border border-slate-700 hover:border-orange-500/60 rounded-lg px-2 py-1 text-[11px] font-semibold text-white focus:outline-none focus:border-orange-500"
                          >
                            {payStatus === 'PARTIALLY_REFUNDED' && (
                              <option value="" disabled>
                                Partially Refunded
                              </option>
                            )}
                            {ADMIN_SELECTABLE_PAYMENT_STATUSES.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>
                      <td className="p-4">
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase ${
                          ord.orderStatus === 'DELIVERED' ? 'bg-emerald-500/20 text-emerald-400' :
                          ord.orderStatus === 'CANCELLED' ? 'bg-rose-500/20 text-rose-400' :
                          'bg-amber-500/20 text-amber-400'
                        }`}>
                          {ord.orderStatus}
                        </span>
                      </td>
                      <td className="p-4 text-right">
                        <button
                          type="button"
                          data-actions-trigger={ord._id}
                          aria-haspopup="menu"
                          aria-expanded={openDropdown?.order?._id === ord._id}
                          onClick={(e) => handleToggleActionsDropdown(e, ord)}
                          className="px-3.5 py-1.5 bg-orange-500 hover:bg-orange-600 text-white font-bold rounded-xl inline-flex items-center gap-1.5 shadow-sm transition active:scale-95"
                        >
                          <span>Actions</span>
                          <ChevronDown
                            className={`w-3.5 h-3.5 transition-transform duration-150 ${
                              openDropdown?.order?._id === ord._id ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <AdminPagination
          currentPage={pagination.page || page}
          totalPages={pagination.pages || 1}
          totalItems={pagination.total}
          itemsPerPage={15}
          unitLabel="orders"
          onPageChange={(newPage) => setPage(newPage)}
        />
      </div>

      {/* Confirmation Modal */}
      <PaymentStatusModal
        isOpen={Boolean(pendingModal)}
        order={pendingModal?.order}
        targetStatus={pendingModal?.targetStatus}
        onClose={() => setPendingModal(null)}
        onSuccess={handlePaymentStatusUpdated}
      />

      {/* Portal Actions Dropdown (prevents clipping by table overflow container) */}
      {openDropdown &&
        createPortal(
          <div
            data-actions-dropdown="true"
            role="menu"
            aria-label={`Actions for order ${formatOrderNumber(openDropdown.order.orderNumber)}`}
            style={{
              position: 'fixed',
              top: `${openDropdown.top}px`,
              left: `${openDropdown.left}px`,
              transform: openDropdown.openUpward ? 'translateY(-100%)' : 'none',
            }}
            className="z-[9999] w-44 bg-slate-900 border border-slate-700/90 rounded-2xl shadow-2xl py-1.5 overflow-hidden animate-in fade-in"
          >
            <Link
              to={`/admin/orders/${openDropdown.order._id}`}
              role="menuitem"
              onClick={() => setOpenDropdown(null)}
              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs font-semibold text-slate-200 hover:bg-orange-500/15 hover:text-orange-400 transition"
            >
              <Eye className="w-4 h-4 shrink-0" />
              <span>Manage</span>
            </Link>

            <button
              type="button"
              role="menuitem"
              disabled={Boolean(messagingOrderId)}
              onClick={() => handleMessageCustomer(openDropdown.order)}
              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs font-semibold text-slate-200 hover:bg-orange-500/15 hover:text-orange-400 transition disabled:opacity-60 text-left"
            >
              {messagingOrderId === openDropdown.order._id ? (
                <Loader2 className="w-4 h-4 animate-spin text-orange-400 shrink-0" />
              ) : (
                <MessageCircle className="w-4 h-4 shrink-0" />
              )}
              <span>
                {messagingOrderId === openDropdown.order._id
                  ? 'Opening...'
                  : 'Message'}
              </span>
            </button>
          </div>,
          document.body
        )}
    </div>
  );
};
