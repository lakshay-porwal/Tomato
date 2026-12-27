import { io, type Socket } from 'socket.io-client';
import type { LiveOrderSyncEvent } from '../types/api';
import { API_BASE_URL, getStoredToken, refreshAccessToken } from './client';

let socketInstance: Socket | null = null;
let socketToken: string | null = null;
let refreshingSocketAuth = false;

export function getRealtimeSocket(tokenOverride?: string | null): Socket | null {
  const token = tokenOverride ?? getStoredToken();
  if (!token) {
    disconnectRealtimeSocket();
    return null;
  }

  if (socketInstance && socketToken === token) {
    return socketInstance;
  }

  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }

  socketToken = token;
  socketInstance = io(API_BASE_URL, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
  });

  socketInstance.on('connect_error', async (err) => {
    const msg = err?.message?.toLowerCase() ?? '';
    if (
      !refreshingSocketAuth &&
      (msg.includes('expired') || msg.includes('token') || msg.includes('unauthorized'))
    ) {
      refreshingSocketAuth = true;
      try {
        const fresh = await refreshAccessToken();
        if (fresh && socketInstance) {
          socketToken = fresh;
          socketInstance.auth = { token: fresh };
          socketInstance.connect();
        }
      } finally {
        refreshingSocketAuth = false;
      }
    }
  });

  return socketInstance;
}

export function disconnectRealtimeSocket(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
  socketToken = null;
}

export function subscribeSocketOrderSync(handlers: {
  onUpdate: (event: LiveOrderSyncEvent) => void;
  onConnectionChange?: (connected: boolean) => void;
}): () => void {
  const socket = getRealtimeSocket();
  if (!socket) {
    handlers.onConnectionChange?.(false);
    return () => undefined;
  }

  const onConnect = () => handlers.onConnectionChange?.(true);
  const onDisconnect = () => handlers.onConnectionChange?.(false);
  const onSync = (event: LiveOrderSyncEvent) => handlers.onUpdate(event);

  if (socket.connected) {
    handlers.onConnectionChange?.(true);
  }

  socket.on('connect', onConnect);
  socket.on('disconnect', onDisconnect);
  socket.on('order:sync', onSync);

  return () => {
    socket.off('connect', onConnect);
    socket.off('disconnect', onDisconnect);
    socket.off('order:sync', onSync);
  };
}
