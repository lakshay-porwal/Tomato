import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Radio, RefreshCw, X } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import {
  acceptRiderOffer,
  getMyRider,
  getRiderOffers,
  rejectRiderOffer,
} from '../../api/riders.api';
import { useOrdersLiveSync } from '../../hooks/useOrdersLiveSync';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { RiderOfferSummary } from '../../types/api';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function RiderOffersPage() {
  const navigate = useNavigate();
  const { activeRiderId, setActiveRiderId, addRiderActiveOrderId } = useWorkspaceStore();
  const addToast = useToastStore((s) => s.addToast);

  const [riderId, setRiderId] = useState<string | null>(activeRiderId);
  const [offers, setOffers] = useState<RiderOfferSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [mutatingOfferId, setMutatingOfferId] = useState<string | null>(null);

  const loadOffers = useCallback(async () => {
    try {
      let currentId = riderId;
      if (!currentId) {
        const profile = await getMyRider();
        currentId = profile.id;
        setRiderId(currentId);
        setActiveRiderId(currentId);
      }
      const list = await getRiderOffers(currentId);
      setOffers(list);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not fetch offers',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [riderId, setActiveRiderId, addToast]);

  useEffect(() => {
    void loadOffers();
  }, [loadOffers]);

  const liveConnected = useOrdersLiveSync(() => {
    void loadOffers();
  });

  const handleAccept = async (offerId: string) => {
    if (!riderId) return;
    setMutatingOfferId(offerId);
    try {
      const res = await acceptRiderOffer(riderId, offerId);
      addRiderActiveOrderId(res.order.id);
      setOffers((prev) => prev.filter((o) => o.offer_id !== offerId));
      addToast({
        type: 'success',
        title: 'Offer accepted!',
        description: `Assigned to order ${res.order.id.slice(0, 8)}`,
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

  const handleReject = async (offerId: string) => {
    if (!riderId) return;
    setMutatingOfferId(offerId);
    try {
      const res = await rejectRiderOffer(riderId, offerId);
      setOffers((prev) => prev.filter((o) => o.offer_id !== offerId));
      addToast({
        type: 'info',
        title: 'Offer rejected',
        description: res.reofferScheduled
          ? 'Re-dispatch scheduled for another rider.'
          : undefined,
      });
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

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Incoming Dispatch Offers"
      navItems={RIDER_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-extrabold text-slate-900">Incoming Offers</h1>
            <Badge tone={liveConnected ? 'fresh' : 'slate'}>
              <Radio className="h-3 w-3" />
              {liveConnected ? 'Live' : 'Updating'}
            </Badge>
          </div>
          <p className="text-sm text-slate-600">
            New dispatch offers appear automatically when you are online.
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
          icon={<Radio className="h-7 w-7" />}
          title="No pending dispatch offers"
          description="Go online on your Rider Dashboard to receive nearby delivery requests."
        />
      ) : (
        <div className="space-y-3">
          {offers.map((offer) => (
            <Card key={offer.offer_id} className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Badge tone="amber">PENDING OFFER</Badge>
                  <span className="font-mono text-xs text-slate-500">
                    Offer {offer.offer_id.slice(0, 8)}
                  </span>
                </div>
                <p className="mt-1 font-display text-base font-bold text-slate-900">
                  Order {offer.order_id.slice(0, 8)}
                </p>
                <p className="font-mono text-xs text-slate-500">{offer.order_id}</p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="success"
                  size="sm"
                  isLoading={mutatingOfferId === offer.offer_id}
                  onClick={() => void handleAccept(offer.offer_id)}
                  leftIcon={<Check className="h-4 w-4" />}
                >
                  Accept
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  isLoading={mutatingOfferId === offer.offer_id}
                  onClick={() => void handleReject(offer.offer_id)}
                  leftIcon={<X className="h-4 w-4" />}
                >
                  Reject
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
