import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Package, Radio, RefreshCw, Smartphone } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { confirmUpiPayment, listOrders } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { OrderDto } from '../../types/api';
import { formatDateTime, formatPrice, shortId } from '../../utils/format';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';

type FilterTab = 'ALL' | 'ACTIVE' | 'DELIVERED' | 'CANCELLED';

export function OrdersPage() {
  const addCustomerOrderId = useWorkspaceStore((s) => s.addCustomerOrderId);
  const addToast = useToastStore((s) => s.addToast);

  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>('ALL');

  const loadOrders = useCallback(async () => {
    try {
      const data = await listOrders();
      setOrders(data);
      for (const order of data.slice(0, 10)) {
        addCustomerOrderId(order.id);
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load orders',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addCustomerOrderId, addToast]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const liveConnected = useOrdersLiveSync(() => {
    void loadOrders();
  });

  const handlePayUpi = async (orderId: string) => {
    setPayingId(orderId);
    try {
      await confirmUpiPayment(orderId);
      addToast({ type: 'success', title: 'Dev mock UPI payment confirmed!' });
      await loadOrders();
    } catch (err) {
      const normalized = normalizeApiError(err);
      addToast({
        type: normalized.code === 'MOCK_PAYMENT_DISABLED' ? 'warning' : 'error',
        title:
          normalized.code === 'MOCK_PAYMENT_DISABLED'
            ? 'Mock UPI payment disabled'
            : 'Payment failed',
        description: normalized.message,
      });
    } finally {
      setPayingId(null);
    }
  };

  const filteredOrders = orders.filter((order) => {
    if (tab === 'ACTIVE') {
      return order.status !== 'DELIVERED' && order.status !== 'CANCELLED';
    }
    if (tab === 'DELIVERED') return order.status === 'DELIVERED';
    if (tab === 'CANCELLED') return order.status === 'CANCELLED';
    return true;
  });

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Your Orders</h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Track active orders and view your past deliveries.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadOrders()}
          isLoading={loading}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {/* Filter Tabs */}
      <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
        {(['ALL', 'ACTIVE', 'DELIVERED', 'CANCELLED'] as FilterTab[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`shrink-0 rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors ${
              tab === key
                ? 'border-tomato-500 bg-tomato-500 text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {key === 'ALL' ? 'All Orders' : key.charAt(0) + key.slice(1).toLowerCase()}
          </button>
        ))}
      </div>

      {/* Orders List */}
      {loading ? (
        <div className="space-y-3">
          {[1, 2].map((n) => (
            <Skeleton key={n} className="h-32 w-full" />
          ))}
        </div>
      ) : filteredOrders.length === 0 ? (
        <EmptyState
          icon={<Package className="h-7 w-7" />}
          title="No orders yet"
          description="Browse a restaurant menu and place an order to see it update live here."
          action={
            <Link to="/restaurants">
              <Button variant="primary">Browse Restaurants</Button>
            </Link>
          }
        />
      ) : (
        <div className="space-y-4">
          {filteredOrders.map((order) => {
            const needsUpiPayment =
              order.paymentStatus === 'PENDING' &&
              order.paymentMethod !== 'COD' &&
              order.status !== 'CANCELLED';

            return (
              <Card key={order.id} className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      {order.restaurant.name}
                    </h2>
                    <OrderStatusBadge status={order.status} />
                    <PaymentStatusBadge status={order.paymentStatus} />
                    <Badge tone="slate">{order.paymentMethod}</Badge>
                  </div>
                  <p className="text-xs text-slate-500">
                    Order #{shortId(order.id).toUpperCase()} • {formatDateTime(order.createdAt)} •{' '}
                    {order.items.reduce((sum, i) => sum + i.quantity, 0)} item(s)
                  </p>
                  <p className="font-display text-base font-extrabold text-slate-900">
                    {formatPrice(order.total)}
                    {order.estimatedEtaMinutes !== null && order.status !== 'DELIVERED' && (
                      <span className="ml-2 text-xs font-semibold text-fresh-600">
                        • ETA ~{order.estimatedEtaMinutes} min
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  {needsUpiPayment && (
                    <Button
                      variant="primary"
                      size="sm"
                      isLoading={payingId === order.id}
                      onClick={() => void handlePayUpi(order.id)}
                      leftIcon={<Smartphone className="h-3.5 w-3.5" />}
                    >
                      Pay via UPI
                    </Button>
                  )}
                  <Link to={`/orders/${order.id}/track`}>
                    <Button variant="outline" size="sm" leftIcon={<Radio className="h-3.5 w-3.5" />}>
                      Track Live
                    </Button>
                  </Link>
                  <Link to={`/orders/${order.id}`}>
                    <Button
                      variant="outline"
                      size="sm"
                      rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                    >
                      Details
                    </Button>
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
