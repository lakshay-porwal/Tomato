import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Banknote,
  Bike,
  Calendar,
  CheckCircle2,
  IndianRupee,
  Radio,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getMyRiderEarnings } from '../../api/riders.api';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import type { RiderEarningsDto } from '../../types/api';
import { formatDateTime, formatPrice } from '../../utils/format';

export function RiderEarningsPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [earnings, setEarnings] = useState<RiderEarningsDto | null>(null);
  const [loading, setLoading] = useState(true);

  const loadEarnings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getMyRiderEarnings();
      setEarnings(data);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load rider earnings',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadEarnings();
  }, [loadEarnings]);

  const liveConnected = useOrdersLiveSync(() => {
    void loadEarnings();
  });

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Live rider payout ledger"
      navItems={RIDER_NAV_ITEMS}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Total Earnings</h1>
            <p className="text-sm text-slate-600">
              Completed delivery payouts and COD cash collection summary.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live Sync' : 'Updating'}
            </Badge>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadEarnings()}
              isLoading={loading}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              Refresh
            </Button>
          </div>
        </div>
      {!earnings && loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-2xl bg-slate-200/70" />
          ))}
        </div>
      ) : !earnings ? (
        <EmptyState
          icon={<Wallet className="h-7 w-7" />}
          title="No earnings data available"
          description="Complete deliveries to see your payouts here."
        />
      ) : (
        <div className="space-y-6">
          {/* Payout Formula Banner */}
          <Card className="border-skyinfo-200 bg-skyinfo-50/50 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-skyinfo-700">
                <Wallet className="h-4 w-4" />
                <span>Payout Formula: {earnings.payoutRule}</span>
              </div>
              <Badge tone="sky">{earnings.deliveredCount} Delivered</Badge>
            </div>
          </Card>

          {/* Primary KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="border-fresh-200 bg-fresh-50/40">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-fresh-700">Total Earnings</span>
                <IndianRupee className="h-4 w-4 text-fresh-600" />
              </div>
              <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
                {formatPrice(earnings.totalEarnings)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                Order volume delivered: {formatPrice(earnings.totalOrderValueDelivered)}
              </p>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Today (UTC)</span>
                <Calendar className="h-4 w-4 text-tomato-500" />
              </div>
              <p className="mt-2 font-display text-2xl font-extrabold text-slate-900">
                {formatPrice(earnings.todayEarnings)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                7-day total: {formatPrice(earnings.weekEarnings)}
              </p>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Avg Per Delivery</span>
                <Bike className="h-4 w-4 text-skyinfo-600" />
              </div>
              <p className="mt-2 font-display text-2xl font-extrabold text-slate-900">
                {formatPrice(earnings.averagePayoutPerDelivery)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Active deliveries right now: {earnings.activeDeliveriesCount}
              </p>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">COD Cash Summary</span>
                <Banknote className="h-4 w-4 text-amber-600" />
              </div>
              <p className="mt-2 font-display text-2xl font-extrabold text-amber-700">
                {formatPrice(earnings.codCashCollected)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Active COD to collect: {formatPrice(earnings.codCashPending)}
              </p>
            </Card>
          </div>

          {/* Delivery Payout History */}
          <Card>
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slate-900">
                Delivery Payout History
              </h2>
              <Badge tone="fresh">
                <CheckCircle2 className="h-3 w-3" />
                {earnings.deliveredCount} Completed
              </Badge>
            </div>

            {earnings.recentDeliveries.length === 0 ? (
              <EmptyState
                icon={<Bike className="h-7 w-7" />}
                title="No completed deliveries yet"
                description="Mark an assigned delivery as DELIVERED to earn your payout."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {earnings.recentDeliveries.map((item) => (
                  <Link
                    key={item.id}
                    to={`/rider/deliveries/${item.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-2 py-3.5 transition-colors hover:bg-cream-50/60"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-sm font-bold text-slate-900">
                          {item.restaurantName}
                        </span>
                        <Badge tone={item.paymentMethod === 'COD' ? 'amber' : 'fresh'}>
                          {item.paymentMethod}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Order #{item.id.slice(0, 8)} (Value {formatPrice(item.orderTotal)}) ·
                        Delivered {formatDateTime(item.deliveredAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-display text-base font-extrabold text-fresh-700">
                        +{formatPrice(item.deliveryPayout)}
                      </span>
                      <ArrowRight className="h-4 w-4 text-slate-400" />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
      </div>
    </DashboardLayout>
  );
}
