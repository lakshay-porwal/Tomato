import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, History, RefreshCw } from 'lucide-react';
import { listOrders } from '../../api/orders.api';
import type { OrderDto } from '../../types/api';
import { formatDateTime, formatPrice, shortId } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { OrderStatusBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function RiderHistoryPage() {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const all = await listOrders();
      setOrders(all.filter((o) => o.status === 'DELIVERED' || o.status === 'CANCELLED'));
    } catch {
      setOrders([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Completed Deliveries"
      navItems={RIDER_NAV_ITEMS}
    >
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-extrabold text-slate-900">Delivery History</h1>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void loadHistory()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {orders.length === 0 && !loading ? (
        <EmptyState
          icon={<History className="h-7 w-7" />}
          title="No completed deliveries yet"
          description="Deliveries you complete will automatically appear here."
        />
      ) : (
        <div className="space-y-3">
          {orders.map((order) => (
            <Card key={order.id} className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-base font-bold text-slate-900">
                    {order.restaurant.name}
                  </h2>
                  <OrderStatusBadge status={order.status} />
                </div>
                <p className="text-xs text-slate-500">
                  {shortId(order.id)} • {formatDateTime(order.updatedAt)} •{' '}
                  {formatPrice(order.total)}
                </p>
              </div>
              <Link to={`/rider/deliveries/${order.id}`}>
                <Button
                  variant="outline"
                  size="sm"
                  rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                >
                  View
                </Button>
              </Link>
            </Card>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
