import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  MessageCircle,
  X,
  Send,
  Loader2,
  Check,
  CheckCheck,
  Lock,
  RotateCcw,
  PlusCircle,
  AlertCircle,
  ChevronUp,
  LayoutDashboard,
  WifiOff,
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { messageService } from '../../services/messageService';
import { connectSocket, disconnectSocket, emitWithAck } from '../../services/socket';

const MAX_MESSAGE_LENGTH = 2000;
const PAGE_SIZE = 30;

const generateClientMessageId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

const formatTime = (dateInput) => {
  if (!dateInput) return '';
  const date = new Date(dateInput);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const formatDateLabel = (dateInput) => {
  if (!dateInput) return '';
  const date = new Date(dateInput);
  if (isNaN(date.getTime())) return '';

  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  const isSameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  if (isSameDay(date, today)) return 'Today';
  if (isSameDay(date, yesterday)) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
};

const mergeMessages = (existing = [], incoming = []) => {
  const byKey = new Map();
  for (const msg of [...existing, ...incoming]) {
    if (!msg) continue;
    const key = msg._id ? String(msg._id) : msg.clientMessageId;
    if (!key) continue;
    byKey.set(key, msg);
  }
  return Array.from(byKey.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
};

export const CustomerChatWidget = () => {
  const location = useLocation();
  const { user, isLoading: authLoading } = useAuthStore();

  const [isOpen, setIsOpen] = useState(false);
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [pagination, setPagination] = useState({ hasMore: false, oldestMessageId: null });
  const [isLoadingInitial, setIsLoadingInitial] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [inputText, setInputText] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [supportOnline, setSupportOnline] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);
  const [adminTyping, setAdminTyping] = useState(false);

  const messagesContainerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const lastTypingSentRef = useRef(false);
  const isOpenRef = useRef(isOpen);
  const conversationIdRef = useRef(null);
  const conversationStatusRef = useRef(null);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    conversationIdRef.current = conversation?._id ? String(conversation._id) : null;
    conversationStatusRef.current = conversation?.status || null;
  }, [conversation]);

  const isCustomer = Boolean(user && user.role === 'customer');
  const isAdmin = Boolean(user && user.role === 'admin');
  const unreadCount = conversation?.unreadByCustomer || 0;

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView({ behavior });
    });
  }, []);

  const markAsRead = useCallback(async (convId) => {
    if (!convId) return;
    try {
      setConversation((prev) => (prev ? { ...prev, unreadByCustomer: 0 } : prev));
      if (socketConnected) {
        await emitWithAck('conversation:read', { conversationId: convId });
      } else {
        await messageService.markCustomerRead(convId);
      }
    } catch {
      // Non-fatal
    }
  }, [socketConnected]);

  const loadConversation = useCallback(async ({ silent = false } = {}) => {
    if (!isCustomer) return;
    if (!silent) setIsLoadingInitial(true);
    setErrorBanner('');

    try {
      const data = await messageService.getMyConversation({ limit: PAGE_SIZE });
      setConversation(data.conversation || null);
      setMessages(data.messages || []);
      setPagination(data.pagination || { hasMore: false, oldestMessageId: null });
      if (typeof data.supportOnline === 'boolean') {
        setSupportOnline(data.supportOnline);
      }

      if (data.conversation?._id) {
        if (isOpenRef.current && data.conversation.unreadByCustomer > 0) {
          markAsRead(data.conversation._id);
        }
        if (isOpenRef.current) {
          scrollToBottom('auto');
        }
      }
    } catch (err) {
      setErrorBanner(err.customMessage || 'Could not load your support conversation.');
    } finally {
      if (!silent) setIsLoadingInitial(false);
    }
  }, [isCustomer, markAsRead, scrollToBottom]);

  // Reset state when user logs out
  useEffect(() => {
    if (!user) {
      disconnectSocket();
      setConversation(null);
      setMessages([]);
      setPagination({ hasMore: false, oldestMessageId: null });
      setSocketConnected(false);
      setSupportOnline(false);
      setAdminTyping(false);
      setErrorBanner('');
      hasConnectedOnceRef.current = false;
    }
  }, [user]);

  // Connect Socket.IO and fetch initial conversation for logged-in customer
  useEffect(() => {
    if (!isCustomer) return;

    loadConversation();

    const socket = connectSocket();

    const handleConnect = () => {
      setSocketConnected(true);
      if (conversationIdRef.current) {
        socket.emit('conversation:join', { conversationId: conversationIdRef.current });
      }
      // On reconnection (after initial connect), re-sync message history from MongoDB
      if (hasConnectedOnceRef.current) {
        loadConversation({ silent: true });
      }
      hasConnectedOnceRef.current = true;
    };

    const handleDisconnect = () => {
      setSocketConnected(false);
    };

    const handleSupportStatus = (payload) => {
      setSupportOnline(Boolean(payload?.online));
    };

    const handleNewMessage = (payload) => {
      const incomingMsg = payload?.message;
      const updatedConv = payload?.conversation;
      if (!incomingMsg || !updatedConv) return;

      const currentConvId = conversationIdRef.current;
      const incomingConvId = String(updatedConv._id);

      // Accept if it belongs to current conversation, customer has no conversation yet,
      // or an admin initiated a new active thread while an older resolved one was displayed
      const isReplacingResolved =
        conversationStatusRef.current === 'resolved' &&
        updatedConv.status !== 'resolved' &&
        currentConvId !== incomingConvId;

      if (!currentConvId || currentConvId === incomingConvId || isReplacingResolved) {
        if ((!currentConvId || isReplacingResolved) && socket.connected) {
          socket.emit('conversation:join', { conversationId: incomingConvId });
        }
        setConversation(updatedConv);
        setMessages((prev) =>
          isReplacingResolved ? [incomingMsg] : mergeMessages(prev, [incomingMsg])
        );
        setAdminTyping(false);

        if (isOpenRef.current) {
          scrollToBottom('smooth');
          if (incomingMsg.senderRole === 'admin') {
            emitWithAck('conversation:read', { conversationId: incomingConvId }).catch(() => {
              messageService.markCustomerRead(incomingConvId).catch(() => {});
            });
            setConversation((prev) => (prev ? { ...prev, unreadByCustomer: 0 } : prev));
          }
        }
      }
    };

    const handleConversationUpdated = (payload) => {
      const updatedConv = payload?.conversation;
      if (!updatedConv) return;
      if (!conversationIdRef.current || String(updatedConv._id) === conversationIdRef.current) {
        setConversation((prev) => ({
          ...updatedConv,
          unreadByCustomer: isOpenRef.current ? 0 : updatedConv.unreadByCustomer,
        }));
      }
    };

    const handleMessageRead = (payload) => {
      if (!payload?.conversationId || payload.conversationId !== conversationIdRef.current) return;
      if (payload.readerRole === 'admin') {
        setMessages((prev) =>
          prev.map((m) =>
            m.senderRole === 'customer' ? { ...m, isRead: true, readAt: payload.readAt || m.readAt } : m
          )
        );
      }
    };

    const handleTyping = (payload) => {
      if (payload?.role !== 'admin') return;
      if (payload?.conversationId !== conversationIdRef.current) return;
      setAdminTyping(Boolean(payload.isTyping));
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('support:status', handleSupportStatus);
    socket.on('message:new', handleNewMessage);
    socket.on('conversation:updated', handleConversationUpdated);
    socket.on('message:read', handleMessageRead);
    socket.on('user:typing', handleTyping);

    if (socket.connected) {
      handleConnect();
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('support:status', handleSupportStatus);
      socket.off('message:new', handleNewMessage);
      socket.off('conversation:updated', handleConversationUpdated);
      socket.off('message:read', handleMessageRead);
      socket.off('user:typing', handleTyping);
    };
  }, [isCustomer, loadConversation, scrollToBottom]);

  // Mark messages read & scroll to bottom when opening chat window
  useEffect(() => {
    if (!isOpen || !isCustomer) return;

    if (conversation?._id) {
      if (socketConnected) {
        emitWithAck('conversation:join', { conversationId: conversation._id }).catch(() => {});
      }
      if (conversation.unreadByCustomer > 0) {
        markAsRead(conversation._id);
      }
    }

    scrollToBottom('auto');
    const timer = setTimeout(() => inputRef.current?.focus(), 120);
    return () => clearTimeout(timer);
  }, [isOpen, isCustomer, conversation?._id, conversation?.unreadByCustomer, socketConnected, markAsRead, scrollToBottom]);

  const handleLoadOlder = async () => {
    if (!conversation?._id || isLoadingOlder || !pagination.hasMore) return;
    const container = messagesContainerRef.current;
    const previousScrollHeight = container?.scrollHeight || 0;

    setIsLoadingOlder(true);
    try {
      const beforeCursor = messages[0]?._id || pagination.oldestMessageId;
      const data = await messageService.getCustomerMessages(conversation._id, {
        limit: PAGE_SIZE,
        before: beforeCursor,
      });

      setMessages((prev) => mergeMessages(data.messages || [], prev));
      setPagination(data.pagination || { hasMore: false });

      requestAnimationFrame(() => {
        if (container) {
          container.scrollTop = container.scrollHeight - previousScrollHeight;
        }
      });
    } catch (err) {
      setErrorBanner(err.customMessage || 'Failed to load older messages.');
    } finally {
      setIsLoadingOlder(false);
    }
  };

  const emitTypingState = useCallback((isTyping) => {
    if (!socketConnected || !conversationIdRef.current) return;
    if (lastTypingSentRef.current === isTyping) return;
    lastTypingSentRef.current = isTyping;
    const socket = connectSocket();
    socket?.emit('conversation:typing', {
      conversationId: conversationIdRef.current,
      isTyping,
    });
  }, [socketConnected]);

  const handleInputChange = (e) => {
    const val = e.target.value;
    if (val.length <= MAX_MESSAGE_LENGTH) {
      setInputText(val);
    }

    if (conversationIdRef.current && conversation?.status !== 'resolved') {
      emitTypingState(val.trim().length > 0);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        emitTypingState(false);
      }, 2000);
    }
  };

  const handleSendMessage = async (e) => {
    if (e) e.preventDefault();
    if (!isCustomer || isSending) return;

    const trimmed = inputText.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_MESSAGE_LENGTH) {
      setErrorBanner(`Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`);
      return;
    }

    setErrorBanner('');
    setIsSending(true);
    emitTypingState(false);

    const clientMessageId = generateClientMessageId();
    const targetConversationId =
      conversation && conversation.status !== 'resolved' ? conversation._id : conversation?._id || undefined;

    try {
      let result;
      if (socketConnected) {
        const ack = await emitWithAck('message:send', {
          conversationId: targetConversationId,
          message: trimmed,
          clientMessageId,
        });
        result = ack.data;
      } else {
        result = await messageService.sendCustomerMessage({
          conversationId: targetConversationId,
          message: trimmed,
          clientMessageId,
        });
      }

      if (result?.conversation) {
        setConversation(result.conversation);
      }
      if (result?.message) {
        setMessages((prev) => mergeMessages(prev, [result.message]));
      }
      setInputText('');
      scrollToBottom('smooth');
    } catch (err) {
      // Fallback to REST if socket timed out or disconnected mid-send
      if (socketConnected && err.message?.includes('Socket')) {
        try {
          const fallback = await messageService.sendCustomerMessage({
            conversationId: targetConversationId,
            message: trimmed,
            clientMessageId,
          });
          if (fallback?.conversation) setConversation(fallback.conversation);
          if (fallback?.message) setMessages((prev) => mergeMessages(prev, [fallback.message]));
          setInputText('');
          scrollToBottom('smooth');
          setIsSending(false);
          return;
        } catch (restErr) {
          setErrorBanner(restErr.customMessage || 'Failed to send message. Please try again.');
        }
      } else {
        setErrorBanner(err.customMessage || err.message || 'Failed to send message. Please try again.');
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleReopenConversation = async () => {
    if (!conversation?._id || isActionLoading) return;
    setIsActionLoading(true);
    setErrorBanner('');
    try {
      const data = await messageService.reopenConversation(conversation._id);
      if (data?.conversation) {
        setConversation(data.conversation);
      }
      inputRef.current?.focus();
    } catch (err) {
      setErrorBanner(err.customMessage || 'Failed to reopen conversation.');
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleStartNewConversation = async () => {
    if (isActionLoading) return;
    setIsActionLoading(true);
    setErrorBanner('');
    try {
      const data = await messageService.startNewConversation();
      setConversation(data.conversation);
      setMessages(data.messages || []);
      setPagination(data.pagination || { hasMore: false });
      if (socketConnected && data.conversation?._id) {
        emitWithAck('conversation:join', { conversationId: data.conversation._id }).catch(() => {});
      }
      inputRef.current?.focus();
    } catch (err) {
      setErrorBanner(err.customMessage || 'Failed to start a new conversation.');
    } finally {
      setIsActionLoading(false);
    }
  };

  // Group messages with date dividers
  const renderedItems = useMemo(() => {
    const items = [];
    let lastDateLabel = '';
    for (const msg of messages) {
      const dateLabel = formatDateLabel(msg.createdAt);
      if (dateLabel && dateLabel !== lastDateLabel) {
        items.push({ type: 'date', id: `date_${dateLabel}_${msg._id}`, label: dateLabel });
        lastDateLabel = dateLabel;
      }
      items.push({ type: 'message', id: String(msg._id || msg.clientMessageId), msg });
    }
    return items;
  }, [messages]);

  const isResolved = conversation?.status === 'resolved';

  return (
    <>
      {/* Floating Chat Trigger Button */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="Open Customer Support Chat"
          className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 group flex items-center gap-2.5 rounded-full bg-orange-500 hover:bg-orange-600 text-white shadow-xl shadow-orange-500/30 p-3.5 sm:px-4 sm:py-3.5 transition-all duration-200 hover:scale-105 active:scale-95"
        >
          <div className="relative flex items-center justify-center">
            <MessageCircle className="w-6 h-6" strokeWidth={2.2} />
            {isCustomer && unreadCount > 0 && (
              <span className="absolute -top-2 -right-2 min-w-[20px] h-5 px-1 rounded-full bg-black text-white text-[10px] font-black flex items-center justify-center border-2 border-white shadow-sm">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </div>
          <span className="hidden sm:inline text-xs font-extrabold tracking-wide pr-0.5">
            Support
          </span>
        </button>
      )}

      {/* Floating Chat Window */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="Nepal Protein Customer Support"
          className="fixed inset-x-3 bottom-3 top-16 sm:inset-auto sm:bottom-6 sm:right-6 sm:w-[390px] sm:h-[560px] max-h-[calc(100dvh-4.75rem)] sm:max-h-[calc(100dvh-3rem)] z-40 flex flex-col bg-white border border-slate-200 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-4"
        >
          {/* Header */}
          <div className="bg-black text-white px-4 py-3.5 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-orange-500 text-white font-black font-display text-sm flex items-center justify-center shadow-md shadow-orange-500/30 shrink-0">
                NP
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-extrabold text-white truncate">Customer Support</h2>
                  {conversation?.status && (
                    <span
                      className={`text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded-full ${
                        conversation.status === 'resolved'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : conversation.status === 'pending'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-orange-500/20 text-orange-300'
                      }`}
                    >
                      {conversation.status}
                    </span>
                  )}
                </div>

                {isCustomer ? (
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-300">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        !socketConnected
                          ? 'bg-amber-400 animate-pulse'
                          : supportOnline
                          ? 'bg-emerald-400'
                          : 'bg-slate-400'
                      }`}
                    />
                    <span className="truncate">
                      {!socketConnected
                        ? 'Reconnecting...'
                        : supportOnline
                        ? 'Support Online'
                        : 'Offline · Reply saved'}
                    </span>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-300 truncate">Nepal Protein Help Desk</p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="p-1.5 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition"
              aria-label="Close customer support chat"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          {authLoading ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3 bg-slate-50">
              <Loader2 className="w-7 h-7 text-orange-500 animate-spin" />
              <p className="text-xs text-slate-500 font-medium">Checking your session...</p>
            </div>
          ) : !user ? (
            /* Unauthenticated Visitor Prompt (No guest messaging) */
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-4 bg-slate-50">
              <div className="w-14 h-14 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center">
                <Lock className="w-7 h-7" />
              </div>
              <div className="space-y-1.5 max-w-xs">
                <h3 className="text-base font-extrabold text-slate-900">
                  Log in to message Customer Support
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  For order privacy and persistent support history, messaging is available exclusively to signed-in Nepal Protein customers.
                </p>
              </div>
              <div className="w-full max-w-xs space-y-2.5 pt-1">
                <Link
                  to="/login"
                  state={{ from: location }}
                  onClick={() => setIsOpen(false)}
                  className="block w-full py-2.5 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold shadow-orange-sm transition text-center"
                >
                  Log In to Continue
                </Link>
                <Link
                  to="/register"
                  onClick={() => setIsOpen(false)}
                  className="block w-full py-2.5 px-4 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-800 text-xs font-bold transition text-center"
                >
                  Create Customer Account
                </Link>
              </div>
            </div>
          ) : isAdmin ? (
            /* Admin logged in on storefront */
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-4 bg-slate-50">
              <div className="w-14 h-14 rounded-2xl bg-slate-900 text-orange-400 flex items-center justify-center">
                <LayoutDashboard className="w-7 h-7" />
              </div>
              <div className="space-y-1.5 max-w-xs">
                <h3 className="text-base font-extrabold text-slate-900">
                  Signed in as Administrator
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Respond to customer inquiries and manage support threads directly from the Admin Messages inbox.
                </p>
              </div>
              <Link
                to="/admin/messages"
                onClick={() => setIsOpen(false)}
                className="py-2.5 px-5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold shadow-orange-sm transition"
              >
                Open Admin Messages
              </Link>
            </div>
          ) : (
            /* Authenticated Customer Chat Area */
            <>
              {/* Connection / Error Notices */}
              {!socketConnected && (
                <div className="px-3.5 py-2 bg-amber-50 border-b border-amber-200 text-amber-800 text-[11px] font-medium flex items-center gap-2 shrink-0">
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span>Live connection interrupted. Messages will still send and sync automatically.</span>
                </div>
              )}

              {errorBanner && (
                <div className="px-3.5 py-2 bg-rose-50 border-b border-rose-200 text-rose-700 text-[11px] font-medium flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{errorBanner}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setErrorBanner('')}
                    className="text-rose-500 hover:text-rose-800 font-bold"
                    aria-label="Dismiss error"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Messages Scroll Area */}
              <div
                ref={messagesContainerRef}
                className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3 bg-slate-50/80"
              >
                {isLoadingInitial ? (
                  <div className="h-full flex flex-col items-center justify-center gap-2.5 text-slate-400">
                    <Loader2 className="w-6 h-6 text-orange-500 animate-spin" />
                    <span className="text-xs font-medium">Loading messages...</span>
                  </div>
                ) : (
                  <>
                    {/* Load Older Messages */}
                    {pagination.hasMore && (
                      <div className="flex justify-center pb-1">
                        <button
                          type="button"
                          onClick={handleLoadOlder}
                          disabled={isLoadingOlder}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white border border-slate-200 hover:border-orange-300 text-[11px] font-semibold text-slate-600 hover:text-orange-600 shadow-sm transition disabled:opacity-50"
                        >
                          {isLoadingOlder ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <ChevronUp className="w-3 h-3" />
                          )}
                          <span>{isLoadingOlder ? 'Loading...' : 'Load older messages'}</span>
                        </button>
                      </div>
                    )}

                    {/* Empty State */}
                    {messages.length === 0 ? (
                      <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center px-4 space-y-3">
                        <div className="w-12 h-12 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center">
                          <MessageCircle className="w-6 h-6" />
                        </div>
                        <div className="space-y-1">
                          <p className="text-sm font-bold text-slate-900">
                            Hello! Welcome to Nepal Protein. How can we help you today?
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Ask us about whey protein authenticity, dosage, orders, or delivery across Nepal.
                          </p>
                        </div>
                      </div>
                    ) : (
                      renderedItems.map((item) => {
                        if (item.type === 'date') {
                          return (
                            <div key={item.id} className="flex justify-center my-2">
                              <span className="px-2.5 py-0.5 rounded-full bg-slate-200/80 text-slate-600 text-[10px] font-semibold">
                                {item.label}
                              </span>
                            </div>
                          );
                        }

                        const { msg } = item;
                        const isMine = msg.senderRole === 'customer';

                        return (
                          <div
                            key={item.id}
                            className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                          >
                            {!isMine && (
                              <span className="text-[10px] font-bold text-slate-500 mb-0.5 ml-1">
                                Nepal Protein Support
                              </span>
                            )}
                            <div
                              className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words shadow-sm ${
                                isMine
                                  ? 'bg-orange-500 text-white rounded-br-sm'
                                  : 'bg-white text-slate-800 border border-slate-200 rounded-bl-sm'
                              }`}
                            >
                              {msg.message}
                            </div>
                            <div
                              className={`flex items-center gap-1 mt-1 px-1 text-[10px] text-slate-400 ${
                                isMine ? 'justify-end' : 'justify-start'
                              }`}
                            >
                              <span>{formatTime(msg.createdAt)}</span>
                              {isMine &&
                                (msg.isRead ? (
                                  <CheckCheck className="w-3 h-3 text-orange-500" title="Read" />
                                ) : (
                                  <Check className="w-3 h-3 text-slate-400" title="Sent" />
                                ))}
                            </div>
                          </div>
                        );
                      })
                    )}

                    {/* Typing Indicator */}
                    {adminTyping && (
                      <div className="flex items-start">
                        <div className="px-3.5 py-2 rounded-2xl rounded-bl-sm bg-white border border-slate-200 text-[11px] text-slate-500 italic shadow-sm">
                          Support is typing...
                        </div>
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </>
                )}
              </div>

              {/* Resolved Banner or Message Composer */}
              {isResolved ? (
                <div className="p-3.5 bg-white border-t border-slate-200 space-y-2.5 shrink-0">
                  <p className="text-[11px] text-slate-600 text-center font-medium">
                    This conversation was marked as <strong className="text-emerald-600">resolved</strong>.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleReopenConversation}
                      disabled={isActionLoading}
                      className="flex-1 py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reopen</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleStartNewConversation}
                      disabled={isActionLoading}
                      className="flex-1 py-2 px-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-orange-sm transition disabled:opacity-50"
                    >
                      <PlusCircle className="w-3.5 h-3.5" />
                      <span>New Chat</span>
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleSendMessage}
                  className="p-3 bg-white border-t border-slate-200 shrink-0 space-y-1.5"
                >
                  <div className="flex items-end gap-2">
                    <textarea
                      ref={inputRef}
                      rows={1}
                      value={inputText}
                      onChange={handleInputChange}
                      onKeyDown={handleKeyDown}
                      placeholder="Type your message..."
                      maxLength={MAX_MESSAGE_LENGTH}
                      disabled={isLoadingInitial}
                      className="flex-1 resize-none max-h-28 min-h-[40px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:bg-white transition"
                    />
                    <button
                      type="submit"
                      disabled={isSending || !inputText.trim() || isLoadingInitial}
                      aria-label="Send message"
                      className="h-10 w-10 rounded-xl bg-orange-500 hover:bg-orange-600 text-white flex items-center justify-center shadow-orange-sm transition disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 shrink-0"
                    >
                      {isSending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <div className="flex items-center justify-between px-1 text-[10px] text-slate-400">
                    <span>Enter to send · Shift+Enter for new line</span>
                    {inputText.length > 1600 && (
                      <span className={inputText.length >= MAX_MESSAGE_LENGTH ? 'text-rose-500 font-bold' : ''}>
                        {inputText.length}/{MAX_MESSAGE_LENGTH}
                      </span>
                    )}
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
};
