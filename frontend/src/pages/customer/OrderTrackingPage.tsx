import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Clock,
  MapPin,
  Navigation,
  Radio,
  RefreshCw,
  User,
  WifiOff,
} from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getOrderById } from '../../api/orders.api';
import {
  subscribeToOrderTracking,
  type TrackingConnectionState,
} from '../../api/tracking.api';
import type { Coordinates, OrderDto, OrderStatus } from '../../types/api';
import { formatDateTime, formatPrice } from '../../utils/format';
import { OrderStatusTimeline } from '../../components/orders/OrderStatusTimeline';
import { Badge, OrderStatusBadge, PaymentStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { OrderDetailSkeleton } from '../../components/ui/Skeleton';

const CONNECTION_BADGE: Record<
  TrackingConnectionState,
  { label: string; tone: 'fresh' | 'sky' | 'amber' | 'red' | 'purple' }
> = {
  connecting: { label: 'Connecting...', tone: 'sky' },
  connected: { label: 'Live', tone: 'fresh' },
  reconnecting: { label: 'Reconnecting...', tone: 'amber' },
  completed: { label: 'Delivered', tone: 'purple' },
  error: { label: 'Offline', tone: 'red' },
};

export function OrderTrackingPage() {
  const { id } = useParams<{ id: string }>();

  const [order, setOrder] = useState<OrderDto | null>(null);
  const [liveStatus, setLiveStatus] = useState<OrderStatus | null>(null);
  const [liveLocation, setLiveLocation] = useState<Coordinates | null>(null);
  const [liveEta, setLiveEta] = useState<number | null>(null);
  const [lastHeartbeat, setLastHeartbeat] = useState<string | null>(null);
  const [connState, setConnState] = useState<TrackingConnectionState>('connecting');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [streamKey, setStreamKey] = useState(0);

  const loadOrderDetails = useCallback(async () => {
    if (!id) return;
    try {
      const data = await getOrderById(id);
      setOrder(data);
      setLiveStatus((prev) => prev ?? data.status);
      setLiveEta((prev) => prev ?? data.estimatedEtaMinutes);
    } catch (err) {
      setStreamError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadOrderDetails();
  }, [loadOrderDetails]);

  useEffect(() => {
    if (!id) return;
    setStreamError(null);

    const unsubscribe = subscribeToOrderTracking(id, {
      onStateChange: (nextState) => {
        setConnState(nextState);
      },
      onSnapshot: (snapshot) => {
        setLiveStatus(snapshot.status);
        setLiveLocation(snapshot.location);
        setLiveEta(snapshot.eta_minutes);
      },
      onLocation: (loc) => {
        setLiveLocation({ lat: loc.lat, lng: loc.lng });
        setLiveEta(loc.eta_minutes);
      },
      onStatus: (statusEvt) => {
        setLiveStatus(statusEvt.status);
        // Refresh full order details so statusHistory & rider name stay synced
        void loadOrderDetails();
      },
      onHeartbeat: (hb) => {
        setLastHeartbeat(hb.timestamp);
      },
      onError: (err) => {
        setStreamError(err.message);
      },
    });

    return () => {
      unsubscribe();
    };
  }, [id, streamKey, loadOrderDetails]);

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
        <OrderDetailSkeleton />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <EmptyState
          icon={<WifiOff className="h-7 w-7" />}
          title="Unable to track order"
          description={streamError || 'Order not found or you do not own this order.'}
          action={
            <Link to="/orders">
              <Button variant="primary">Back to Orders</Button>
            </Link>
          }
        />
      </div>
    );
  }

  const effectiveStatus = liveStatus ?? order.status;
  const connBadge = CONNECTION_BADGE[connState];

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to={`/orders/${order.id}`}
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" /> Order Details
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">
              Live Order Tracking
            </h1>
            <OrderStatusBadge status={effectiveStatus} />
            <Badge tone={connBadge.tone}>
              <Radio className="h-3 w-3" />
              {connBadge.label}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {order.restaurant.name} • Order #{order.id.slice(0, 8).toUpperCase()}
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => setStreamKey((k) => k + 1)}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {streamError && connState === 'error' && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-tomato-700"
        >
          {streamError}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Telemetry & Live Map Card */}
        <div className="space-y-6 lg:col-span-2">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Delivery Progress
                </p>
                <h2 className="mt-0.5 font-display text-xl font-extrabold text-slate-900">
                  {liveEta !== null
                    ? `Estimated Arrival: ${liveEta} min`
                    : effectiveStatus === 'DELIVERED'
                      ? 'Order Delivered'
                      : 'Assigning your rider'}
                </h2>
              </div>
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-tomato-50 text-tomato-500">
                <Navigation className="h-6 w-6" />
              </div>
            </div>

            {/* Real Coordinates Grid */}
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-200/80 bg-cream-50 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <MapPin className="h-4 w-4 text-tomato-500" />
                  Rider Location
                </div>
                {liveLocation ? (
                  <div className="mt-2 space-y-1">
                    <p className="font-mono text-sm font-bold text-slate-900">
                      {liveLocation.lat.toFixed(6)}, {liveLocation.lng.toFixed(6)}
                    </p>
                    <a
                      href={`https://www.openstreetmap.org/?mlat=${liveLocation.lat}&mlon=${liveLocation.lng}#map=16/${liveLocation.lat}/${liveLocation.lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-block text-xs font-semibold text-skyinfo-600 hover:underline"
                    >
                      View on Map ↗
                    </a>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">
                    Waiting for rider location update.
                  </p>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-cream-50 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <Clock className="h-4 w-4 text-skyinfo-600" />
                  Delivery Destination
                </div>
                {order.deliveryLatitude !== null && order.deliveryLongitude !== null ? (
                  <div className="mt-2 space-y-1">
                    <p className="font-mono text-sm font-bold text-slate-900">
                      {order.deliveryLatitude.toFixed(6)}, {order.deliveryLongitude.toFixed(6)}
                    </p>
                    <p className="text-xs text-slate-500">Saved order drop-off coordinates</p>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">
                    No delivery coordinates specified on order.
                  </p>
                )}
              </div>
            </div>

            {lastHeartbeat && (
              <p className="mt-4 text-[11px] text-slate-400">
                Last updated: {formatDateTime(lastHeartbeat)}
              </p>
            )}
          </Card>

          <Card>
            <h2 className="mb-4 font-display text-lg font-bold text-slate-900">
              Live Order Timeline
            </h2>
            <OrderStatusTimeline
              currentStatus={effectiveStatus}
              statusHistory={order.statusHistory}
            />
          </Card>
        </div>

        {/* Rider & Order Summary */}
        <div className="space-y-4">
          <Card>
            <h2 className="font-display text-base font-bold text-slate-900">Rider Details</h2>
            <div className="mt-3 flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-skyinfo-50 text-skyinfo-600">
                <User className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">
                  {order.rider ? order.rider.name : 'Pending Dispatch'}
                </p>
                <p className="text-xs text-slate-500">
                  {order.rider ? 'Assigned delivery partner' : 'Waiting for a nearby rider'}
                </p>
              </div>
            </div>
          </Card>

          <Card>
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-slate-900">Order Summary</h2>
              <PaymentStatusBadge status={order.paymentStatus} />
            </div>
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {order.items.map((item) => (
                <li key={item.id} className="flex justify-between py-2">
                  <span className="text-slate-700">
                    {item.quantity} × {item.name}
                  </span>
                  <span className="font-semibold text-slate-900">{formatPrice(item.subtotal)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex justify-between border-t border-slate-100 pt-3 text-sm font-bold">
              <span>Total</span>
              <span className="text-tomato-600">{formatPrice(order.total)}</span>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
