import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  IndianRupee,
  Radio,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getMyRestaurantEarnings } from '../../api/restaurants.api';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RESTAURANT_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import type { RestaurantEarningsDto } from '../../types/api';
import { formatDateTime, formatPrice } from '../../utils/format';

export function RestaurantEarningsPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [earnings, setEarnings] = useState<RestaurantEarningsDto | null>(null);
  const [loading, setLoading] = useState(true);

  const loadEarnings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getMyRestaurantEarnings();
      setEarnings(data);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load restaurant earnings',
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
      title="Restaurant Portal"
      subtitle={earnings ? earnings.restaurantName : 'Kitchen revenue & payouts'}
      navItems={RESTAURANT_NAV_ITEMS}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Total Earnings</h1>
            <p className="text-sm text-slate-600">
              Real-time revenue & settlement summary across delivered orders.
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
          icon={<IndianRupee className="h-7 w-7" />}
          title="No earnings data found"
          description="Verify your restaurant profile or place/complete an order to see live earnings."
        />
      ) : (
        <div className="space-y-6">
          {/* Primary KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="border-fresh-200 bg-fresh-50/40">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-fresh-700">Total Net Earnings</span>
                <IndianRupee className="h-4 w-4 text-fresh-600" />
              </div>
              <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
                {formatPrice(earnings.totalEarnings)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                Across {earnings.deliveredOrdersCount} delivered orders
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
                <span className="text-xs font-semibold text-slate-500">In-Flight Settlement</span>
                <Clock className="h-4 w-4 text-amber-600" />
              </div>
              <p className="mt-2 font-display text-2xl font-extrabold text-amber-700">
                {formatPrice(earnings.pendingSettlement)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {earnings.activeOrdersCount} active orders · COD pending:{' '}
                {formatPrice(earnings.codPendingSettlement)}
              </p>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Avg Order Value</span>
                <TrendingUp className="h-4 w-4 text-skyinfo-600" />
              </div>
              <p className="mt-2 font-display text-2xl font-extrabold text-slate-900">
                {formatPrice(earnings.averageOrderValue)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Cancelled orders: {earnings.cancelledOrdersCount}
              </p>
            </Card>
          </div>

          {/* Payment Split */}
          <Card>
            <h2 className="font-display text-base font-bold text-slate-900">
              Completed Revenue by Payment Method
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-cream-50/70 p-4">
                <p className="text-xs font-semibold text-slate-500">Online / UPI Paid</p>
                <p className="mt-1 font-display text-xl font-extrabold text-slate-900">
                  {formatPrice(earnings.paymentBreakdown.onlineOrUpiTotal)}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-cream-50/70 p-4">
                <p className="text-xs font-semibold text-slate-500">Cash on Delivery (COD)</p>
                <p className="mt-1 font-display text-xl font-extrabold text-slate-900">
                  {formatPrice(earnings.paymentBreakdown.codTotal)}
                </p>
              </div>
            </div>
          </Card>

          {/* Recent Delivered Ledger */}
          <Card>
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slate-900">
                Delivered Order Ledger
              </h2>
              <Badge tone="fresh">
                <CheckCircle2 className="h-3 w-3" />
                {earnings.deliveredOrdersCount} Completed
              </Badge>
            </div>

            {earnings.recentTransactions.length === 0 ? (
              <EmptyState
                icon={<IndianRupee className="h-7 w-7" />}
                title="No delivered orders yet"
                description="Completed deliveries will appear here with exact amounts and timestamps."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {earnings.recentTransactions.map((tx) => (
                  <Link
                    key={tx.id}
                    to={`/restaurant/orders/${tx.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 py-3.5 transition-colors hover:bg-cream-50/60 rounded-xl px-2"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-sm font-bold text-slate-900">
                          Order #{tx.id.slice(0, 8)}
                        </span>
                        <Badge tone={tx.paymentMethod === 'COD' ? 'amber' : 'fresh'}>
                          {tx.paymentMethod}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {tx.customerName} · {tx.itemCount} items · Delivered{' '}
                        {formatDateTime(tx.deliveredAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-display text-base font-extrabold text-fresh-700">
                        +{formatPrice(tx.total)}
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
