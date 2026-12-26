import { useEffect, useState } from 'react';
import { Bike, MapPin, User } from 'lucide-react';
import { getMyRider } from '../../api/riders.api';
import { useAuthStore } from '../../store/authStore';
import type { RiderProfileDto } from '../../types/api';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RIDER_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge, RoleBadge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';

export function RiderProfilePage() {
  const user = useAuthStore((s) => s.user);
  const [rider, setRider] = useState<RiderProfileDto | null>(null);

  useEffect(() => {
    void getMyRider().then(setRider).catch(() => setRider(null));
  }, []);

  return (
    <DashboardLayout
      title="Rider Portal"
      subtitle="Account & Rider Status"
      navItems={RIDER_NAV_ITEMS}
    >
      <h1 className="font-display text-2xl font-extrabold text-slate-900">Rider Profile</h1>

      {user && (
        <Card className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-skyinfo-50 text-skyinfo-700">
              <User className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-lg font-bold text-slate-900">{user.name}</h2>
                <RoleBadge role={user.role} />
              </div>
              <p className="text-xs text-slate-500">{user.email}</p>
            </div>
          </div>

          {rider && (
            <div className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
              <div className="rounded-xl bg-cream-50 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold text-slate-600">
                    <Bike className="h-4 w-4 text-tomato-500" /> Rider Status
                  </span>
                  <Badge tone={rider.isOnline ? 'fresh' : 'red'}>
                    {rider.isOnline ? 'Online' : 'Offline'}
                  </Badge>
                </div>
                <p className="mt-1 font-display text-sm font-bold text-slate-900">
                  Active Orders: {rider.activeOrders} / {rider.capacity}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-slate-400">{rider.id}</p>
              </div>

              <div className="rounded-xl bg-cream-50 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-slate-600">
                  <MapPin className="h-4 w-4 text-skyinfo-600" /> Last Known Location
                </div>
                <p className="mt-1 font-mono text-sm font-bold text-slate-900">
                  {rider.location
                    ? `${rider.location.lat.toFixed(5)}, ${rider.location.lng.toFixed(5)}`
                    : 'Not shared yet'}
                </p>
              </div>
            </div>
          )}
        </Card>
      )}
    </DashboardLayout>
  );
}
