import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { listAdminDispatchOffers } from '../../api/riders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import type { AdminDispatchOfferSummary } from '../../types/api';
import { formatDateTime, shortId } from '../../utils/format';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ADMIN_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

const OFFER_TONE: Record<AdminDispatchOfferSummary['status'], 'amber' | 'fresh' | 'slate' | 'red'> = {
  PENDING: 'amber',
  ACCEPTED: 'fresh',
  EXPIRED: 'slate',
  REJECTED: 'red',
};

export function AdminDispatchPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [offers, setOffers] = useState<AdminDispatchOfferSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const loadOffers = useCallback(async () => {
    try {
      const data = await listAdminDispatchOffers();
      setOffers(data);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not load dispatch activity',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadOffers();
  }, [loadOffers]);

  useOrdersLiveSync(() => {
    void loadOffers();
  });

  return (
    <DashboardLayout
      title="Admin Console"
      subtitle="Dispatch Activity"
      navItems={ADMIN_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-slate-900">
            Dispatch Activity
          </h1>
          <p className="text-sm text-slate-600">
            Recent rider assignment offers and responses in real time.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void loadOffers()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {offers.length === 0 && !loading ? (
        <EmptyState
          icon={<Activity className="h-7 w-7" />}
          title="No dispatch activity yet"
          description="Rider offers will appear here as orders become ready for pickup."
        />
      ) : (
        <div className="space-y-3">
          {offers.map((offer) => (
            <Card key={offer.id} className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-sm font-bold text-slate-900">
                    {offer.restaurantName} • Order #{shortId(offer.orderId).toUpperCase()}
                  </h2>
                  <Badge tone={OFFER_TONE[offer.status]}>{offer.status}</Badge>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Rider: <strong className="text-slate-700">{offer.riderName}</strong> • Sent{' '}
                  {formatDateTime(offer.createdAt)}
                </p>
              </div>
            </Card>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
