const CHANNEL_NAME = 'tomato-live-tab-sync';

type TabSyncMessage = { type: 'menu:updated'; restaurantId?: string };

/** Notify open tabs that a restaurant menu changed so customer views refresh immediately. */
export function broadcastMenuUpdated(restaurantId?: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.postMessage({ type: 'menu:updated', restaurantId } satisfies TabSyncMessage);
    channel.close();
  } catch {
    // Ignore environments without BroadcastChannel
  }
}

/** Subscribe to menu updates from other open tabs. */
export function subscribeMenuUpdated(onUpdate: (restaurantId?: string) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<TabSyncMessage>) => {
      if (event.data?.type === 'menu:updated') {
        onUpdate(event.data.restaurantId);
      }
    };
  } catch {
    return () => undefined;
  }

  return () => {
    channel?.close();
  };
}
