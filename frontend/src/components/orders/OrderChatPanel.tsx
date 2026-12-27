import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Bike, MessageCircle, Send, Store, Users, Wifi } from 'lucide-react';
import { listOrderMessages, sendOrderMessage } from '../../api/chat.api';
import { normalizeApiError } from '../../api/client';
import { getRealtimeSocket } from '../../api/socket';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import type { OrderChatChannel, OrderChatMessageDto, Role } from '../../types/api';
import { formatDateTime } from '../../utils/format';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';

interface OrderChatPanelProps {
  orderId: string;
  riderAssigned: boolean;
  restaurantName?: string;
  riderName?: string | null;
}

interface ChannelTab {
  id: OrderChatChannel;
  label: string;
  icon: typeof Store;
}

function getTabsForRole(role: Role): ChannelTab[] {
  if (role === 'RESTAURANT') {
    return [
      { id: 'CUSTOMER_RESTAURANT', label: 'Customer', icon: Store },
      { id: 'ALL', label: 'Order Group', icon: Users },
    ];
  }
  if (role === 'RIDER') {
    return [
      { id: 'CUSTOMER_RIDER', label: 'Customer', icon: Bike },
      { id: 'ALL', label: 'Order Group', icon: Users },
    ];
  }
  return [
    { id: 'CUSTOMER_RESTAURANT', label: 'Restaurant', icon: Store },
    { id: 'CUSTOMER_RIDER', label: 'Rider', icon: Bike },
    { id: 'ALL', label: 'All (3-Way)', icon: Users },
  ];
}

function roleBadgeTone(role: Role): 'tomato' | 'amber' | 'sky' | 'slate' {
  switch (role) {
    case 'CUSTOMER':
      return 'tomato';
    case 'RESTAURANT':
      return 'amber';
    case 'RIDER':
      return 'sky';
    default:
      return 'slate';
  }
}

export function OrderChatPanel({
  orderId,
  riderAssigned,
  restaurantName,
  riderName,
}: OrderChatPanelProps) {
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const addToast = useToastStore((s) => s.addToast);

  const tabs = useMemo(() => getTabsForRole(user?.role ?? 'CUSTOMER'), [user?.role]);
  const [activeChannel, setActiveChannel] = useState<OrderChatChannel>(tabs[0].id);
  const [messages, setMessages] = useState<OrderChatMessageDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [wsConnected, setWsConnected] = useState(false);
  const [typingRole, setTypingRole] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveChannel(tabs[0].id);
  }, [tabs]);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const history = await listOrderMessages(orderId);
      setMessages(history);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not load order chat',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast, orderId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (!token) return;
    const socket = getRealtimeSocket(token);
    if (!socket) return;

    const joinRoom = () => {
      setWsConnected(true);
      socket.emit('order:join', { orderId });
    };

    const onDisconnect = () => setWsConnected(false);

    const onIncomingMessage = (incoming: OrderChatMessageDto) => {
      if (incoming.orderId !== orderId) return;
      setMessages((prev) => {
        if (prev.some((m) => m.id === incoming.id)) return prev;
        return [...prev, incoming];
      });
    };

    const onTyping = (payload: {
      orderId: string;
      channel: OrderChatChannel;
      senderId: string;
      senderRole: Role;
      isTyping: boolean;
    }) => {
      if (payload.orderId !== orderId || payload.senderId === user?.id) return;
      if (payload.channel !== activeChannel) return;
      if (payload.isTyping) {
        setTypingRole(payload.senderRole.toLowerCase());
        if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = window.setTimeout(() => setTypingRole(null), 2500);
      } else {
        setTypingRole(null);
      }
    };

    if (socket.connected) {
      joinRoom();
    }

    socket.on('connect', joinRoom);
    socket.on('disconnect', onDisconnect);
    socket.on('order:message', onIncomingMessage);
    socket.on('order:typing', onTyping);

    return () => {
      socket.emit('order:leave', { orderId });
      socket.off('connect', joinRoom);
      socket.off('disconnect', onDisconnect);
      socket.off('order:message', onIncomingMessage);
      socket.off('order:typing', onTyping);
      if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    };
  }, [activeChannel, orderId, token, user?.id]);

  const channelMessages = useMemo(
    () => messages.filter((m) => m.channel === activeChannel),
    [activeChannel, messages],
  );

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [channelMessages.length]);

  const riderChatBlocked = activeChannel === 'CUSTOMER_RIDER' && !riderAssigned;

  const handleDraftChange = (val: string) => {
    setDraft(val);
    const socket = getRealtimeSocket(token);
    if (socket?.connected && !riderChatBlocked) {
      socket.emit('order:typing', {
        orderId,
        channel: activeChannel,
        isTyping: val.trim().length > 0,
      });
    }
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || riderChatBlocked || sending) return;

    setSending(true);
    const socket = getRealtimeSocket(token);

    try {
      let sentMessage: OrderChatMessageDto | null = null;

      if (socket?.connected) {
        sentMessage = await new Promise<OrderChatMessageDto>((resolve, reject) => {
          socket
            .timeout(5000)
            .emit(
              'order:message',
              { orderId, channel: activeChannel, body: trimmed },
              (
                err: unknown,
                ack?: { ok?: boolean; message?: OrderChatMessageDto; error?: string },
              ) => {
                if (err) {
                  reject(err);
                  return;
                }
                if (ack?.ok && ack.message) {
                  resolve(ack.message);
                } else {
                  reject(new Error(ack?.error || 'Failed to send message'));
                }
              },
            );
        }).catch(() => null);
      }

      if (!sentMessage) {
        sentMessage = await sendOrderMessage(orderId, {
          channel: activeChannel,
          body: trimmed,
        });
      }

      setMessages((prev) => {
        if (prev.some((m) => m.id === sentMessage!.id)) return prev;
        return [...prev, sentMessage!];
      });
      setDraft('');
      if (socket?.connected) {
        socket.emit('order:typing', {
          orderId,
          channel: activeChannel,
          isTyping: false,
        });
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Message not sent',
        description: normalizeApiError(err).message,
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-tomato-50 text-tomato-600">
            <MessageCircle className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Live Order Chat
            </h2>
            <p className="text-[11px] text-slate-500">
              {activeChannel === 'CUSTOMER_RESTAURANT'
                ? restaurantName
                  ? `Direct chat with ${restaurantName}`
                  : 'Customer ↔ Restaurant'
                : activeChannel === 'CUSTOMER_RIDER'
                  ? riderName
                    ? `Direct chat with ${riderName}`
                    : 'Customer ↔ Assigned Rider'
                  : 'Shared room for Customer, Restaurant & Rider'}
            </p>
          </div>
        </div>
        <Badge tone={wsConnected ? 'fresh' : 'slate'}>
          <Wifi className="h-3 w-3" />
          {wsConnected ? 'Socket.IO Live' : 'Reconnecting'}
        </Badge>
      </div>

      {/* Channel Switcher */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const count = messages.filter((m) => m.channel === tab.id).length;
          const active = activeChannel === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveChannel(tab.id);
                setTypingRole(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                active
                  ? 'border-tomato-500 bg-tomato-500 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
              {count > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Messages Feed */}
      <div className="mt-3 h-64 space-y-2.5 overflow-y-auto rounded-2xl border border-slate-100 bg-cream-50/70 p-3">
        {loading ? (
          <p className="py-8 text-center text-xs text-slate-500">Loading messages...</p>
        ) : riderChatBlocked ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4">
            <Bike className="h-6 w-6 text-slate-400" />
            <p className="mt-2 text-xs font-semibold text-slate-700">
              Rider not assigned yet
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Once a rider accepts this order, you can chat with them live here. You can still message the restaurant right now.
            </p>
          </div>
        ) : channelMessages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4">
            <MessageCircle className="h-6 w-6 text-slate-300" />
            <p className="mt-2 text-xs font-semibold text-slate-600">No messages yet</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Send a message below for instant updates on this order.
            </p>
          </div>
        ) : (
          channelMessages.map((msg) => {
            const isMine = msg.senderId === user?.id;
            return (
              <div key={msg.id} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                  <span className="font-semibold text-slate-700">
                    {isMine ? 'You' : msg.senderName}
                  </span>
                  <Badge tone={roleBadgeTone(msg.senderRole)}>{msg.senderRole}</Badge>
                  <span>{formatDateTime(msg.createdAt)}</span>
                </div>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed shadow-xs ${
                    isMine
                      ? 'rounded-tr-sm bg-tomato-500 text-white'
                      : 'rounded-tl-sm border border-slate-200 bg-white text-slate-800'
                  }`}
                >
                  {msg.body}
                </div>
              </div>
            );
          })
        )}
        <div ref={listEndRef} />
      </div>

      {typingRole && (
        <p className="mt-1.5 text-[11px] italic text-slate-500">
          {typingRole} is typing...
        </p>
      )}

      {/* Composer */}
      <form onSubmit={handleSend} className="mt-3 flex gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => handleDraftChange(e.target.value)}
          disabled={riderChatBlocked || sending}
          maxLength={1000}
          placeholder={
            riderChatBlocked
              ? 'Waiting for rider assignment...'
              : 'Type a message regarding this order...'
          }
          className="flex-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100 disabled:bg-slate-100 disabled:text-slate-400"
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={riderChatBlocked || !draft.trim()}
          isLoading={sending}
          leftIcon={<Send className="h-3.5 w-3.5" />}
        >
          Send
        </Button>
      </form>
    </Card>
  );
}
