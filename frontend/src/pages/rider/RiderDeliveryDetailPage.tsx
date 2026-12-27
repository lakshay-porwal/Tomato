import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, MapPin, RefreshCw, Truck, XCircle } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getOrderById, updateOrderStatus } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { OrderDto, OrderStatus } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { OrderChatPanel } from '../../components/orders/OrderChatPanel';
import { OrderStatusTimeline } from '../../components/orders/OrderStatusTimeline';
import { OrderStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { OrderDetailSkeleton } from '../../components/ui/Skeleton';

export function RiderDeliveryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { addRiderActiveOrderId, moveRiderOrderToHistory } = useWorkspaceStore();
  const addToast = useToastStore((s) => s.addToast);

  const [order, setOrder] = useState<OrderDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await getOrderById(id);
      setOrder(data);
      if (data.status === 'DELIVERED' || data.status === 'CANCELLED') {
        moveRiderOrderToHistory(data.id);
      } else {
        addRiderActiveOrderId(data.id);
      }
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id, addRiderActiveOrderId, moveRiderOrderToHistory]);

  useEffect(() => {
    void fetchOrder();
  }, [fetchOrder]);

  useOrdersLiveSync((evt) => {
    if (evt.orderId === id) {
      void fetchOrder();
    }
  });

  const handleTransition = async (nextStatus: OrderStatus) => {
    if (!order) return;
    setUpdating(true);
    try {
      const updated = await updateOrderStatus(order.id, nextStatus);
      setOrder(updated);
      if (nextStatus === 'DELIVERED') {
        moveRiderOrderToHistory(order.id);
      }
      addToast({ type: 'success', title: `Delivery marked ${nextStatus}` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to update delivery status',
        description: normalizeApiError(err).message,
      });
    } finally {
      setUpdating(false);
    }
  };

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Delivery Execution"
      navItems={RIDER_NAV_ITEMS}
    >
      <Link
        to="/rider/deliveries"
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
      >
        <ArrowLeft className="h-4 w-4" /> Back to Active Deliveries
      </Link>

      {loading ? (
        <OrderDetailSkeleton />
      ) : error || !order ? (
        <EmptyState
          icon={<XCircle className="h-7 w-7" />}
          title="Cannot load delivery"
          description={error || 'Order not found.'}
        />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl font-extrabold text-slate-900">
                  {order.restaurant.name}
                </h1>
                <OrderStatusBadge status={order.status} />
              </div>
              <p className="mt-1 font-mono text-xs text-slate-500">Order: {order.id}</p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void fetchOrder()}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                Refresh
              </Button>
              {order.status === 'READY' && (
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={updating}
                  onClick={() => void handleTransition('PICKED_UP')}
                  leftIcon={<Truck className="h-4 w-4" />}
                >
                  Mark Picked Up
                </Button>
              )}
              {order.status === 'PICKED_UP' && (
                <Button
                  variant="success"
                  size="sm"
                  isLoading={updating}
                  onClick={() => void handleTransition('DELIVERED')}
                  leftIcon={<CheckCircle2 className="h-4 w-4" />}
                >
                  Mark Delivered
                </Button>
              )}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="space-y-4">
              <h2 className="font-display text-lg font-bold text-slate-900">
                Drop-off & Order Items
              </h2>
              <div className="rounded-xl bg-skyinfo-50 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-skyinfo-700">
                  <MapPin className="h-4 w-4" /> Delivery Coordinates
                </div>
                <p className="mt-1 font-mono text-slate-800">
                  {order.deliveryLatitude !== null && order.deliveryLongitude !== null
                    ? `${order.deliveryLatitude}, ${order.deliveryLongitude}`
                    : 'Not specified by customer'}
                </p>
              </div>
              <ul className="divide-y divide-slate-100 text-sm">
                {order.items.map((item) => (
                  <li key={item.id} className="flex justify-between py-2">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span className="font-semibold">{formatPrice(item.subtotal)}</span>
                  </li>
                ))}
              </ul>
              <div className="flex justify-between border-t border-slate-100 pt-3 font-bold">
                <span>Order Value</span>
                <span className="text-tomato-600">{formatPrice(order.total)}</span>
              </div>
            </Card>

            <Card>
              <h2 className="mb-4 font-display text-lg font-bold text-slate-900">
                Delivery Timeline
              </h2>
              <OrderStatusTimeline
                currentStatus={order.status}
                statusHistory={order.statusHistory}
              />
            </Card>
          </div>

          <OrderChatPanel
            orderId={order.id}
            riderAssigned={Boolean(order.riderId)}
            restaurantName={order.restaurant?.name}
            riderName={order.rider?.name}
          />
        </div>
      )}
    </DashboardLayout>
  );
}
