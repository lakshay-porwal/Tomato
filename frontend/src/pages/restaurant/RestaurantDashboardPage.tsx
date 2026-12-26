import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ChefHat, ClipboardList, Radio, RefreshCw, UtensilsCrossed } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { listOrders } from '../../api/orders.api';
import { getMyRestaurant, getRestaurantMenu } from '../../api/restaurants.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { OrderDto, RestaurantListItem, RestaurantMenuResponse } from '../../types/api';
import { formatPrice, shortId } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RESTAURANT_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge, OrderStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function RestaurantDashboardPage() {
  const { setActiveRestaurantId } = useWorkspaceStore();

  const [restaurant, setRestaurant] = useState<RestaurantListItem | null>(null);
  const [menuData, setMenuData] = useState<RestaurantMenuResponse | null>(null);
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [rest, allOrders] = await Promise.all([
        getMyRestaurant().catch(() => null),
        listOrders().catch(() => []),
      ]);
      setRestaurant(rest);
      setOrders(allOrders);
      if (rest) {
        setActiveRestaurantId(rest.id);
        const menuRes = await getRestaurantMenu(rest.id).catch(() => null);
        setMenuData(menuRes);
      }
    } finally {
      setLoading(false);
    }
  }, [setActiveRestaurantId]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  const liveConnected = useOrdersLiveSync(() => {
    void loadWorkspaceData();
  });

  const placedCount = orders.filter((o) => o.status === 'PLACED').length;
  const acceptedCount = orders.filter((o) => o.status === 'ACCEPTED').length;
  const readyCount = orders.filter((o) => o.status === 'READY').length;
  const deliveredCount = orders.filter((o) => o.status === 'DELIVERED').length;

  const chartData = [
    { status: 'PLACED', count: placedCount },
    { status: 'ACCEPTED', count: acceptedCount },
    { status: 'READY', count: readyCount },
    { status: 'PICKED_UP', count: orders.filter((o) => o.status === 'PICKED_UP').length },
    { status: 'DELIVERED', count: deliveredCount },
  ];

  return (
    <DashboardLayout
      title="Restaurant Portal"
      subtitle={restaurant ? restaurant.name : 'Kitchen & Order Operations'}
      navItems={RESTAURANT_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">
              {restaurant ? restaurant.name : 'Restaurant Dashboard'}
            </h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            Incoming orders and kitchen status update automatically.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadWorkspaceData()}
          isLoading={loading}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {/* Metrics */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Total Orders</span>
            <ClipboardList className="h-5 w-5 text-skyinfo-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">{orders.length}</p>
          <p className="mt-1 text-xs text-slate-500">All orders</p>
        </Card>
        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">New Orders (PLACED)</span>
            <ChefHat className="h-5 w-5 text-amber-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">{placedCount}</p>
          <p className="mt-1 text-xs text-slate-500">Waiting to accept</p>
        </Card>
        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Preparing / Ready</span>
            <CheckCircle2 className="h-5 w-5 text-fresh-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {acceptedCount + readyCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">ACCEPTED + READY</p>
        </Card>
        <Card>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Active Menu Items</span>
            <UtensilsCrossed className="h-5 w-5 text-tomato-500" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-slate-900">
            {menuData ? menuData.items.length : restaurant?.menuItemCount ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">Available dishes</p>
        </Card>
      </div>

      {/* Chart + Recent Orders */}
      {orders.length === 0 ? (
        <EmptyState
          icon={<ClipboardList className="h-7 w-7" />}
          title="No orders yet"
          description="Keep this tab open—when a customer places an order from another tab, it will appear here immediately."
          action={
            <Link to="/restaurant/orders">
              <Button variant="primary">Open Orders Queue</Button>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h2 className="mb-4 font-display text-base font-bold text-slate-900">
              Order Status Distribution
            </h2>
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <XAxis dataKey="status" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#E23744" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-slate-900">Recent Orders</h2>
              <Link
                to="/restaurant/orders"
                className="text-xs font-semibold text-tomato-600 hover:underline"
              >
                Manage Queue →
              </Link>
            </div>
            <div className="space-y-3">
              {orders.slice(0, 5).map((order) => (
                <Link
                  key={order.id}
                  to={`/restaurant/orders/${order.id}`}
                  className="flex items-center justify-between rounded-xl border border-slate-100 p-3 hover:bg-cream-50"
                >
                  <div>
                    <p className="font-mono text-xs font-bold text-slate-800">
                      {shortId(order.id)} • {order.paymentMethod}
                    </p>
                    <p className="text-xs text-slate-500">
                      {order.items.length} item(s) • {formatPrice(order.total)}
                    </p>
                  </div>
                  <OrderStatusBadge status={order.status} />
                </Link>
              ))}
            </div>
          </Card>
        </div>
      )}
    </DashboardLayout>
  );
}
