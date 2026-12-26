import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Bike, CheckCircle2, Radio, RefreshCw, Truck } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listOrders, updateOrderStatus } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { OrderDto, OrderStatus } from '../../types/api';
import { formatPrice, shortId } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge, OrderStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function RiderDeliveriesPage() {
  const { moveRiderOrderToHistory } = useWorkspaceStore();
  const addToast = useToastStore((s) => s.addToast);

  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const loadDeliveries = useCallback(async () => {
    try {
      const all = await listOrders();
      setOrders(all.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'));
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load deliveries',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries]);

  const liveConnected = useOrdersLiveSync(() => {
    void loadDeliveries();
  });

  const handleStatusUpdate = async (orderId: string, nextStatus: OrderStatus) => {
    setMutatingId(orderId);
    try {
      await updateOrderStatus(orderId, nextStatus);
      if (nextStatus === 'DELIVERED') {
        moveRiderOrderToHistory(orderId);
        setOrders((prev) => prev.filter((o) => o.id !== orderId));
      } else {
        await loadDeliveries();
      }
      addToast({ type: 'success', title: `Order marked ${nextStatus}` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Status update failed',
        description: normalizeApiError(err).message,
      });
    } finally {
      setMutatingId(null);
    }
  };

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Active Assigned Deliveries"
      navItems={RIDER_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">
              Active Deliveries
            </h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            Update pickup and delivery status as you complete each order.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void loadDeliveries()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {orders.length === 0 && !loading ? (
        <EmptyState
          icon={<Bike className="h-7 w-7" />}
          title="No active deliveries"
          description="Accept an incoming dispatch offer to see your assigned delivery here."
          action={
            <Link to="/rider/offers">
              <Button variant="primary">Check Offers</Button>
            </Link>
          }
        />
      ) : (
        <div className="space-y-4">
          {orders.map((order) => (
            <Card key={order.id} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      {order.restaurant.name}
                    </h2>
                    <OrderStatusBadge status={order.status} />
                    <Badge tone="slate">{order.paymentMethod}</Badge>
                  </div>
                  <p className="mt-0.5 font-mono text-xs text-slate-500">
                    Order {shortId(order.id)} • {formatPrice(order.total)}
                  </p>
                </div>

                <Link to={`/rider/deliveries/${order.id}`}>
                  <Button
                    variant="outline"
                    size="sm"
                    rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                  >
                    Details
                  </Button>
                </Link>
              </div>

              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                {order.status === 'READY' && (
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={mutatingId === order.id}
                    onClick={() => void handleStatusUpdate(order.id, 'PICKED_UP')}
                    leftIcon={<Truck className="h-4 w-4" />}
                  >
                    Mark Picked Up
                  </Button>
                )}
                {order.status === 'PICKED_UP' && (
                  <Button
                    variant="success"
                    size="sm"
                    isLoading={mutatingId === order.id}
                    onClick={() => void handleStatusUpdate(order.id, 'DELIVERED')}
                    leftIcon={<CheckCircle2 className="h-4 w-4" />}
                  >
                    {order.paymentMethod === 'COD'
                      ? `Collect Cash (${formatPrice(order.total)}) & Mark Delivered`
                      : 'Mark Delivered'}
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
