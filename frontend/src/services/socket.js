import { io } from 'socket.io-client';
import api from './api';

let socketInstance = null;
let inMemorySocketToken = null;
let tokenFetchedAt = 0;
const TOKEN_TTL_MS = 45 * 60 * 1000; // Refresh token every 45 mins (server issues 1h TTL)

/**
 * Resolve the Socket.IO server URL from VITE_SOCKET_URL or VITE_API_BASE_URL.
 * Never hardcodes localhost in production.
 */
export const resolveSocketUrl = () => {
  const explicitSocketUrl = import.meta.env.VITE_SOCKET_URL;
  if (explicitSocketUrl && explicitSocketUrl.trim() !== '') {
    return explicitSocketUrl.trim().replace(/\/+$/, '');
  }

  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL;
  if (apiBaseUrl && apiBaseUrl.trim() !== '') {
    const clean = apiBaseUrl.trim().replace(/\/+$/, '');
    return clean.endsWith('/api') ? clean.slice(0, -4) : clean;
  }

  // Fallback to same-origin (handled by Vite dev proxy or same-origin deployment)
  return undefined;
};

/**
 * Fetch a short-lived Socket.IO handshake token in memory via the httpOnly cookie session.
 * Never persists tokens to localStorage or sessionStorage.
 */
const fetchSocketToken = async (forceRefresh = false) => {
  const now = Date.now();
  if (!forceRefresh && inMemorySocketToken && now - tokenFetchedAt < TOKEN_TTL_MS) {
    return inMemorySocketToken;
  }

  try {
    const res = await api.get('/messages/socket-token');
    if (res.data?.token) {
      inMemorySocketToken = res.data.token;
      tokenFetchedAt = Date.now();
      return inMemorySocketToken;
    }
  } catch {
    inMemorySocketToken = null;
  }
  return null;
};

export const clearSocketToken = () => {
  inMemorySocketToken = null;
  tokenFetchedAt = 0;
};

/**
 * Get or initialize the authenticated Socket.IO client singleton
 */
export const connectSocket = () => {
  if (socketInstance) {
    if (!socketInstance.connected) {
      socketInstance.connect();
    }
    return socketInstance;
  }

  const url = resolveSocketUrl();

  socketInstance = io(url, {
    withCredentials: true,
    transports: ['websocket', 'polling'],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
    timeout: 15000,
    auth: async (cb) => {
      const token = await fetchSocketToken();
      cb(token ? { token } : {});
    },
  });

  // If authentication fails (e.g. stale in-memory token), refresh token on next reconnect
  socketInstance.on('connect_error', async () => {
    clearSocketToken();
  });

  return socketInstance;
};

export const getSocket = () => socketInstance;

export const disconnectSocket = () => {
  clearSocketToken();
  if (socketInstance) {
    socketInstance.removeAllListeners();
    socketInstance.disconnect();
    socketInstance = null;
  }
};

/**
 * Emit a Socket.IO event with a Promise-based acknowledgment and timeout
 */
export const emitWithAck = (event, payload, timeoutMs = 8000) => {
  return new Promise((resolve, reject) => {
    const socket = socketInstance;
    if (!socket || !socket.connected) {
      return reject(new Error('Socket not connected'));
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Socket acknowledgment timeout'));
      }
    }, timeoutMs);

    socket.emit(event, payload, (response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (response && response.ok === false) {
        reject(new Error(response.message || 'Socket action failed'));
      } else {
        resolve(response);
      }
    });
  });
};
