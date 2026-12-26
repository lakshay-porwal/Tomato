import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bike,
  Check,
  LocateFixed,
  Power,
  Radio,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listOrders } from '../../api/orders.api';
import {
  acceptRiderOffer,
  getMyRider,
  getRiderOffers,
  goRiderOffline,
  rejectRiderOffer,
  updateRiderLocation,
} from '../../api/riders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { OrderDto, RiderLocationDto, RiderOfferSummary, RiderProfileDto } from '../../types/api';
import { formatDateTime, shortId } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

export function RiderDashboardPage() {
  const navigate = useNavigate();
  const { setActiveRiderId, addRiderActiveOrderId } = useWorkspaceStore();
  const addToast = useToastStore((s) => s.addToast);

  const [rider, setRider] = useState<RiderProfileDto | null>(null);
  const [latInput, setLatInput] = useState('');
  const [lngInput, setLngInput] = useState('');
  const [locationState, setLocationState] = useState<RiderLocationDto | null>(null);
  const [offers, setOffers] = useState<RiderOfferSummary[]>([]);
  const [activeOrders, setActiveOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [pinging, setPinging] = useState(false);
  const [autoPing, setAutoPing] = useState(false);
  const [autoHeartbeat, setAutoHeartbeat] = useState(false);
  const [confirmOffline, setConfirmOffline] = useState(false);
  const [geoPermissionMsg, setGeoPermissionMsg] = useState<string | null>(null);
  const [mutatingOfferId, setMutatingOfferId] = useState<string | null>(null);
  const autoPingRef = useRef<number | null>(null);
  const lastCoordsRef = useRef<{ lat: number; lng: number } | null>(null);

  const loadRiderState = useCallback(async () => {
    try {
      const profile = await getMyRider();
      setRider(profile);
      setActiveRiderId(profile.id);
      if (profile.location) {
        setLatInput((prev) => prev || String(profile.location!.lat));
        setLngInput((prev) => prev || String(profile.location!.lng));
      }

      const [pendingOffers, myOrders] = await Promise.all([
        getRiderOffers(profile.id).catch(() => []),
        listOrders().catch(() => []),
      ]);
      setOffers(pendingOffers);
      setActiveOrders(
        myOrders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED'),
      );
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load rider profile',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast, setActiveRiderId]);

  useEffect(() => {
    void loadRiderState();
  }, [loadRiderState]);

  const liveConnected = useOrdersLiveSync((evt) => {
    if (evt.type === 'order:offer') {
      addToast({
        type: 'info',
        title: 'New delivery offer!',
        description: `Order ${evt.orderId.slice(0, 8)} is ready for pickup.`,
      });
    }
    void loadRiderState();
  });

  const sendLocationPing = useCallback(
    async (lat: number, lng: number, silent = false) => {
      if (!rider) return;
      if (!silent) setPinging(true);
      try {
        const res = await updateRiderLocation(rider.id, { lat, lng });
        lastCoordsRef.current = { lat: res.lat, lng: res.lng };
        setAutoHeartbeat(true);
        setLocationState(res);
        setLatInput(String(res.lat));
        setLngInput(String(res.lng));
        setRider((prev) =>
          prev ? { ...prev, isOnline: true, location: { lat: res.lat, lng: res.lng } } : prev,
        );
        if (!silent) {
          addToast({
            type: 'success',
            title: 'Rider online & GPS updated',
            description: `${res.lat.toFixed(5)}, ${res.lng.toFixed(5)} (auto-heartbeat active)`,
          });
          // Refresh offers shortly after coming online so waiting READY orders appear immediately
          window.setTimeout(() => {
            void loadRiderState();
          }, 1200);
        }
      } catch (err) {
        if (!silent) {
          addToast({
            type: 'error',
            title: 'Location update failed',
            description: normalizeApiError(err).message,
          });
        }
      } finally {
        if (!silent) setPinging(false);
      }
    },
    [rider, addToast, loadRiderState],
  );

  // Keep rider online with a silent 20s heartbeat while this tab stays open
  useEffect(() => {
    if (!autoHeartbeat || autoPing || !rider) return;
    const timer = window.setInterval(() => {
      const coords = lastCoordsRef.current;
      if (coords) {
        void sendLocationPing(coords.lat, coords.lng, true);
      }
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [autoHeartbeat, autoPing, rider, sendLocationPing]);

  const requestBrowserGpsAndPing = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setGeoPermissionMsg('Browser Geolocation API is not supported on this device.');
      return;
    }
    setGeoPermissionMsg(null);
    setPinging(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        void sendLocationPing(lat, lng);
      },
      (err) => {
        setPinging(false);
        setAutoPing(false);
        setGeoPermissionMsg(`Location permission/error: ${err.message}`);
        addToast({
          type: 'error',
          title: 'Location permission required',
          description: err.message,
        });
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }, [sendLocationPing, addToast]);

  useEffect(() => {
    if (!autoPing) {
      if (autoPingRef.current !== null) {
        window.clearInterval(autoPingRef.current);
        autoPingRef.current = null;
      }
      return;
    }

    requestBrowserGpsAndPing();
    autoPingRef.current = window.setInterval(() => {
      requestBrowserGpsAndPing();
    }, 15000);

    return () => {
      if (autoPingRef.current !== null) {
        window.clearInterval(autoPingRef.current);
        autoPingRef.current = null;
      }
    };
  }, [autoPing, requestBrowserGpsAndPing]);

  const handleManualPing = (e: FormEvent) => {
    e.preventDefault();
    const lat = Number(latInput);
    const lng = Number(lngInput);
    if (
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      !Number.isFinite(lng) ||
      lng < -180 ||
      lng > 180
    ) {
      addToast({ type: 'error', title: 'Invalid coordinates' });
      return;
    }
    void sendLocationPing(lat, lng);
  };

  const handleGoOffline = async () => {
    if (!rider) return;
    setAutoPing(false);
    setAutoHeartbeat(false);
    lastCoordsRef.current = null;
    try {
      const res = await goRiderOffline(rider.id);
      setLocationState(null);
      setOffers([]);
      setRider((prev) => (prev ? { ...prev, isOnline: false } : prev));
      setConfirmOffline(false);
      addToast({
        type: 'info',
        title: 'Rider marked offline',
        description: `${res.expiredOffersCount} pending offer(s) expired & re-dispatched.`,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to go offline',
        description: normalizeApiError(err).message,
      });
    }
  };

  const handleAcceptOffer = async (offerId: string) => {
    if (!rider) return;
    setMutatingOfferId(offerId);
    try {
      const res = await acceptRiderOffer(rider.id, offerId);
      addRiderActiveOrderId(res.order.id);
      addToast({
        type: 'success',
        title: 'Offer accepted!',
        description: `Assigned to order ${shortId(res.order.id)}`,
      });
      navigate(`/rider/deliveries/${res.order.id}`);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Offer acceptance failed',
        description: normalizeApiError(err).message,
      });
    } finally {
      setMutatingOfferId(null);
    }
  };

  const handleRejectOffer = async (offerId: string) => {
    if (!rider) return;
    setMutatingOfferId(offerId);
    try {
      await rejectRiderOffer(rider.id, offerId);
      setOffers((prev) => prev.filter((o) => o.offer_id !== offerId));
      addToast({ type: 'info', title: 'Offer rejected' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Offer rejection failed',
        description: normalizeApiError(err).message,
      });
    } finally {
      setMutatingOfferId(null);
    }
  };

  const isOnline = Boolean(rider?.isOnline || locationState);

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Availability & Deliveries"
      navItems={RIDER_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Rider Dashboard</h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
            <Badge tone={isOnline ? 'fresh' : 'red'}>
              {isOnline ? (
                <span className="inline-flex items-center gap-1">
                  <Wifi className="h-3 w-3" /> Online
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <WifiOff className="h-3 w-3" /> Offline
                </span>
              )}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            Send a GPS ping to go online and receive delivery offers automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            isLoading={loading}
            onClick={() => void loadRiderState()}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            Refresh
          </Button>
          {rider && isOnline && (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setConfirmOffline(true)}
              leftIcon={<Power className="h-4 w-4" />}
            >
              Go Offline
            </Button>
          )}
        </div>
      </div>

      {/* Metrics */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Pending Offers</span>
            <Radio className="h-5 w-5 text-tomato-500" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">{offers.length}</p>
          <Link to="/rider/offers" className="mt-1 inline-block text-xs font-semibold text-tomato-600 hover:underline">
            View all offers →
          </Link>
        </Card>

        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Active Deliveries</span>
            <Bike className="h-5 w-5 text-skyinfo-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {activeOrders.length}
          </p>
          <Link to="/rider/deliveries" className="mt-1 inline-block text-xs font-semibold text-skyinfo-600 hover:underline">
            Manage deliveries →
          </Link>
        </Card>

        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Capacity Usage</span>
            <LocateFixed className="h-5 w-5 text-assistant-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {rider ? `${rider.activeOrders} / ${rider.capacity}` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">Active orders / max capacity</p>
        </Card>
      </div>

      {/* Live Offers Inline */}
      {offers.length > 0 && (
        <Card className="border-tomato-200 bg-tomato-50/40 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-slate-900">
              Incoming Dispatch Offers ({offers.length})
            </h2>
            <Badge tone="amber">Action Required</Badge>
          </div>
          <div className="space-y-2.5">
            {offers.map((offer) => (
              <div
                key={offer.offer_id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5"
              >
                <div>
                  <p className="font-display text-sm font-bold text-slate-900">
                    Order {shortId(offer.order_id)}
                  </p>
                  <p className="font-mono text-[11px] text-slate-500">{offer.order_id}</p>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="success"
                    size="sm"
                    isLoading={mutatingOfferId === offer.offer_id}
                    onClick={() => void handleAcceptOffer(offer.offer_id)}
                    leftIcon={<Check className="h-4 w-4" />}
                  >
                    Accept
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    isLoading={mutatingOfferId === offer.offer_id}
                    onClick={() => void handleRejectOffer(offer.offer_id)}
                    leftIcon={<X className="h-4 w-4" />}
                  >
                    Reject
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Location & Heartbeat Controls */}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Location & Availability
            </h2>
            <p className="text-xs text-slate-600">
              Share your coordinates to go online and receive nearby delivery offers automatically.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="success"
              size="sm"
              isLoading={pinging}
              disabled={!rider}
              onClick={requestBrowserGpsAndPing}
              leftIcon={<LocateFixed className="h-4 w-4" />}
            >
              Send Browser GPS Ping
            </Button>
            <Button
              variant={autoPing ? 'primary' : 'outline'}
              size="sm"
              disabled={!rider}
              onClick={() => setAutoPing((v) => !v)}
            >
              {autoPing ? 'Stop 15s Auto-Ping' : 'Start 15s Auto-Ping'}
            </Button>
          </div>
        </div>

        {geoPermissionMsg && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            {geoPermissionMsg}
          </div>
        )}

        <form onSubmit={handleManualPing} className="grid gap-3 sm:grid-cols-3">
          <input
            type="number"
            step="any"
            value={latInput}
            onChange={(e) => setLatInput(e.target.value)}
            placeholder="Latitude (e.g. 25.2145)"
            className="h-10 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-tomato-500"
          />
          <input
            type="number"
            step="any"
            value={lngInput}
            onChange={(e) => setLngInput(e.target.value)}
            placeholder="Longitude (e.g. 75.8642)"
            className="h-10 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-tomato-500"
          />
          <Button
            type="submit"
            variant="outline"
            isLoading={pinging}
            disabled={!rider}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            Send Coordinates & Go Online
          </Button>
        </form>

        {locationState && (
          <div className="rounded-xl bg-fresh-50 p-3 text-xs text-fresh-700">
            Last confirmed ping: <strong>{locationState.lat}, {locationState.lng}</strong> at{' '}
            {formatDateTime(locationState.lastSeen)}
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmOffline}
        title="Go offline?"
        description="Going offline stops new delivery offers and reassigns any unanswered orders to other riders."
        confirmLabel="Go Offline"
        onConfirm={() => void handleGoOffline()}
        onCancel={() => setConfirmOffline(false)}
      />
    </DashboardLayout>
  );
}
