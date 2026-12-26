import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  CheckCircle2,
  Database,
  DollarSign,
  Package,
  Radio,
  RefreshCw,
} from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { listOrders } from '../../api/orders.api';
import { checkReadiness } from '../../api/system.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import type { HealthResponse, OrderDto } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ADMIN_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

export function AdminDashboardPage() {
  const [readiness, setReadiness] = useState<HealthResponse | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setReadinessError(null);
    try {
      const [ready, allOrders] = await Promise.all([
        checkReadiness().catch(() => null),
        listOrders().catch(() => []),
      ]);
      if (ready) {
        setReadiness(ready);
      } else {
        setReadinessError('Readiness check failed (/ready returned 503 or unreachable).');
        setReadiness(null);
      }
      setOrders(allOrders);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const liveConnected = useOrdersLiveSync(() => {
    void loadData();
  });

  const activeDeliveries = orders.filter(
    (o) => o.status === 'READY' || o.status === 'PICKED_UP',
  ).length;
  const completedOrders = orders.filter((o) => o.status === 'DELIVERED').length;
  const succeededRevenue = orders
    .filter((o) => o.paymentStatus === 'SUCCEEDED')
    .reduce((sum, o) => sum + Number(o.total), 0);

  const statusChart = [
    { name: 'PLACED', count: orders.filter((o) => o.status === 'PLACED').length },
    { name: 'ACCEPTED', count: orders.filter((o) => o.status === 'ACCEPTED').length },
    { name: 'READY', count: orders.filter((o) => o.status === 'READY').length },
    { name: 'PICKED_UP', count: orders.filter((o) => o.status === 'PICKED_UP').length },
    { name: 'DELIVERED', count: completedOrders },
    { name: 'CANCELLED', count: orders.filter((o) => o.status === 'CANCELLED').length },
  ];

  return (
    <DashboardLayout
      title="Admin Console"
      subtitle="Platform Telemetry & Overrides"
      navItems={ADMIN_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Admin Dashboard</h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            Platform operations, order volume, and service status.
          </p>
        </div>
        <div className="flex gap-2">
          <Link to="/admin/orders">
            <Button variant="primary" size="sm">
              Manage Orders
            </Button>
          </Link>
          <Button
            variant="outline"
            size="sm"
            isLoading={loading}
            onClick={() => void loadData()}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Infrastructure Health */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Database className="h-5 w-5 text-skyinfo-600" />
            <h2 className="font-display text-base font-bold text-slate-900">
              Platform Health
            </h2>
          </div>
          {readiness ? (
            <div className="flex flex-wrap gap-2">
              <Badge tone="fresh">System: {readiness.status.toUpperCase()}</Badge>
              <Badge tone="sky">Database: {readiness.dependencies?.postgres ?? 'up'}</Badge>
              <Badge tone="purple">Cache: {readiness.dependencies?.redis ?? 'up'}</Badge>
            </div>
          ) : (
            <Badge tone="red">{readinessError || 'Checking...'}</Badge>
          )}
        </div>
      </Card>

      {/* Metrics Grid */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Total Orders</span>
            <Package className="h-5 w-5 text-tomato-500" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {orders.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">Latest 100 orders</p>
        </Card>

        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Active Deliveries</span>
            <Activity className="h-5 w-5 text-skyinfo-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {activeDeliveries}
          </p>
          <p className="mt-1 text-xs text-slate-500">READY + PICKED_UP</p>
        </Card>

        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Completed Orders</span>
            <CheckCircle2 className="h-5 w-5 text-fresh-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {completedOrders}
          </p>
          <p className="mt-1 text-xs text-slate-500">DELIVERED</p>
        </Card>

        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Settled Revenue</span>
            <DollarSign className="h-5 w-5 text-fresh-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {formatPrice(succeededRevenue)}
          </p>
          <p className="mt-1 text-xs text-slate-500">SUCCEEDED payments</p>
        </Card>
      </div>

      {orders.length > 0 && (
        <Card>
          <h2 className="mb-4 font-display text-base font-bold text-slate-900">
            Order Status Breakdown
          </h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={statusChart}>
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#7C3AED" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
    </DashboardLayout>
  );
}
