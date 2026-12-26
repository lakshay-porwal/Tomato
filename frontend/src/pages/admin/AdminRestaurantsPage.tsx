import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Store } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getRestaurantMenu, listRestaurants } from '../../api/restaurants.api';
import { useToastStore } from '../../store/toastStore';
import type { RestaurantMenuResponse } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { subscribeMenuUpdated } from '../../utils/tabSync';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ADMIN_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function AdminRestaurantsPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [menus, setMenus] = useState<RestaurantMenuResponse[]>([]);
  const [loading, setLoading] = useState(true);

  const loadRestaurants = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listRestaurants();
      const results = await Promise.allSettled(list.map((r) => getRestaurantMenu(r.id)));
      const loaded: RestaurantMenuResponse[] = [];
      for (const r of results) {
        if (r.status === 'fulfilled') loaded.push(r.value);
      }
      setMenus(loaded);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not load restaurants',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadRestaurants();
    return subscribeMenuUpdated(() => {
      void loadRestaurants();
    });
  }, [loadRestaurants]);

  return (
    <DashboardLayout
      title="Admin Console"
      subtitle="Partner Kitchens & Menus"
      navItems={ADMIN_NAV_ITEMS}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-slate-900">
            Partner Restaurants
          </h1>
          <p className="text-sm text-slate-600">
            All registered restaurants and their active menu items.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void loadRestaurants()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {menus.length === 0 && !loading ? (
        <EmptyState
          icon={<Store className="h-7 w-7" />}
          title="No restaurants registered"
          description="Registered restaurants and their dishes will appear here."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {menus.map((entry) => (
            <Card key={entry.restaurant.id} className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-bold text-slate-900">
                  {entry.restaurant.name}
                </h2>
                <Badge tone="fresh">{entry.items.length} Dishes</Badge>
              </div>
              {entry.items.length === 0 ? (
                <p className="text-xs text-slate-500">No active dishes listed yet.</p>
              ) : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {entry.items.map((item) => (
                    <li key={item.id} className="flex items-center justify-between py-2">
                      <span className="font-medium text-slate-800">{item.name}</span>
                      <span className="font-display font-bold text-tomato-600">
                        {formatPrice(item.price)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}
    </DashboardLayout>
  );
}
