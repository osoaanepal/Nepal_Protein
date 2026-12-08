import api from './api';

export const messageService = {
  // Customer endpoints
  getMyConversation: async (params = {}) => {
    const res = await api.get('/messages/my-conversation', { params });
    return res.data.data;
  },

  startNewConversation: async () => {
    const res = await api.post('/messages/start-new');
    return res.data.data;
  },

  reopenConversation: async (conversationId) => {
    const res = await api.post(`/messages/${conversationId}/reopen`);
    return res.data.data;
  },

  getCustomerMessages: async (conversationId, params = {}) => {
    const res = await api.get(`/messages/${conversationId}`, { params });
    return res.data.data;
  },

  sendCustomerMessage: async ({ conversationId, message, clientMessageId }) => {
    const res = await api.post('/messages', {
      conversationId,
      message,
      clientMessageId,
    });
    return res.data.data;
  },

  markCustomerRead: async (conversationId) => {
    const res = await api.post(`/messages/${conversationId}/read`);
    return res.data.data;
  },

  // Admin endpoints
  getAdminUnreadCount: async () => {
    const res = await api.get('/admin/messages/unread-count');
    return res.data.data;
  },

  findOrCreateAdminConversationByCustomer: async (customerId) => {
    const res = await api.post(`/admin/messages/customer/${customerId}`);
    return res.data.data;
  },

  getAdminConversations: async (params = {}) => {
    const res = await api.get('/admin/messages', { params });
    return res.data.data;
  },

  getAdminConversationDetail: async (conversationId, params = {}) => {
    const res = await api.get(`/admin/messages/${conversationId}`, { params });
    return res.data.data;
  },

  sendAdminReply: async (conversationId, { message, clientMessageId }) => {
    const res = await api.post(`/admin/messages/${conversationId}`, {
      message,
      clientMessageId,
    });
    return res.data.data;
  },

  markAdminRead: async (conversationId) => {
    const res = await api.post(`/admin/messages/${conversationId}/read`);
    return res.data.data;
  },

  updateConversationStatus: async (conversationId, status) => {
    const res = await api.patch(`/admin/messages/${conversationId}/status`, { status });
    return res.data.data;
  },
};
