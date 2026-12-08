import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  Send,
  Loader2,
  Check,
  CheckCheck,
  MessageCircle,
  ArrowLeft,
  ChevronUp,
  Mail,
  Phone,
  CheckCircle2,
  Clock,
  RotateCcw,
  AlertCircle,
  WifiOff,
  X,
} from 'lucide-react';
import { messageService } from '../../services/messageService';
import { connectSocket, emitWithAck, getSocket } from '../../services/socket';
import { useAdminMessageStore } from '../../store/adminMessageStore';

const MAX_MESSAGE_LENGTH = 2000;
const MESSAGE_PAGE_SIZE = 30;
const CONVERSATION_PAGE_SIZE = 20;

const generateClientMessageId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `adm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

const formatListTime = (dateInput) => {
  if (!dateInput) return '';
  const date = new Date(dateInput);
  if (isNaN(date.getTime())) return '';

  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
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
  const map = new Map();
  for (const msg of [...existing, ...incoming]) {
    if (!msg) continue;
    const key = msg._id ? String(msg._id) : msg.clientMessageId;
    if (!key) continue;
    map.set(key, msg);
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
};

const sortConversations = (list = []) => {
  return [...list].sort((a, b) => {
    const aTime = new Date(a.lastMessageAt || a.updatedAt).getTime();
    const bTime = new Date(b.lastMessageAt || b.updatedAt).getTime();
    return bTime - aTime;
  });
};

const statusBadgeStyles = {
  open: 'bg-orange-500/20 text-orange-300 border-orange-500/30',
  pending: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
  resolved: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
};

export const AdminMessagesPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryConversationId = searchParams.get('conversation');

  const {
    unreadConversations,
    socketConnected,
    setUnreadSummary,
    setActiveConversationId,
  } = useAdminMessageStore();

  const [conversations, setConversations] = useState([]);
  const [convPagination, setConvPagination] = useState({ page: 1, hasNextPage: false, totalItems: 0 });
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [isLoadingMoreList, setIsLoadingMoreList] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const [selectedConversation, setSelectedConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [msgPagination, setMsgPagination] = useState({ hasMore: false, oldestMessageId: null });
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [customerTyping, setCustomerTyping] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');

  const selectedIdRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const replyInputRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const lastTypingSentRef = useRef(false);
  const wasConnectedRef = useRef(socketConnected);

  useEffect(() => {
    const id = selectedConversation?._id ? String(selectedConversation._id) : null;
    selectedIdRef.current = id;
    setActiveConversationId(id);
  }, [selectedConversation, setActiveConversationId]);

  useEffect(() => {
    return () => {
      setActiveConversationId(null);
    };
  }, [setActiveConversationId]);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView({ behavior });
    });
  }, []);

  // Fetch conversations list
  const fetchConversations = useCallback(
    async ({ page = 1, append = false, silent = false } = {}) => {
      if (append) {
        setIsLoadingMoreList(true);
      } else if (!silent) {
        setIsLoadingList(true);
      }

      try {
        const params = {
          page,
          limit: CONVERSATION_PAGE_SIZE,
        };
        if (statusFilter !== 'all') params.status = statusFilter;
        if (debouncedSearch) params.search = debouncedSearch;

        const data = await messageService.getAdminConversations(params);
        const incoming = data.conversations || [];

        setConversations((prev) => {
          if (!append) return sortConversations(incoming);
          const map = new Map();
          for (const item of [...prev, ...incoming]) {
            map.set(String(item._id), item);
          }
          return sortConversations(Array.from(map.values()));
        });
        setConvPagination(data.pagination || { page, hasNextPage: false, totalItems: incoming.length });
        if (data.unreadSummary) {
          setUnreadSummary(data.unreadSummary);
        }
      } catch (err) {
        setErrorBanner(err.customMessage || 'Failed to load conversations.');
      } finally {
        setIsLoadingList(false);
        setIsLoadingMoreList(false);
      }
    },
    [statusFilter, debouncedSearch, setUnreadSummary]
  );

  useEffect(() => {
    fetchConversations({ page: 1, append: false });
  }, [fetchConversations]);

  // Mark conversation as read by admin
  const markConversationAsRead = useCallback(
    async (convId) => {
      if (!convId) return;
      try {
        let result;
        if (socketConnected) {
          const ack = await emitWithAck('conversation:read', { conversationId: convId });
          result = ack.data;
        } else {
          result = await messageService.markAdminRead(convId);
        }

        if (result?.conversation) {
          setSelectedConversation((prev) =>
            prev && String(prev._id) === String(convId) ? result.conversation : prev
          );
          setConversations((prev) =>
            prev.map((c) => (String(c._id) === String(convId) ? result.conversation : c))
          );
        }
        if (result?.unreadSummary) {
          setUnreadSummary(result.unreadSummary);
        }
      } catch {
        // Fallback REST attempt if socket failed
        try {
          const result = await messageService.markAdminRead(convId);
          if (result?.unreadSummary) setUnreadSummary(result.unreadSummary);
        } catch {
          // Non-fatal
        }
      }
    },
    [socketConnected, setUnreadSummary]
  );

  // Select and open a conversation
  const openConversation = useCallback(
    async (convOrId, { updateUrl = true } = {}) => {
      const convId = typeof convOrId === 'string' ? convOrId : String(convOrId._id);
      if (!convId) return;

      const prevId = selectedIdRef.current;
      const socket = getSocket();
      if (prevId && prevId !== convId && socket?.connected) {
        socket.emit('conversation:leave', { conversationId: prevId });
      }

      if (typeof convOrId === 'object') {
        setSelectedConversation(convOrId);
      }

      if (updateUrl) {
        setSearchParams({ conversation: convId }, { replace: true });
      }

      setIsLoadingChat(true);
      setCustomerTyping(false);
      setErrorBanner('');

      try {
        const data = await messageService.getAdminConversationDetail(convId, {
          limit: MESSAGE_PAGE_SIZE,
        });
        setSelectedConversation(data.conversation);
        setMessages(data.messages || []);
        setMsgPagination(data.pagination || { hasMore: false, oldestMessageId: null });

        // Ensure a newly initiated or opened conversation is visible in the left inbox panel
        if (data.conversation?._id) {
          setConversations((prev) => {
            const exists = prev.some(
              (c) => String(c._id) === String(data.conversation._id)
            );
            if (exists) return prev;
            if (statusFilter !== 'all' && data.conversation.status !== statusFilter) {
              return prev;
            }
            if (debouncedSearch) return prev;
            return sortConversations([data.conversation, ...prev]);
          });
        }

        if (socket?.connected) {
          socket.emit('conversation:join', { conversationId: convId });
        }

        if (data.conversation?.unreadByAdmin > 0) {
          await markConversationAsRead(convId);
        }

        scrollToBottom('auto');
      } catch (err) {
        setErrorBanner(err.customMessage || 'Failed to load conversation history.');
      } finally {
        setIsLoadingChat(false);
      }
    },
    [markConversationAsRead, scrollToBottom, setSearchParams, statusFilter, debouncedSearch]
  );

  // Focus reply composer reliably once conversation finishes loading
  useEffect(() => {
    if (selectedConversation?._id && !isLoadingChat) {
      const timer = setTimeout(() => {
        replyInputRef.current?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [selectedConversation?._id, isLoadingChat]);

  // Open conversation referenced via URL ?conversation=<id> (e.g. from toast click)
  useEffect(() => {
    if (queryConversationId && queryConversationId !== selectedIdRef.current) {
      openConversation(queryConversationId, { updateUrl: false });
    }
  }, [queryConversationId, openConversation]);

  // Real-time Socket.IO listeners
  useEffect(() => {
    const socket = connectSocket();
    if (!socket) return;

    const handleNewMessage = (payload) => {
      const incomingMsg = payload?.message;
      const updatedConv = payload?.conversation;
      if (!incomingMsg || !updatedConv) return;

      const convId = String(updatedConv._id);
      const isCurrentlyOpen = selectedIdRef.current === convId;

      // Update left panel conversation list cleanly
      setConversations((prev) => {
        const matchesFilter =
          statusFilter === 'all' || updatedConv.status === statusFilter;
        const exists = prev.some((c) => String(c._id) === convId);

        let nextList;
        if (!matchesFilter) {
          nextList = prev.filter((c) => String(c._id) !== convId);
        } else if (exists) {
          nextList = prev.map((c) =>
            String(c._id) === convId
              ? {
                  ...updatedConv,
                  unreadByAdmin: isCurrentlyOpen ? 0 : updatedConv.unreadByAdmin,
                }
              : c
          );
        } else if (!debouncedSearch) {
          nextList = [
            {
              ...updatedConv,
              unreadByAdmin: isCurrentlyOpen ? 0 : updatedConv.unreadByAdmin,
            },
            ...prev,
          ];
        } else {
          nextList = prev;
        }
        return sortConversations(nextList);
      });

      if (isCurrentlyOpen) {
        setSelectedConversation((prev) => ({
          ...(prev || {}),
          ...updatedConv,
          unreadByAdmin: 0,
        }));
        setMessages((prev) => mergeMessages(prev, [incomingMsg]));
        setCustomerTyping(false);
        scrollToBottom('smooth');

        if (incomingMsg.senderRole === 'customer') {
          markConversationAsRead(convId);
        }
      }
    };

    const handleConversationUpdated = (payload) => {
      const updatedConv = payload?.conversation;
      if (!updatedConv) return;
      const convId = String(updatedConv._id);

      setConversations((prev) => {
        const matchesFilter =
          statusFilter === 'all' || updatedConv.status === statusFilter;
        const exists = prev.some((c) => String(c._id) === convId);

        let nextList;
        if (!matchesFilter) {
          nextList = prev.filter((c) => String(c._id) !== convId);
        } else if (exists) {
          nextList = prev.map((c) => (String(c._id) === convId ? updatedConv : c));
        } else {
          nextList = prev;
        }
        return sortConversations(nextList);
      });

      if (selectedIdRef.current === convId) {
        setSelectedConversation((prev) => ({ ...(prev || {}), ...updatedConv }));
      }
    };

    const handleMessageRead = (payload) => {
      if (!payload?.conversationId || payload.conversationId !== selectedIdRef.current) return;
      if (payload.readerRole === 'customer') {
        setMessages((prev) =>
          prev.map((m) =>
            m.senderRole === 'admin' ? { ...m, isRead: true, readAt: payload.readAt || m.readAt } : m
          )
        );
      }
    };

    const handleTyping = (payload) => {
      if (payload?.role !== 'customer') return;
      if (payload?.conversationId !== selectedIdRef.current) return;
      setCustomerTyping(Boolean(payload.isTyping));
    };

    socket.on('message:new', handleNewMessage);
    socket.on('conversation:updated', handleConversationUpdated);
    socket.on('message:read', handleMessageRead);
    socket.on('user:typing', handleTyping);

    return () => {
      socket.off('message:new', handleNewMessage);
      socket.off('conversation:updated', handleConversationUpdated);
      socket.off('message:read', handleMessageRead);
      socket.off('user:typing', handleTyping);
    };
  }, [statusFilter, debouncedSearch, markConversationAsRead, scrollToBottom, socketConnected]);

  // Re-sync inbox & active conversation after socket reconnect
  useEffect(() => {
    if (socketConnected && !wasConnectedRef.current) {
      fetchConversations({ page: 1, append: false, silent: true });
      if (selectedIdRef.current) {
        openConversation(selectedIdRef.current, { updateUrl: false });
      }
    }
    wasConnectedRef.current = socketConnected;
  }, [socketConnected, fetchConversations, openConversation]);

  const handleLoadOlderMessages = async () => {
    if (!selectedConversation?._id || isLoadingOlder || !msgPagination.hasMore) return;
    const container = messagesContainerRef.current;
    const prevScrollHeight = container?.scrollHeight || 0;

    setIsLoadingOlder(true);
    try {
      const beforeCursor = messages[0]?._id || msgPagination.oldestMessageId;
      const data = await messageService.getAdminConversationDetail(selectedConversation._id, {
        limit: MESSAGE_PAGE_SIZE,
        before: beforeCursor,
      });

      setMessages((prev) => mergeMessages(data.messages || [], prev));
      setMsgPagination(data.pagination || { hasMore: false });

      requestAnimationFrame(() => {
        if (container) {
          container.scrollTop = container.scrollHeight - prevScrollHeight;
        }
      });
    } catch (err) {
      setErrorBanner(err.customMessage || 'Failed to load older messages.');
    } finally {
      setIsLoadingOlder(false);
    }
  };

  const emitTypingState = useCallback(
    (isTyping) => {
      const socket = getSocket();
      if (!socket?.connected || !selectedIdRef.current) return;
      if (lastTypingSentRef.current === isTyping) return;
      lastTypingSentRef.current = isTyping;
      socket.emit('conversation:typing', {
        conversationId: selectedIdRef.current,
        isTyping,
      });
    },
    []
  );

  const handleReplyChange = (e) => {
    const val = e.target.value;
    if (val.length <= MAX_MESSAGE_LENGTH) {
      setReplyText(val);
    }
    if (selectedIdRef.current) {
      emitTypingState(val.trim().length > 0);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => emitTypingState(false), 2000);
    }
  };

  const handleSendReply = async (e) => {
    if (e) e.preventDefault();
    if (!selectedConversation?._id || isSending) return;

    const trimmed = replyText.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_MESSAGE_LENGTH) {
      setErrorBanner(`Reply cannot exceed ${MAX_MESSAGE_LENGTH} characters.`);
      return;
    }

    setErrorBanner('');
    setIsSending(true);
    emitTypingState(false);

    const convId = String(selectedConversation._id);
    const clientMessageId = generateClientMessageId();

    try {
      let result;
      if (socketConnected) {
        const ack = await emitWithAck('message:send', {
          conversationId: convId,
          message: trimmed,
          clientMessageId,
        });
        result = ack.data;
      } else {
        result = await messageService.sendAdminReply(convId, {
          message: trimmed,
          clientMessageId,
        });
      }

      if (result?.conversation) {
        setSelectedConversation(result.conversation);
        setConversations((prev) =>
          sortConversations(
            prev.map((c) => (String(c._id) === convId ? result.conversation : c))
          )
        );
      }
      if (result?.message) {
        setMessages((prev) => mergeMessages(prev, [result.message]));
      }
      setReplyText('');
      scrollToBottom('smooth');
    } catch (err) {
      if (socketConnected && err.message?.includes('Socket')) {
        try {
          const fallback = await messageService.sendAdminReply(convId, {
            message: trimmed,
            clientMessageId,
          });
          if (fallback?.conversation) {
            setSelectedConversation(fallback.conversation);
            setConversations((prev) =>
              sortConversations(
                prev.map((c) => (String(c._id) === convId ? fallback.conversation : c))
              )
            );
          }
          if (fallback?.message) {
            setMessages((prev) => mergeMessages(prev, [fallback.message]));
          }
          setReplyText('');
          scrollToBottom('smooth');
          setIsSending(false);
          return;
        } catch (restErr) {
          setErrorBanner(restErr.customMessage || 'Failed to send reply.');
        }
      } else {
        setErrorBanner(err.customMessage || err.message || 'Failed to send reply.');
      }
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendReply();
    }
  };

  const handleStatusChange = async (nextStatus) => {
    if (!selectedConversation?._id || isUpdatingStatus) return;
    if (selectedConversation.status === nextStatus) return;

    setIsUpdatingStatus(true);
    setErrorBanner('');
    try {
      const data = await messageService.updateConversationStatus(
        selectedConversation._id,
        nextStatus
      );
      if (data?.conversation) {
        setSelectedConversation(data.conversation);
        setConversations((prev) =>
          prev.map((c) =>
            String(c._id) === String(data.conversation._id) ? data.conversation : c
          )
        );
      }
    } catch (err) {
      setErrorBanner(err.customMessage || 'Failed to update conversation status.');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleMobileBack = () => {
    const socket = getSocket();
    if (selectedIdRef.current && socket?.connected) {
      socket.emit('conversation:leave', { conversationId: selectedIdRef.current });
    }
    setSelectedConversation(null);
    setMessages([]);
    setSearchParams({}, { replace: true });
  };

  const renderedItems = useMemo(() => {
    const items = [];
    let lastDate = '';
    for (const msg of messages) {
      const label = formatDateLabel(msg.createdAt);
      if (label && label !== lastDate) {
        items.push({ type: 'date', id: `date_${label}_${msg._id}`, label });
        lastDate = label;
      }
      items.push({ type: 'message', id: String(msg._id || msg.clientMessageId), msg });
    }
    return items;
  }, [messages]);

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-white flex items-center gap-2.5">
            <span>Customer Messages</span>
            {unreadConversations > 0 && (
              <span className="px-2.5 py-0.5 rounded-full bg-orange-500 text-white text-xs font-black">
                {unreadConversations} unread
              </span>
            )}
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Real-time customer support inbox for Nepal Protein buyers
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold border ${
              socketConnected
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                socketConnected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
              }`}
            />
            {socketConnected ? 'Live Connected' : 'Reconnecting...'}
          </span>
        </div>
      </div>

      {/* Error Banner */}
      {errorBanner && (
        <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-2xl text-xs text-rose-300 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner('')}
            className="text-rose-300 hover:text-white"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Two-Column Inbox Container */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl grid grid-cols-1 lg:grid-cols-12 h-[calc(100dvh-13.5rem)] min-h-[520px] max-h-[820px]">
        {/* LEFT PANEL — CONVERSATION LIST */}
        <div
          className={`lg:col-span-4 xl:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col min-h-0 ${
            selectedConversation ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {/* Search & Status Filters */}
          <div className="p-4 border-b border-slate-800 space-y-3 shrink-0 bg-slate-900/95">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search customer name or email..."
                className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {['all', 'open', 'pending', 'resolved'].map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold capitalize transition shrink-0 ${
                    statusFilter === tab
                      ? 'bg-orange-500 text-white shadow-sm'
                      : 'bg-slate-950 text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          {/* Conversation Items */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
            {isLoadingList ? (
              <div className="p-8 text-center space-y-2">
                <Loader2 className="w-6 h-6 text-orange-500 animate-spin mx-auto" />
                <p className="text-xs text-slate-400">Loading conversations...</p>
              </div>
            ) : conversations.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <MessageCircle className="w-8 h-8 text-slate-600 mx-auto" />
                <p className="text-xs font-semibold text-slate-300">No conversations found</p>
                <p className="text-[11px] text-slate-500">
                  {debouncedSearch
                    ? 'Try adjusting your search or filter.'
                    : 'Customer support threads will appear here automatically.'}
                </p>
              </div>
            ) : (
              <>
                {conversations.map((conv) => {
                  const isSelected = selectedConversation?._id === conv._id;
                  const isUnread = (conv.unreadByAdmin || 0) > 0;
                  const customerName = conv.customer?.name || 'Customer';
                  const customerEmail = conv.customer?.email || '';

                  return (
                    <button
                      key={conv._id}
                      type="button"
                      onClick={() => openConversation(conv)}
                      className={`w-full text-left p-4 transition flex items-start gap-3 ${
                        isSelected
                          ? 'bg-slate-800/90 border-l-4 border-l-orange-500'
                          : isUnread
                          ? 'bg-orange-500/5 hover:bg-slate-800/50 border-l-4 border-l-orange-500/70'
                          : 'hover:bg-slate-800/40 border-l-4 border-l-transparent'
                      }`}
                    >
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                          isUnread
                            ? 'bg-orange-500 text-white'
                            : 'bg-slate-800 text-slate-300 border border-slate-700'
                        }`}
                      >
                        {customerName.charAt(0).toUpperCase()}
                      </div>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs truncate ${
                              isUnread ? 'font-black text-white' : 'font-bold text-slate-200'
                            }`}
                          >
                            {customerName}
                          </span>
                          <span className="text-[10px] text-slate-400 shrink-0">
                            {formatListTime(conv.lastMessageAt || conv.updatedAt)}
                          </span>
                        </div>

                        <p className="text-[11px] text-slate-400 truncate">{customerEmail}</p>

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <p
                            className={`text-[11px] truncate ${
                              isUnread ? 'text-white font-semibold' : 'text-slate-400'
                            }`}
                          >
                            {conv.lastMessageSenderRole === 'admin' ? 'You: ' : ''}
                            {conv.lastMessage || 'Started a conversation'}
                          </p>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase border ${
                                statusBadgeStyles[conv.status] || statusBadgeStyles.open
                              }`}
                            >
                              {conv.status}
                            </span>
                            {isUnread && (
                              <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-orange-500 text-white text-[10px] font-black flex items-center justify-center">
                                {conv.unreadByAdmin > 99 ? '99+' : conv.unreadByAdmin}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}

                {convPagination.hasNextPage && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      onClick={() =>
                        fetchConversations({
                          page: (convPagination.currentPage || 1) + 1,
                          append: true,
                        })
                      }
                      disabled={isLoadingMoreList}
                      className="px-4 py-2 rounded-xl bg-slate-950 border border-slate-800 hover:border-orange-500/50 text-xs font-bold text-slate-300 hover:text-white transition disabled:opacity-50"
                    >
                      {isLoadingMoreList ? 'Loading more...' : 'Load more conversations'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* RIGHT PANEL — CHAT WINDOW */}
        <div
          className={`lg:col-span-8 xl:col-span-8 flex flex-col min-h-0 bg-slate-950/60 ${
            selectedConversation ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {!selectedConversation ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
              <div className="w-16 h-16 rounded-2xl bg-slate-900 border border-slate-800 text-orange-500 flex items-center justify-center">
                <MessageCircle className="w-8 h-8" />
              </div>
              <div className="space-y-1 max-w-sm">
                <h2 className="text-base font-bold text-white">Select a customer conversation</h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Choose any thread from the inbox on the left to view complete message history, update ticket status, and reply in real time.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="px-4 sm:px-6 py-3.5 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={handleMobileBack}
                    className="lg:hidden p-2 -ml-1 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition"
                    aria-label="Back to conversations"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>

                  <div className="w-9 h-9 rounded-full bg-orange-500/20 border border-orange-500/30 text-orange-400 font-black flex items-center justify-center text-xs shrink-0">
                    {(selectedConversation.customer?.name || 'C').charAt(0).toUpperCase()}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-white truncate">
                        {selectedConversation.customer?.name || 'Customer'}
                      </h2>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          statusBadgeStyles[selectedConversation.status] || statusBadgeStyles.open
                        }`}
                      >
                        {selectedConversation.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                      <span className="flex items-center gap-1 truncate">
                        <Mail className="w-3 h-3 shrink-0" />
                        {selectedConversation.customer?.email}
                      </span>
                      {selectedConversation.customer?.phone && (
                        <span className="flex items-center gap-1">
                          <Phone className="w-3 h-3 shrink-0" />
                          {selectedConversation.customer.phone}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Conversation Status Controls */}
                <div className="flex items-center gap-2 flex-wrap">
                  {selectedConversation.unreadByAdmin > 0 && (
                    <button
                      type="button"
                      onClick={() => markConversationAsRead(selectedConversation._id)}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                    >
                      Mark Read
                    </button>
                  )}

                  {selectedConversation.status !== 'pending' &&
                    selectedConversation.status !== 'resolved' && (
                      <button
                        type="button"
                        onClick={() => handleStatusChange('pending')}
                        disabled={isUpdatingStatus}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-bold transition disabled:opacity-50"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>Mark Pending</span>
                      </button>
                    )}

                  {selectedConversation.status !== 'resolved' ? (
                    <button
                      type="button"
                      onClick={() => handleStatusChange('resolved')}
                      disabled={isUpdatingStatus}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-bold transition disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Resolve</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleStatusChange('open')}
                      disabled={isUpdatingStatus}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold transition disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reopen</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Offline warning */}
              {!socketConnected && (
                <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 text-amber-300 text-[11px] flex items-center gap-2 shrink-0">
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span>Real-time socket disconnected. Replies will use HTTP and sync on reconnect.</span>
                </div>
              )}

              {/* Messages History */}
              <div
                ref={messagesContainerRef}
                className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3"
              >
                {isLoadingChat ? (
                  <div className="h-full flex flex-col items-center justify-center gap-2 text-slate-400">
                    <Loader2 className="w-7 h-7 text-orange-500 animate-spin" />
                    <span className="text-xs">Loading conversation history...</span>
                  </div>
                ) : (
                  <>
                    {msgPagination.hasMore && (
                      <div className="flex justify-center pb-2">
                        <button
                          type="button"
                          onClick={handleLoadOlderMessages}
                          disabled={isLoadingOlder}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-slate-900 border border-slate-700 hover:border-orange-500/60 text-xs font-semibold text-slate-300 hover:text-white transition disabled:opacity-50"
                        >
                          {isLoadingOlder ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <ChevronUp className="w-3.5 h-3.5" />
                          )}
                          <span>{isLoadingOlder ? 'Loading...' : 'Load older messages'}</span>
                        </button>
                      </div>
                    )}

                    {messages.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-2 text-xs text-slate-400">
                        <p className="font-semibold text-slate-300">
                          No messages in this conversation yet.
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Type a message below to start chatting with{' '}
                          {selectedConversation.customer?.name || 'this customer'}.
                        </p>
                      </div>
                    ) : (
                      renderedItems.map((item) => {
                        if (item.type === 'date') {
                          return (
                            <div key={item.id} className="flex justify-center my-2">
                              <span className="px-3 py-0.5 rounded-full bg-slate-800 text-slate-400 text-[10px] font-semibold">
                                {item.label}
                              </span>
                            </div>
                          );
                        }

                        const { msg } = item;
                        const isAdminMsg = msg.senderRole === 'admin';

                        return (
                          <div
                            key={item.id}
                            className={`flex flex-col ${isAdminMsg ? 'items-end' : 'items-start'}`}
                          >
                            <span className="text-[10px] text-slate-400 mb-0.5 px-1">
                              {isAdminMsg
                                ? msg.sender?.name || 'Admin Support'
                                : selectedConversation.customer?.name || 'Customer'}
                            </span>
                            <div
                              className={`max-w-[82%] sm:max-w-[72%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words shadow-sm ${
                                isAdminMsg
                                  ? 'bg-orange-500 text-white rounded-br-sm'
                                  : 'bg-slate-800 text-slate-100 border border-slate-700 rounded-bl-sm'
                              }`}
                            >
                              {msg.message}
                            </div>
                            <div className="flex items-center gap-1 mt-1 px-1 text-[10px] text-slate-500">
                              <span>{formatTime(msg.createdAt)}</span>
                              {isAdminMsg &&
                                (msg.isRead ? (
                                  <CheckCheck className="w-3 h-3 text-orange-400" title="Seen by customer" />
                                ) : (
                                  <Check className="w-3 h-3 text-slate-500" title="Delivered" />
                                ))}
                            </div>
                          </div>
                        );
                      })
                    )}

                    {customerTyping && (
                      <div className="flex items-start">
                        <div className="px-3.5 py-2 rounded-2xl rounded-bl-sm bg-slate-800 border border-slate-700 text-[11px] text-slate-300 italic">
                          {selectedConversation.customer?.name || 'Customer'} is typing...
                        </div>
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </>
                )}
              </div>

              {/* Reply Composer */}
              <form
                onSubmit={handleSendReply}
                className="p-3.5 sm:p-4 bg-slate-900 border-t border-slate-800 shrink-0 space-y-1.5"
              >
                <div className="flex items-end gap-2.5">
                  <textarea
                    ref={replyInputRef}
                    rows={2}
                    value={replyText}
                    onChange={handleReplyChange}
                    onKeyDown={handleKeyDown}
                    maxLength={MAX_MESSAGE_LENGTH}
                    disabled={isLoadingChat}
                    placeholder={`Reply to ${selectedConversation.customer?.name || 'customer'}...`}
                    className="flex-1 resize-none max-h-32 px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500 transition"
                  />
                  <button
                    type="submit"
                    disabled={isSending || !replyText.trim() || isLoadingChat}
                    className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-orange-500/20 transition disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 shrink-0"
                  >
                    {isSending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <Send className="w-4 h-4" />
                        <span className="hidden sm:inline">Send</span>
                      </>
                    )}
                  </button>
                </div>
                <div className="flex items-center justify-between text-[10px] text-slate-500 px-1">
                  <span>Enter to send · Shift+Enter for new line</span>
                  {replyText.length > 1600 && (
                    <span className={replyText.length >= MAX_MESSAGE_LENGTH ? 'text-rose-400 font-bold' : ''}>
                      {replyText.length}/{MAX_MESSAGE_LENGTH}
                    </span>
                  )}
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
