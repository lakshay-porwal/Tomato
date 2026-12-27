import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check, PackageCheck, RefreshCw, XCircle } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getOrderById, updateOrderStatus } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { OrderDto, OrderStatus } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RESTAURANT_NAV_ITEMS } from '../../components/layout/portalNav';
import { OrderChatPanel } from '../../components/orders/OrderChatPanel';
import { OrderStatusTimeline } from '../../components/orders/OrderStatusTimeline';
import { OrderStatusBadge, PaymentStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { OrderDetailSkeleton } from '../../components/ui/Skeleton';

export function RestaurantOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const addRestaurantOrderId = useWorkspaceStore((s) => s.addRestaurantOrderId);
  const addToast = useToastStore((s) => s.addToast);

  const [order, setOrder] = useState<OrderDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await getOrderById(id);
      setOrder(data);
      addRestaurantOrderId(data.id);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id, addRestaurantOrderId]);

  useEffect(() => {
    void fetchOrder();
  }, [fetchOrder]);

  useOrdersLiveSync((evt) => {
    if (evt.orderId === id) {
      void fetchOrder();
    }
  });

  const handleTransition = async (status: OrderStatus) => {
    if (!order) return;
    setUpdating(true);
    try {
      const updated = await updateOrderStatus(order.id, status);
      setOrder(updated);
      setConfirmCancel(false);
      addToast({ type: 'success', title: `Order transitioned to ${status}` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Status transition failed',
        description: normalizeApiError(err).message,
      });
    } finally {
      setUpdating(false);
    }
  };

  return (
    <DashboardLayout
      title="Restaurant Portal"
      subtitle="Order Kitchen Actions"
      navItems={RESTAURANT_NAV_ITEMS}
    >
      <Link
        to="/restaurant/orders"
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
      >
        <ArrowLeft className="h-4 w-4" /> Back to Restaurant Orders
      </Link>

      {loading ? (
        <OrderDetailSkeleton />
      ) : error || !order ? (
        <EmptyState
          icon={<XCircle className="h-7 w-7" />}
          title="Cannot load order"
          description={error || 'Order not found.'}
        />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl font-extrabold text-slate-900">
                  Order Kitchen View
                </h1>
                <OrderStatusBadge status={order.status} />
                <PaymentStatusBadge status={order.paymentStatus} />
              </div>
              <p className="mt-1 font-mono text-xs text-slate-500">{order.id}</p>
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
              {order.status === 'PLACED' && (
                <>
                  <Button
                    variant="success"
                    size="sm"
                    isLoading={updating}
                    onClick={() => void handleTransition('ACCEPTED')}
                    leftIcon={<Check className="h-4 w-4" />}
                  >
                    Accept Order
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    isLoading={updating}
                    onClick={() => setConfirmCancel(true)}
                    leftIcon={<XCircle className="h-4 w-4" />}
                  >
                    Reject / Cancel
                  </Button>
                </>
              )}
              {order.status === 'ACCEPTED' && (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={updating}
                    onClick={() => void handleTransition('READY')}
                    leftIcon={<PackageCheck className="h-4 w-4" />}
                  >
                    Mark Food READY
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    isLoading={updating}
                    onClick={() => setConfirmCancel(true)}
                  >
                    Cancel
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <h2 className="font-display text-lg font-bold text-slate-900">Order Items</h2>
              <ul className="mt-4 divide-y divide-slate-100">
                {order.items.map((item) => (
                  <li key={item.id} className="flex justify-between py-2.5 text-sm">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span className="font-bold">{formatPrice(item.subtotal)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex justify-between border-t border-slate-100 pt-3 font-display text-base font-extrabold">
                <span>Total</span>
                <span className="text-tomato-600">{formatPrice(order.total)}</span>
              </div>
            </Card>

            <Card>
              <h2 className="mb-4 font-display text-lg font-bold text-slate-900">Timeline</h2>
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

      <ConfirmDialog
        open={confirmCancel}
        title="Reject / Cancel order?"
        description="This transitions the order to CANCELLED and cannot be undone."
        confirmLabel="Cancel Order"
        isLoading={updating}
        onConfirm={() => void handleTransition('CANCELLED')}
        onCancel={() => setConfirmCancel(false)}
      />
    </DashboardLayout>
  );
}
