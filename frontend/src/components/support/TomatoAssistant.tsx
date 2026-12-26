import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Headphones, Send, X } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listOrders } from '../../api/orders.api';
import { isValidUuid } from '../../api/restaurants.api';
import { askTomatoSupport } from '../../api/support.api';
import { useAuthStore } from '../../store/authStore';
import type { OrderDto, SupportAskResponse } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  meta?: SupportAskResponse;
  isError?: boolean;
}

const QUICK_PROMPTS = [
  'Where is my order right now?',
  'Why is my delivery taking longer?',
  'What is my estimated arrival time?',
];

export function TomatoAssistant() {
  const user = useAuthStore((s) => s.user);

  const [isOpen, setIsOpen] = useState(false);
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [orderId, setOrderId] = useState('');
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const loadCustomerOrders = useCallback(async () => {
    if (!user || user.role !== 'CUSTOMER') return;
    try {
      const list = await listOrders();
      setOrders(list);
      setOrderId((prev) => prev || list[0]?.id || '');
    } catch {
      // Ignore silent preload failure
    }
  }, [user]);

  useEffect(() => {
    if (isOpen && user?.role === 'CUSTOMER') {
      void loadCustomerOrders();
    }
  }, [isOpen, user, loadCustomerOrders]);

  const sendQuestion = async (promptText: string) => {
    if (!user || user.role !== 'CUSTOMER') {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          role: 'assistant',
          text: 'Please sign in as a Customer to get live help with your orders.',
          isError: true,
        },
      ]);
      return;
    }

    const targetOrderId = orderId.trim();
    if (!isValidUuid(targetOrderId)) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          role: 'assistant',
          text: 'Please select an order above before asking a question.',
          isError: true,
        },
      ]);
      return;
    }

    const trimmedQuestion = promptText.trim();
    if (!trimmedQuestion) return;

    setMessages((prev) => [
      ...prev,
      { id: `${Date.now()}-u`, role: 'user', text: trimmedQuestion },
    ]);
    setQuestion('');
    setLoading(true);

    try {
      const res = await askTomatoSupport(targetOrderId, trimmedQuestion);
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: 'assistant',
          text: res.answer,
          meta: res,
        },
      ]);
    } catch (err) {
      const apiErr = normalizeApiError(err);
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          role: 'assistant',
          text: apiErr.message,
          isError: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendQuestion(question);
  };

  if (user && user.role !== 'CUSTOMER') {
    return null;
  }

  return (
    <div className="fixed bottom-20 right-4 z-50 md:bottom-6 md:right-6">
      {isOpen && (
        <div
          role="dialog"
          aria-label="Tomato Help"
          className="mb-3 flex h-[470px] max-h-[75vh] w-[calc(100vw-2rem)] max-w-sm flex-col overflow-hidden rounded-3xl border border-assistant-100 bg-white shadow-card"
        >
          {/* Header */}
          <div className="flex items-center justify-between bg-assistant-600 px-4 py-3.5 text-white">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15">
                <Headphones className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-sm font-bold">Tomato Help</h3>
                <p className="text-[11px] text-assistant-100">Order & delivery support</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="rounded-lg p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
              aria-label="Close Tomato Help"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Order Selector */}
          <div className="border-b border-slate-100 bg-assistant-50/60 px-3.5 py-2.5">
            <label htmlFor="assistant-order-select" className="block text-[11px] font-semibold text-slate-600">
              Select Order
            </label>
            {orders.length > 0 ? (
              <select
                id="assistant-order-select"
                value={orderId}
                onChange={(e) => setOrderId(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 outline-none focus:border-assistant-500"
              >
                {orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.restaurant.name} • {formatPrice(o.total)} ({o.status})
                  </option>
                ))}
              </select>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                {user
                  ? 'Place an order first to ask about its delivery status.'
                  : 'Sign in as a customer to view your orders.'}
              </p>
            )}
          </div>

          {/* Messages */}
          <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-sm">
            {messages.length === 0 ? (
              <div className="space-y-3 py-2">
                <p className="text-xs text-slate-600">
                  Ask about your order status, estimated arrival time, or delivery progress.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void sendQuestion(q)}
                      className="rounded-xl border border-assistant-100 bg-assistant-50 px-2.5 py-1.5 text-left text-xs font-medium text-assistant-700 hover:bg-assistant-100 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-tomato-500 text-white'
                        : msg.isError
                          ? 'border border-red-200 bg-red-50 text-tomato-700'
                          : 'border border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    <p>{msg.text}</p>
                    {msg.meta && (
                      <div className="mt-2 flex flex-wrap gap-1 border-t border-slate-200/70 pt-2">
                        <Badge tone="sky">{msg.meta.order.status}</Badge>
                        {msg.meta.order.eta_minutes !== null && (
                          <Badge tone="fresh">ETA {msg.meta.order.eta_minutes} min</Badge>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
            {loading && (
              <div className="inline-flex items-center gap-2 rounded-2xl bg-assistant-50 px-3 py-2 text-xs font-medium text-assistant-700">
                <span className="h-2 w-2 animate-bounce rounded-full bg-assistant-600" />
                Checking your order...
              </div>
            )}
          </div>

          {/* Input */}
          <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-slate-100 p-3">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about your order..."
              maxLength={1000}
              className="h-10 flex-1 rounded-xl border border-slate-200 px-3 text-xs outline-none focus:border-assistant-500"
            />
            <Button
              type="submit"
              variant="assistant"
              size="sm"
              isLoading={loading}
              aria-label="Send message"
              className="h-10 w-10 px-0"
            >
              <Send className="h-4 w-4" />
            </Button>
          </form>
        </div>
      )}

      {/* Floating Launcher Button */}
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-label="Toggle Tomato Help"
        className="ml-auto flex h-14 w-14 items-center justify-center rounded-full bg-assistant-600 text-white shadow-card transition-transform hover:scale-105 hover:bg-assistant-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-assistant-500 focus-visible:ring-offset-2"
      >
        {isOpen ? <X className="h-6 w-6" /> : <Headphones className="h-6 w-6" />}
      </button>
    </div>
  );
}
