import { useEffect, useRef, useState } from 'react';
import { subscribeSocketOrderSync } from '../api/socket';
import { subscribeToOrdersLiveSync } from '../api/tracking.api';
import { useAuthStore } from '../store/authStore';
import type { LiveOrderSyncEvent } from '../types/api';

/**
 * Subscribe to real-time role-scoped order & dispatch offer updates over both Socket.IO
 * and SSE (`GET /api/orders/stream`), deduplicating duplicate deliveries per event.
 */
export function useOrdersLiveSync(onUpdate: (event: LiveOrderSyncEvent) => void): boolean {
  const token = useAuthStore((s) => s.token);
  const [sseConnected, setSseConnected] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const callbackRef = useRef(onUpdate);
  callbackRef.current = onUpdate;

  const seenRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!token) {
      setSseConnected(false);
      setWsConnected(false);
      return;
    }

    const handleEvent = (event: LiveOrderSyncEvent) => {
      const key = `${event.type}:${event.orderId}:${event.status}:${event.paymentStatus}:${event.timestamp}`;
      const now = Date.now();
      if (seenRef.current.has(key)) {
        return;
      }
      seenRef.current.set(key, now);
      if (seenRef.current.size > 100) {
        for (const [k, ts] of seenRef.current.entries()) {
          if (now - ts > 30_000) {
            seenRef.current.delete(k);
          }
        }
      }
      callbackRef.current(event);
    };

    const unsubSse = subscribeToOrdersLiveSync({
      onConnected: setSseConnected,
      onUpdate: handleEvent,
    });

    const unsubWs = subscribeSocketOrderSync({
      onConnectionChange: setWsConnected,
      onUpdate: handleEvent,
    });

    return () => {
      unsubSse();
      unsubWs();
    };
  }, [token]);

  return wsConnected || sseConnected;
}
