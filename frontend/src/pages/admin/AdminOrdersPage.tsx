import { useCallback, useEffect, useState } from 'react';
import { Package, Radio, RefreshCw, ShieldAlert } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listOrders, updateOrderStatus } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import type { OrderDto, OrderStatus } from '../../types/api';
import { formatDateTime, formatPrice } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ADMIN_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';

const NEXT_STATUS_BY_CURRENT: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'READY',
  READY: 'PICKED_UP',
  PICKED_UP: 'DELIVERED',
};

export function AdminOrdersPage() {
  const addToast = useToastStore((s) => s.addToast);

  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingOverride, setPendingOverride] = useState<{
    orderId: string;
    status: OrderStatus;
  } | null>(null);
  const [updating, setUpdating] = useState(false);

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

  const liveConnected = useOrdersLiveSync(() => {
    void loadOrders();
  });

  const handleConfirmOverride = async () => {
    if (!pendingOverride) return;
    setUpdating(true);
    try {
      const updated = await updateOrderStatus(pendingOverride.orderId, pendingOverride.status);
      setOrders((prev) =>
        prev.map((o) => (o.id === pendingOverride.orderId ? updated : o)),
      );
      addToast({
        type: 'success',
        title: `Admin override applied: ${pendingOverride.status}`,
      });
      setPendingOverride(null);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Override failed',
        description: normalizeApiError(err).message,
      });
    } finally {
      setUpdating(false);
    }
  };

  return (
    <DashboardLayout
      title="Admin Console"
      subtitle="Order Monitoring & Override"
      navItems={ADMIN_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Order Monitoring</h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            All active and completed orders updated automatically.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void loadOrders()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {orders.length === 0 && !loading ? (
        <EmptyState
          icon={<Package className="h-7 w-7" />}
          title="No orders found"
          description="Orders placed by customers will appear here automatically."
        />
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const nextStep = NEXT_STATUS_BY_CURRENT[order.status];
            const canAdminCancel =
              order.status !== 'DELIVERED' && order.status !== 'CANCELLED';

            return (
              <Card key={order.id} className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-lg font-bold text-slate-900">
                        {order.restaurant.name}
                      </h2>
                      <OrderStatusBadge status={order.status} />
                      <PaymentStatusBadge status={order.paymentStatus} />
                      <Badge tone="slate">{order.paymentMethod}</Badge>
                    </div>
                    <p className="mt-1 font-mono text-xs text-slate-500">
                      Order: {order.id} • Rider: {order.rider ? order.rider.name : 'Unassigned'}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Created {formatDateTime(order.createdAt)} • Total:{' '}
                      <strong className="text-slate-900">{formatPrice(order.total)}</strong>
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                  {nextStep && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        setPendingOverride({ orderId: order.id, status: nextStep })
                      }
                      leftIcon={<ShieldAlert className="h-3.5 w-3.5" />}
                    >
                      Advance → {nextStep}
                    </Button>
                  )}
                  {canAdminCancel && (
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() =>
                        setPendingOverride({ orderId: order.id, status: 'CANCELLED' })
                      }
                    >
                      Admin Cancel
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingOverride)}
        title={`Confirm Admin Override → ${pendingOverride?.status}?`}
        description="Backend logs all ADMIN status transitions in audit logs and updates OrderStatusHistory. Proceed?"
        confirmLabel="Apply Override"
        isLoading={updating}
        onConfirm={() => void handleConfirmOverride()}
        onCancel={() => setPendingOverride(null)}
      />
    </DashboardLayout>
  );
}
