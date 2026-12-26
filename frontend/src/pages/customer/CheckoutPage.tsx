import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Banknote,
  CheckCircle2,
  LocateFixed,
  ShoppingBag,
  Smartphone,
} from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { confirmUpiPayment, createOrder } from '../../api/orders.api';
import { useAuthStore } from '../../store/authStore';
import { useCartStore } from '../../store/cartStore';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { PaymentMethod } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tomato-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function CheckoutPage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const { restaurantId, restaurantName, items, clearCart, getSubtotal } = useCartStore();
  const { deliveryLocation, setDeliveryLocation, addCustomerOrderId } = useWorkspaceStore();
  const addToast = useToastStore((s) => s.addToast);

  const [latInput, setLatInput] = useState(deliveryLocation ? String(deliveryLocation.lat) : '');
  const [lngInput, setLngInput] = useState(deliveryLocation ? String(deliveryLocation.lng) : '');
  const [paymentMethod, setPaymentMethod] = useState<Extract<PaymentMethod, 'UPI' | 'COD'>>('UPI');
  const [upiId, setUpiId] = useState('');
  const [idempotencyKey] = useState(() => generateIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (items.length === 0 || !restaurantId) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <EmptyState
          icon={<ShoppingBag className="h-7 w-7" />}
          title="Nothing to check out"
          description="Add dishes to your cart before proceeding to checkout."
          action={
            <Link to="/restaurants">
              <Button variant="primary">Browse Restaurants</Button>
            </Link>
          }
        />
      </div>
    );
  }

  const handleUseLocation = () => {
    if (!('geolocation' in navigator)) {
      addToast({ type: 'warning', title: 'Geolocation not supported by browser' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        setLatInput(String(lat));
        setLngInput(String(lng));
        setDeliveryLocation({ lat, lng, label: 'Current GPS Location' });
        addToast({ type: 'success', title: 'GPS coordinates attached' });
      },
      (err) => {
        setLocating(false);
        addToast({ type: 'error', title: 'Location error', description: err.message });
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handlePlaceOrder = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!user) {
      navigate('/auth/login', { state: { from: '/checkout' } });
      return;
    }

    const trimmedLat = latInput.trim();
    const trimmedLng = lngInput.trim();
    if ((trimmedLat && !trimmedLng) || (!trimmedLat && trimmedLng)) {
      setError('Both delivery latitude and longitude must be provided together (or leave both empty).');
      return;
    }

    let delivery_lat: number | undefined;
    let delivery_lng: number | undefined;
    if (trimmedLat && trimmedLng) {
      delivery_lat = Number(trimmedLat);
      delivery_lng = Number(trimmedLng);
      if (
        !Number.isFinite(delivery_lat) ||
        delivery_lat < -90 ||
        delivery_lat > 90 ||
        !Number.isFinite(delivery_lng) ||
        delivery_lng < -180 ||
        delivery_lng > 180
      ) {
        setError('Latitude must be [-90, 90] and longitude must be [-180, 180].');
        return;
      }
    }

    const trimmedUpi = upiId.trim();
    if (paymentMethod === 'UPI' && trimmedUpi && !/^[\w.\-]+@[\w.\-]+$/.test(trimmedUpi)) {
      setError('Enter a valid UPI ID (e.g. yourname@upi) or leave it blank.');
      return;
    }

    setSubmitting(true);
    try {
      const order = await createOrder(
        {
          restaurant_id: restaurantId,
          items: items.map((item) => ({
            menu_item_id: item.menuItemId,
            quantity: item.quantity,
          })),
          payment_method: paymentMethod,
          ...(delivery_lat !== undefined && delivery_lng !== undefined
            ? { delivery_lat, delivery_lng }
            : {}),
        },
        idempotencyKey,
      );

      let finalPaymentStatus = order.paymentStatus;
      let mockDisabled = false;
      if (paymentMethod === 'UPI') {
        try {
          const upiResult = await confirmUpiPayment(order.id, trimmedUpi || undefined);
          finalPaymentStatus = upiResult.paymentStatus;
        } catch (upiErr) {
          const normalized = normalizeApiError(upiErr);
          if (normalized.code === 'MOCK_PAYMENT_DISABLED' || normalized.statusCode === 403) {
            mockDisabled = true;
          } else {
            throw upiErr;
          }
        }
      }

      addCustomerOrderId(order.id);
      clearCart();
      addToast({
        type: mockDisabled ? 'info' : 'success',
        title:
          paymentMethod === 'COD'
            ? 'COD order placed!'
            : mockDisabled
              ? 'Order placed (awaiting UPI webhook)'
              : 'Order placed & paid via dev mock UPI!',
        description:
          paymentMethod === 'COD'
            ? 'Pay cash on delivery. Restaurant can accept your order now.'
            : mockDisabled
              ? 'Dev mock UPI confirmation is disabled; payment will succeed once the signed payment webhook confirms it.'
              : `Order ${order.id.slice(0, 8)} • Payment: ${finalPaymentStatus}`,
      });
      navigate(`/orders/${order.id}`, { replace: true });
    } catch (err) {
      const apiErr = normalizeApiError(err);
      setError(apiErr.message);
      addToast({ type: 'error', title: 'Checkout failed', description: apiErr.message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div>
        <h1 className="font-display text-2xl font-extrabold text-slate-900">Checkout</h1>
        <p className="text-sm text-slate-600">
          Review your order from <strong>{restaurantName}</strong>, pick UPI or COD, and place it.
        </p>
      </div>

      <form onSubmit={handlePlaceOrder} className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* Payment Method Selection */}
          <Card>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slate-900">Payment Method</h2>
              <Badge tone="fresh">Instant Checkout</Badge>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setPaymentMethod('UPI')}
                className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-all ${
                  paymentMethod === 'UPI'
                    ? 'border-tomato-500 bg-tomato-50/70 ring-2 ring-tomato-100'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-tomato-500 text-white">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <p className="font-display text-sm font-bold text-slate-900">UPI Instant Pay</p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Pay immediately via GPay, PhonePe, Paytm, or UPI ID.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setPaymentMethod('COD')}
                className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-all ${
                  paymentMethod === 'COD'
                    ? 'border-fresh-600 bg-fresh-50/70 ring-2 ring-fresh-100'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-fresh-600 text-white">
                  <Banknote className="h-5 w-5" />
                </div>
                <div>
                  <p className="font-display text-sm font-bold text-slate-900">
                    Cash on Delivery (COD)
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Pay cash at delivery. Restaurant can accept right away.
                  </p>
                </div>
              </button>
            </div>

            {paymentMethod === 'UPI' && (
              <div className="mt-4 rounded-xl border border-slate-200 bg-cream-50 p-3.5">
                <label htmlFor="upi-id" className="block text-xs font-semibold text-slate-700">
                  UPI ID (Optional)
                </label>
                <input
                  id="upi-id"
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="e.g. yourname@okicici or yourname@upi"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
                />
              </div>
            )}
          </Card>

          {/* Delivery Location */}
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  Delivery Location (Optional)
                </h2>
                <p className="text-xs text-slate-500">
                  Helps calculate accurate delivery arrival times.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleUseLocation}
                isLoading={locating}
                leftIcon={<LocateFixed className="h-4 w-4 text-tomato-500" />}
              >
                Use My GPS
              </Button>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="delivery-lat" className="block text-xs font-semibold text-slate-700">
                  Latitude
                </label>
                <input
                  id="delivery-lat"
                  type="number"
                  step="any"
                  value={latInput}
                  onChange={(e) => setLatInput(e.target.value)}
                  placeholder="e.g. 25.225"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
                />
              </div>
              <div>
                <label htmlFor="delivery-lng" className="block text-xs font-semibold text-slate-700">
                  Longitude
                </label>
                <input
                  id="delivery-lng"
                  type="number"
                  step="any"
                  value={lngInput}
                  onChange={(e) => setLngInput(e.target.value)}
                  placeholder="e.g. 75.875"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
                />
              </div>
            </div>
          </Card>
        </div>

        {/* Summary */}
        <div>
          <Card className="sticky top-24 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">Order Summary</h2>
            <ul className="divide-y divide-slate-100 text-sm">
              {items.map((item) => (
                <li key={item.menuItemId} className="flex justify-between gap-2 py-2.5">
                  <span className="text-slate-700">
                    {item.quantity} × {item.name}
                  </span>
                  <span className="font-semibold text-slate-900">
                    {formatPrice(item.unitPrice * item.quantity)}
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between border-t border-slate-100 pt-3">
              <span className="font-display text-base font-bold text-slate-900">Total</span>
              <span className="font-display text-xl font-extrabold text-tomato-600">
                {formatPrice(getSubtotal())}
              </span>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-tomato-700"
              >
                {error}
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isLoading={submitting}
              leftIcon={<CheckCircle2 className="h-4 w-4" />}
            >
              {paymentMethod === 'UPI'
                ? `Pay ${formatPrice(getSubtotal())} via UPI`
                : `Place COD Order (${formatPrice(getSubtotal())})`}
            </Button>
          </Card>
        </div>
      </form>
    </div>
  );
}
