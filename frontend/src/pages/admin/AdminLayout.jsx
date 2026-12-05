import React, { useEffect, useState } from 'react';
import { Outlet, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { MessageCircle, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { AdminSidebar } from '../../components/admin/AdminSidebar';
import { AdminHeader } from '../../components/admin/AdminHeader';
import { SEO } from '../../components/seo/SEO';
import { connectSocket, disconnectSocket } from '../../services/socket';
import { messageService } from '../../services/messageService';
import { useAdminMessageStore } from '../../store/adminMessageStore';

export const AdminLayout = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isLoading, checkAuth } = useAuthStore();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const {
    toastNotification,
    setUnreadSummary,
    setSocketConnected,
    pushMessageToast,
    dismissToast,
    reset: resetAdminMessages,
  } = useAdminMessageStore();

  // Close sidebar on route navigation
  React.useEffect(() => {
    setSidebarOpen(false);
  }, [location.pathname]);

  // Ensure auth check is executed for admin routes
  React.useEffect(() => {
    if (isLoading) {
      checkAuth();
    }
  }, [isLoading, checkAuth]);

  // Connect Socket.IO and track real-time customer messages & unread badge across all admin pages
  useEffect(() => {
    if (!user || user.role !== 'admin') {
      return;
    }

    const fetchUnread = async () => {
      try {
        const summary = await messageService.getAdminUnreadCount();
        setUnreadSummary(summary);
      } catch {
        // Non-fatal
      }
    };

    fetchUnread();

    const socket = connectSocket();

    const handleConnect = () => {
      setSocketConnected(true);
      fetchUnread();
    };

    const handleDisconnect = () => {
      setSocketConnected(false);
    };

    const handleUnreadUpdate = (summary) => {
      setUnreadSummary(summary);
    };

    const handleNewCustomerMessage = (payload) => {
      const msg = payload?.message;
      const conv = payload?.conversation;
      if (!msg || !conv) return;
      if (msg.senderRole === 'customer') {
        pushMessageToast({ message: msg, conversation: conv });
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('conversation:unread', handleUnreadUpdate);
    socket.on('message:new', handleNewCustomerMessage);

    if (socket.connected) {
      handleConnect();
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('conversation:unread', handleUnreadUpdate);
      socket.off('message:new', handleNewCustomerMessage);
      disconnectSocket();
      resetAdminMessages();
    };
  }, [user, setUnreadSummary, setSocketConnected, pushMessageToast, resetAdminMessages]);

  // Auto-dismiss admin message toast after 6 seconds
  useEffect(() => {
    if (!toastNotification) return;
    const timer = setTimeout(() => {
      dismissToast();
    }, 6000);
    return () => clearTimeout(timer);
  }, [toastNotification, dismissToast]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <SEO title="Admin Portal" noindex={true} />
        <div className="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // Strict role enforcement
  if (!user || user.role !== 'admin') {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col lg:flex-row text-white antialiased font-sans overflow-x-hidden">
      <SEO title="Admin Portal" noindex={true} />
      <AdminSidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden">
        <AdminHeader onOpenSidebar={() => setSidebarOpen(true)} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 max-w-full">
          {/* Real-time Admin Message Toast Notification */}
          {toastNotification && (
            <div className="fixed top-20 right-4 sm:right-6 z-50 max-w-sm w-[calc(100%-2rem)] bg-slate-900 border border-orange-500/40 rounded-2xl p-3.5 shadow-2xl flex items-start gap-3 animate-in fade-in slide-in-from-top-2">
              <div className="w-9 h-9 rounded-xl bg-orange-500/20 text-orange-400 flex items-center justify-center shrink-0">
                <MessageCircle className="w-5 h-5" />
              </div>
              <button
                type="button"
                onClick={() => {
                  const convId = toastNotification.conversationId;
                  dismissToast();
                  navigate(`/admin/messages?conversation=${convId}`);
                }}
                className="flex-1 text-left min-w-0"
              >
                <p className="text-xs font-bold text-white truncate">
                  New message from {toastNotification.customerName}
                </p>
                <p className="text-[11px] text-slate-300 line-clamp-2 mt-0.5">
                  {toastNotification.messageText}
                </p>
                <span className="inline-block text-[10px] font-bold text-orange-400 mt-1">
                  Click to reply &rarr;
                </span>
              </button>
              <button
                type="button"
                onClick={dismissToast}
                className="p-1 text-slate-400 hover:text-white rounded-lg"
                aria-label="Dismiss notification"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <Outlet />
        </main>
      </div>
    </div>
  );
};
