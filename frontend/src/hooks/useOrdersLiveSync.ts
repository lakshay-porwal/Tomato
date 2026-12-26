import { useEffect, useRef, useState } from 'react';
import { subscribeToOrdersLiveSync } from '../api/tracking.api';
import { useAuthStore } from '../store/authStore';
import type { LiveOrderSyncEvent } from '../types/api';

/**
 * Subscribe to real-time role-scoped order & dispatch offer updates over SSE (`GET /api/orders/stream`)
 * and invoke `onUpdate` whenever any relevant order changes in another tab or process.
 */
export function useOrdersLiveSync(onUpdate: (event: LiveOrderSyncEvent) => void): boolean {
  const token = useAuthStore((s) => s.token);
  const [liveConnected, setLiveConnected] = useState(false);
  const callbackRef = useRef(onUpdate);
  callbackRef.current = onUpdate;

  useEffect(() => {
    if (!token) {
      setLiveConnected(false);
      return;
    }

    return subscribeToOrdersLiveSync({
      onConnected: setLiveConnected,
      onUpdate: (event) => {
        callbackRef.current(event);
      },
    });
  }, [token]);

  return liveConnected;
}
