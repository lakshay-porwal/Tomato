import type {
  ApiErrorEnvelope,
  LiveOrderSyncEvent,
  TrackingHeartbeatEvent,
  TrackingLocationEvent,
  TrackingSnapshot,
  TrackingStatusEvent,
} from '../types/api';
import { API_BASE_URL, ApiClientError, getStoredToken, refreshAccessToken } from './client';
import { isValidUuid } from './restaurants.api';

export type TrackingConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'completed'
  | 'error';

export interface OrderTrackingHandlers {
  onStateChange?: (state: TrackingConnectionState) => void;
  onSnapshot?: (snapshot: TrackingSnapshot) => void;
  onLocation?: (location: TrackingLocationEvent) => void;
  onStatus?: (statusEvent: TrackingStatusEvent) => void;
  onHeartbeat?: (heartbeat: TrackingHeartbeatEvent) => void;
  onError?: (error: ApiClientError) => void;
}

interface ParsedSseEvent {
  id?: string;
  event: string;
  data: string;
  retry?: number;
}

function parseSseBlock(block: string): ParsedSseEvent | null {
  const lines = block.split(/\r?\n/);
  let event = 'message';
  let id: string | undefined;
  let retry: number | undefined;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    const rawValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;

    if (field === 'event') {
      event = value;
    } else if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'id') {
      id = value;
    } else if (field === 'retry') {
      const parsedRetry = Number(value);
      if (Number.isFinite(parsedRetry) && parsedRetry > 0) {
        retry = parsedRetry;
      }
    }
  }

  if (dataLines.length === 0 && retry === undefined) {
    return null;
  }

  return {
    id,
    event,
    data: dataLines.join('\n'),
    retry,
  };
}

/**
 * Connect to `GET /api/orders/:id/track` using `fetch` + `ReadableStream` so Bearer JWT
 * headers can be attached cleanly with automatic reconnection on transient drops.
 */
export function subscribeToOrderTracking(
  orderId: string,
  handlers: OrderTrackingHandlers,
): () => void {
  const trimmed = orderId.trim();
  if (!isValidUuid(trimmed)) {
    const err = new ApiClientError(400, 'VALIDATION_ERROR', 'Order ID must be a valid UUID.');
    handlers.onStateChange?.('error');
    handlers.onError?.(err);
    return () => undefined;
  }

  let stopped = false;
  let controller: AbortController | null = null;
  let reconnectTimer: number | null = null;
  let lastEventId: string | undefined;
  let retryMs = 3000;
  let terminalReached = false;

  const clearTimer = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = (attempt: number) => {
    if (stopped || terminalReached) {
      return;
    }
    const backoffMs = Math.min(15000, retryMs * Math.pow(1.5, Math.min(attempt, 4)));
    handlers.onStateChange?.('reconnecting');
    clearTimer();
    reconnectTimer = window.setTimeout(() => {
      void connect(attempt + 1);
    }, backoffMs);
  };

  const connect = async (attempt: number): Promise<void> => {
    if (stopped || terminalReached) {
      return;
    }

    const token = getStoredToken();
    if (!token) {
      handlers.onStateChange?.('error');
      handlers.onError?.(
        new ApiClientError(401, 'UNAUTHORIZED', 'Authentication token is missing.'),
      );
      return;
    }

    handlers.onStateChange?.(attempt === 0 ? 'connecting' : 'reconnecting');
    controller = new AbortController();

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      };
      if (lastEventId) {
        headers['Last-Event-ID'] = lastEventId;
      }

      const response = await fetch(`${API_BASE_URL}/api/orders/${trimmed}/track`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      if (!response.ok) {
        if (response.status === 401 && attempt === 0) {
          const freshToken = await refreshAccessToken();
          if (freshToken && !stopped && !terminalReached) {
            void connect(attempt + 1);
            return;
          }
        }

        let code = 'TRACKING_ERROR';
        let message = `Failed to connect to tracking stream (${response.status})`;
        try {
          const json = (await response.json()) as ApiErrorEnvelope;
          if (json?.error?.code) {
            code = json.error.code;
          }
          if (json?.error?.message) {
            message = json.error.message;
          }
        } catch {
          // Ignore non-JSON error body
        }

        const apiErr = new ApiClientError(response.status, code, message);
        // Do not retry auth, permission, or not-found errors
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          handlers.onStateChange?.('error');
          handlers.onError?.(apiErr);
          return;
        }
        throw apiErr;
      }

      if (!response.body) {
        throw new ApiClientError(500, 'STREAM_UNAVAILABLE', 'Readable stream not supported');
      }

      handlers.onStateChange?.('connected');
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        let boundaryIdx = buffer.search(/\r?\n\r?\n/);
        while (boundaryIdx !== -1) {
          const rawBlock = buffer.slice(0, boundaryIdx);
          const sepMatch = buffer.slice(boundaryIdx).match(/^\r?\n\r?\n/);
          const sepLength = sepMatch ? sepMatch[0].length : 2;
          buffer = buffer.slice(boundaryIdx + sepLength);

          const parsed = parseSseBlock(rawBlock);
          if (parsed) {
            if (parsed.id) {
              lastEventId = parsed.id;
            }
            if (parsed.retry) {
              retryMs = parsed.retry;
            }
            if (parsed.data) {
              try {
                const payload = JSON.parse(parsed.data);
                if (parsed.event === 'snapshot') {
                  const snap = payload as TrackingSnapshot;
                  handlers.onSnapshot?.(snap);
                  if (snap.status === 'DELIVERED' || snap.status === 'CANCELLED') {
                    terminalReached = true;
                  }
                } else if (parsed.event === 'location') {
                  handlers.onLocation?.(payload as TrackingLocationEvent);
                } else if (parsed.event === 'status') {
                  const st = payload as TrackingStatusEvent;
                  handlers.onStatus?.(st);
                  if (st.status === 'DELIVERED' || st.status === 'CANCELLED') {
                    terminalReached = true;
                  }
                } else if (parsed.event === 'heartbeat') {
                  handlers.onHeartbeat?.(payload as TrackingHeartbeatEvent);
                }
              } catch {
                // Ignore malformed event JSON
              }
            }
          }

          boundaryIdx = buffer.search(/\r?\n\r?\n/);
        }
      }

      if (terminalReached) {
        handlers.onStateChange?.('completed');
        return;
      }

      if (!stopped) {
        scheduleReconnect(attempt);
      }
    } catch (error) {
      if (stopped || (error instanceof DOMException && error.name === 'AbortError')) {
        return;
      }
      const normalized =
        error instanceof ApiClientError
          ? error
          : new ApiClientError(0, 'STREAM_DISCONNECTED', 'Live tracking connection interrupted.');
      handlers.onError?.(normalized);
      scheduleReconnect(attempt);
    }
  };

  void connect(0);

  return () => {
    stopped = true;
    clearTimer();
    controller?.abort();
  };
}

/**
 * Subscribe to `GET /api/orders/stream` for real-time role-scoped order and offer updates
 * across browser tabs and devices.
 */
export function subscribeToOrdersLiveSync(handlers: {
  onUpdate: (event: LiveOrderSyncEvent) => void;
  onConnected?: (connected: boolean) => void;
}): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let reconnectTimer: number | null = null;

  const connect = async (attempt: number): Promise<void> => {
    if (stopped) return;
    const token = getStoredToken();
    if (!token) {
      handlers.onConnected?.(false);
      return;
    }

    controller = new AbortController();
    try {
      const response = await fetch(`${API_BASE_URL}/api/orders/stream`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        handlers.onConnected?.(false);
        if (response.status === 401 && attempt === 0) {
          const freshToken = await refreshAccessToken();
          if (freshToken && !stopped) {
            void connect(attempt + 1);
            return;
          }
        }
        if (response.status === 401 || response.status === 403) return;
        throw new Error(`Sync stream HTTP ${response.status}`);
      }

      handlers.onConnected?.(true);
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundaryIdx = buffer.search(/\r?\n\r?\n/);
        while (boundaryIdx !== -1) {
          const rawBlock = buffer.slice(0, boundaryIdx);
          const sepMatch = buffer.slice(boundaryIdx).match(/^\r?\n\r?\n/);
          const sepLength = sepMatch ? sepMatch[0].length : 2;
          buffer = buffer.slice(boundaryIdx + sepLength);

          const parsed = parseSseBlock(rawBlock);
          if (parsed && parsed.event === 'order_update' && parsed.data) {
            try {
              handlers.onUpdate(JSON.parse(parsed.data) as LiveOrderSyncEvent);
            } catch {
              // ignore malformed JSON
            }
          }
          boundaryIdx = buffer.search(/\r?\n\r?\n/);
        }
      }
    } catch {
      handlers.onConnected?.(false);
    }

    if (!stopped) {
      const delay = Math.min(10000, 2000 * Math.pow(1.5, Math.min(attempt, 4)));
      reconnectTimer = window.setTimeout(() => void connect(attempt + 1), delay);
    }
  };

  void connect(0);

  return () => {
    stopped = true;
    handlers.onConnected?.(false);
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    controller?.abort();
  };
}
