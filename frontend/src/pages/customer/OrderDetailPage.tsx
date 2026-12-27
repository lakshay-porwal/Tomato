import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, MapPin, Radio, RefreshCw, Smartphone, User, XCircle } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { confirmUpiPayment, getOrderById, updateOrderStatus } from '../../api/orders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import type { OrderDto } from '../../types/api';
import { formatDateTime, formatPrice } from '../../utils/format';
import { OrderChatPanel } from '../../components/orders/OrderChatPanel';
import { OrderStatusTimeline } from '../../components/orders/OrderStatusTimeline';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { OrderDetailSkeleton } from '../../components/ui/Skeleton';

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.addToast);

  const [order, setOrder] = useState<OrderDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [paying, setPaying] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!id) return;
    setError(null);
    try {
      const data = await getOrderById(id);
      setOrder(data);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void fetchOrder();
  }, [fetchOrder]);

  useOrdersLiveSync((evt) => {
    if (evt.orderId === id) {
      void fetchOrder();
    }
  });

  const needsUpiPayment =
    user?.role === 'CUSTOMER' &&
    order?.paymentStatus === 'PENDING' &&
    order?.paymentMethod !== 'COD' &&
    order?.status !== 'CANCELLED';

  const handlePayUpi = async () => {
    if (!order) return;
    setPaying(true);
    try {
      await confirmUpiPayment(order.id);
      addToast({ type: 'success', title: 'Dev mock UPI payment confirmed!' });
      await fetchOrder();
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
      setPaying(false);
    }
  };

  const canCustomerCancel =
    user?.role === 'CUSTOMER' && order?.status === 'PLACED';

  const handleCancelOrder = async () => {
    if (!order) return;
    setCancelling(true);
    try {
      const updated = await updateOrderStatus(order.id, 'CANCELLED');
      setOrder(updated);
      setConfirmCancel(false);
      addToast({ type: 'info', title: 'Order cancelled' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Cannot cancel order',
        description: normalizeApiError(err).message,
      });
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
        <OrderDetailSkeleton />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <EmptyState
          icon={<XCircle className="h-7 w-7" />}
          title="Could not load order"
          description={error || 'Order not found.'}
          action={
            <Link to="/orders">
              <Button variant="primary">Back to Orders</Button>
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to="/orders"
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" /> Back to Orders
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">
              {order.restaurant.name}
            </h1>
            <OrderStatusBadge status={order.status} />
            <PaymentStatusBadge status={order.paymentStatus} />
            <Badge tone="slate">{order.paymentMethod}</Badge>
          </div>
          <p className="mt-1 text-xs text-slate-500">Order #{order.id.slice(0, 8).toUpperCase()}</p>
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
          {needsUpiPayment && (
            <Button
              variant="primary"
              size="sm"
              isLoading={paying}
              onClick={() => void handlePayUpi()}
              leftIcon={<Smartphone className="h-4 w-4" />}
            >
              Pay {formatPrice(order.total)} via UPI
            </Button>
          )}
          {user?.role === 'CUSTOMER' && (
            <Link to={`/orders/${order.id}/track`}>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Radio className="h-4 w-4" />}
              >
                Live Tracking
              </Button>
            </Link>
          )}
          {canCustomerCancel && (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setConfirmCancel(true)}
              leftIcon={<XCircle className="h-4 w-4" />}
            >
              Cancel Order
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* Order Items */}
          <Card>
            <h2 className="font-display text-lg font-bold text-slate-900">Items</h2>
            <ul className="mt-4 divide-y divide-slate-100">
              {order.items.map((item) => (
                <li key={item.id} className="flex items-center justify-between py-3 text-sm">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {item.quantity} × {item.name}
                    </p>
                    <p className="text-xs text-slate-500">{formatPrice(item.unitPrice)} each</p>
                  </div>
                  <span className="font-display font-bold text-slate-900">
                    {formatPrice(item.subtotal)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-4">
              <span className="font-display text-base font-bold text-slate-900">Total Paid / Due</span>
              <span className="font-display text-xl font-extrabold text-tomato-600">
                {formatPrice(order.total)}
              </span>
            </div>
          </Card>

          {/* Status Timeline */}
          <Card>
            <h2 className="mb-4 font-display text-lg font-bold text-slate-900">
              Order Status Timeline
            </h2>
            <OrderStatusTimeline
              currentStatus={order.status}
              statusHistory={order.statusHistory}
            />
          </Card>

          <OrderChatPanel
            orderId={order.id}
            riderAssigned={Boolean(order.riderId)}
            restaurantName={order.restaurant?.name}
            riderName={order.rider?.name}
          />
        </div>

        {/* Metadata */}
        <div className="space-y-4">
          <Card>
            <h2 className="font-display text-base font-bold text-slate-900">Delivery & Rider</h2>
            <div className="mt-3 space-y-3 text-sm">
              <div className="flex items-start gap-2.5">
                <User className="mt-0.5 h-4 w-4 text-slate-400 shrink-0" />
                <div>
                  <p className="text-xs text-slate-500">Assigned Rider</p>
                  <p className="font-semibold text-slate-900">
                    {order.rider ? order.rider.name : 'Not yet assigned'}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <MapPin className="mt-0.5 h-4 w-4 text-slate-400 shrink-0" />
                <div>
                  <p className="text-xs text-slate-500">Delivery Coordinates</p>
                  <p className="font-mono text-xs text-slate-800">
                    {order.deliveryLatitude !== null && order.deliveryLongitude !== null
                      ? `${order.deliveryLatitude}, ${order.deliveryLongitude}`
                      : 'Not provided'}
                  </p>
                </div>
              </div>

              <div className="rounded-xl bg-cream-100 p-3">
                <p className="text-xs text-slate-500">Estimated Arrival</p>
                <p className="font-display text-lg font-bold text-slate-900">
                  {order.estimatedEtaMinutes !== null
                    ? `~${order.estimatedEtaMinutes} min`
                    : order.status === 'DELIVERED'
                      ? 'Delivered'
                      : 'Updating shortly'}
                </p>
              </div>
            </div>
          </Card>

          <Card>
            <h2 className="font-display text-base font-bold text-slate-900">Payment Record</h2>
            <div className="mt-3 space-y-1.5 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Method</span>
                <span className="font-bold text-slate-900">{order.paymentMethod}</span>
              </div>
              <div className="flex justify-between">
                <span>Status</span>
                <span className="font-bold text-slate-900">{order.paymentStatus}</span>
              </div>
              <div className="flex justify-between">
                <span>Amount</span>
                <span className="font-bold text-slate-900">
                  {formatPrice(order.payment?.amount ?? order.total)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Placed At</span>
                <span>{formatDateTime(order.createdAt)}</span>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this order?"
        description="Orders can only be cancelled by customers while status is PLACED. This action cannot be undone."
        confirmLabel="Yes, Cancel Order"
        isLoading={cancelling}
        onConfirm={handleCancelOrder}
        onCancel={() => setConfirmCancel(false)}
      />
    </div>
  );
}
