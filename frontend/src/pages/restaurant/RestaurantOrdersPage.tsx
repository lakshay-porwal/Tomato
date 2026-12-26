import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ClipboardList, PackageCheck, Radio, RefreshCw, XCircle } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listOrders, updateOrderStatus } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import type { OrderDto, OrderStatus } from '../../types/api';
import { formatDateTime, formatPrice, shortId } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RESTAURANT_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function RestaurantOrdersPage() {
  const addToast = useToastStore((s) => s.addToast);

  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    try {
      const data = await listOrders();
      setOrders(data);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load orders',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const liveConnected = useOrdersLiveSync((evt) => {
    if (evt.type === 'order:created') {
      addToast({
        type: 'info',
        title: 'New order received!',
        description: `Order ${evt.orderId.slice(0, 8)} • ${evt.paymentMethod}`,
      });
    }
    void loadOrders();
  });

  const handleStatusChange = async (orderId: string, nextStatus: OrderStatus) => {
    setMutatingId(orderId);
    try {
      const updated = await updateOrderStatus(orderId, nextStatus);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      addToast({
        type: 'success',
        title: `Order marked ${nextStatus}`,
        description:
          nextStatus === 'READY'
            ? 'Nearby riders are being notified for pickup.'
            : undefined,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: `Failed to mark ${nextStatus}`,
        description: normalizeApiError(err).message,
      });
    } finally {
      setMutatingId(null);
    }
  };

  return (
    <DashboardLayout
      title="Restaurant Portal"
      subtitle="Incoming & Active Kitchen Orders"
      navItems={RESTAURANT_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">
              Restaurant Orders
            </h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            New orders appear automatically. Accept paid or COD orders and mark them READY for rider
            dispatch.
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

      {orders.length === 0 && !loading ? (
        <EmptyState
          icon={<ClipboardList className="h-7 w-7" />}
          title="No incoming orders yet"
          description="Keep this tab open—new customer orders will pop up automatically here in real time."
        />
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const awaitingOnlinePayment =
              order.paymentStatus !== 'SUCCEEDED' && order.paymentMethod !== 'COD';

            return (
              <Card key={order.id} className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-900">
                        {shortId(order.id)}
                      </span>
                      <OrderStatusBadge status={order.status} />
                      <PaymentStatusBadge status={order.paymentStatus} />
                      <Badge tone="slate">{order.paymentMethod}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      Placed {formatDateTime(order.createdAt)} •{' '}
                      {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} •{' '}
                      <strong className="text-slate-900">{formatPrice(order.total)}</strong>
                    </p>
                  </div>

                  <Link to={`/restaurant/orders/${order.id}`}>
                    <Button
                      variant="outline"
                      size="sm"
                      rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                    >
                      Details
                    </Button>
                  </Link>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  {order.status === 'PLACED' && (
                    <>
                      <Button
                        variant="success"
                        size="sm"
                        disabled={awaitingOnlinePayment}
                        isLoading={mutatingId === order.id}
                        onClick={() => void handleStatusChange(order.id, 'ACCEPTED')}
                        leftIcon={<Check className="h-4 w-4" />}
                      >
                        Accept Order
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        isLoading={mutatingId === order.id}
                        onClick={() => void handleStatusChange(order.id, 'CANCELLED')}
                        leftIcon={<XCircle className="h-4 w-4" />}
                      >
                        Reject / Cancel
                      </Button>
                      {awaitingOnlinePayment && (
                        <span className="text-xs font-medium text-amber-700">
                          Waiting for customer UPI payment before accepting.
                        </span>
                      )}
                    </>
                  )}

                  {order.status === 'ACCEPTED' && (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        isLoading={mutatingId === order.id}
                        onClick={() => void handleStatusChange(order.id, 'READY')}
                        leftIcon={<PackageCheck className="h-4 w-4" />}
                      >
                        Mark Food READY
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        isLoading={mutatingId === order.id}
                        onClick={() => void handleStatusChange(order.id, 'CANCELLED')}
                      >
                        Cancel
                      </Button>
                    </>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </DashboardLayout>
  );
}
