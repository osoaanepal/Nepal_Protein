import { create } from 'zustand';

const MAX_SEEN_IDS = 500;
const seenMessageIds = new Set();

export const useAdminMessageStore = create((set) => ({
  unreadConversations: 0,
  unreadMessages: 0,
  activeConversationId: null,
  socketConnected: false,
  toastNotification: null,

  setUnreadSummary: (summary = {}) =>
    set({
      unreadConversations: Number(summary.unreadConversations) || 0,
      unreadMessages: Number(summary.unreadMessages) || 0,
    }),

  setActiveConversationId: (conversationId) =>
    set({ activeConversationId: conversationId ? String(conversationId) : null }),

  setSocketConnected: (connected) => set({ socketConnected: Boolean(connected) }),

  pushMessageToast: ({ message, conversation }) => {
    if (!message?._id || !conversation?._id) return;
    const msgId = String(message._id);
    if (seenMessageIds.has(msgId)) return;

    // Prevent unbounded memory growth
    if (seenMessageIds.size >= MAX_SEEN_IDS) {
      const firstKey = seenMessageIds.values().next().value;
      if (firstKey) seenMessageIds.delete(firstKey);
    }
    seenMessageIds.add(msgId);

    set((state) => {
      // Do not pop toast if admin is currently viewing this exact conversation
      if (state.activeConversationId === String(conversation._id)) {
        return state;
      }

      return {
        toastNotification: {
          id: msgId,
          conversationId: String(conversation._id),
          customerName: conversation.customer?.name || 'Customer',
          customerEmail: conversation.customer?.email || '',
          messageText: message.message,
          createdAt: message.createdAt,
        },
      };
    });
  },

  dismissToast: () => set({ toastNotification: null }),

  reset: () => {
    seenMessageIds.clear();
    set({
      unreadConversations: 0,
      unreadMessages: 0,
      activeConversationId: null,
      socketConnected: false,
      toastNotification: null,
    });
  },
}));
