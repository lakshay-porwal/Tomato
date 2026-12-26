import { useCallback, useEffect, useState } from 'react';
import { Bike, RefreshCw } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listAdminRiders } from '../../api/riders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import type { AdminRiderSummary } from '../../types/api';
import { formatDateTime } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ADMIN_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function AdminRidersPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [riders, setRiders] = useState<AdminRiderSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const loadRiders = useCallback(async () => {
    try {
      const data = await listAdminRiders();
      setRiders(data);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not load riders',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadRiders();
  }, [loadRiders]);

  useOrdersLiveSync(() => {
    void loadRiders();
  });

  return (
    <DashboardLayout
      title="Admin Console"
      subtitle="Delivery Fleet"
      navItems={ADMIN_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-slate-900">Delivery Riders</h1>
          <p className="text-sm text-slate-600">
            Live availability and workload across registered delivery partners.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void loadRiders()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {riders.length === 0 && !loading ? (
        <EmptyState
          icon={<Bike className="h-7 w-7" />}
          title="No riders registered"
          description="Riders provisioned on Tomato will appear here automatically."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {riders.map((rider) => (
            <Card key={rider.id} className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">{rider.name}</h2>
                  <p className="text-xs text-slate-500">{rider.email}</p>
                </div>
                <Badge tone={rider.isOnline ? 'fresh' : 'red'}>
                  {rider.isOnline ? 'Online' : 'Offline'}
                </Badge>
              </div>
              <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs text-slate-600">
                <span>
                  Active Orders: <strong className="text-slate-900">{rider.activeOrders} / {rider.capacity}</strong>
                </span>
                <span>
                  {rider.lastSeen ? `Last active ${formatDateTime(rider.lastSeen)}` : 'Never active'}
                </span>
              </div>
            </Card>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
