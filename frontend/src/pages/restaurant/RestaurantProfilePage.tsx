import { useEffect, useState } from 'react';
import { MapPin, Store, User } from 'lucide-react';
import { getMyRestaurant } from '../../api/restaurants.api';
import { useAuthStore } from '../../store/authStore';
import type { RestaurantListItem } from '../../types/api';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RESTAURANT_NAV_ITEMS } from '../../components/layout/portalNav';
import { RoleBadge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';

export function RestaurantProfilePage() {
  const user = useAuthStore((s) => s.user);
  const [restaurant, setRestaurant] = useState<RestaurantListItem | null>(null);

  useEffect(() => {
    void getMyRestaurant().then(setRestaurant).catch(() => setRestaurant(null));
  }, []);

  return (
    <DashboardLayout
      title="Restaurant Portal"
      subtitle="Account & Restaurant Details"
      navItems={RESTAURANT_NAV_ITEMS}
    >
      <h1 className="font-display text-2xl font-extrabold text-slate-900">Restaurant Profile</h1>

      {user && (
        <Card className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-700">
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

          {restaurant && (
            <div className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
              <div className="rounded-xl bg-cream-50 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-slate-600">
                  <Store className="h-4 w-4 text-tomato-500" /> Restaurant
                </div>
                <p className="mt-1 font-display text-sm font-bold text-slate-900">
                  {restaurant.name}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-slate-400">{restaurant.id}</p>
              </div>
              <div className="rounded-xl bg-cream-50 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-slate-600">
                  <MapPin className="h-4 w-4 text-skyinfo-600" /> Kitchen Coordinates
                </div>
                <p className="mt-1 font-mono text-sm font-bold text-slate-900">
                  {restaurant.latitude}, {restaurant.longitude}
                </p>
                <p className="mt-0.5 text-slate-500">{restaurant.menuItemCount} active menu items</p>
              </div>
            </div>
          )}
        </Card>
      )}
    </DashboardLayout>
  );
}
