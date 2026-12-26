import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Search, Store } from 'lucide-react';
import { getRestaurantMenu, listRestaurants } from '../../api/restaurants.api';
import type { RestaurantMenuResponse } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { getRestaurantBanner } from '../../utils/foodMedia';
import { subscribeMenuUpdated } from '../../utils/tabSync';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

const CUISINE_FILTERS = [
  { label: 'All', query: '' },
  { label: 'Pizza', query: 'pizza' },
  { label: 'Burgers', query: 'burger' },
  { label: 'Biryani', query: 'biryani' },
  { label: 'Paneer & Curry', query: 'paneer' },
  { label: 'Bowls & Ramen', query: 'bowl' },
  { label: 'Salads', query: 'salad' },
];

export function RestaurantsPage() {
  const [searchParams] = useSearchParams();
  const [filterText, setFilterText] = useState(searchParams.get('q') ?? '');
  const [selectedCuisine, setSelectedCuisine] = useState('');
  const [menus, setMenus] = useState<RestaurantMenuResponse[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchAll = useCallback(async () => {
    try {
      const restaurants = await listRestaurants();
      if (restaurants.length === 0) {
        setMenus([]);
        return;
      }
      const results = await Promise.allSettled(restaurants.map((r) => getRestaurantMenu(r.id)));
      const ok: RestaurantMenuResponse[] = [];
      for (const r of results) {
        if (r.status === 'fulfilled') ok.push(r.value);
      }
      setMenus(ok);
    } catch {
      setMenus([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
    return subscribeMenuUpdated(() => {
      void fetchAll();
    });
  }, [fetchAll]);

  const filteredMenus = menus.filter((entry) => {
    const q = (filterText || selectedCuisine).trim().toLowerCase();
    if (!q) return true;
    return (
      entry.restaurant.name.toLowerCase().includes(q) ||
      entry.items.some((i) => i.name.toLowerCase().includes(q))
    );
  });

  const getMinPrice = (entry: RestaurantMenuResponse): number | null => {
    if (entry.items.length === 0) return null;
    return Math.min(...entry.items.map((i) => Number(i.price)).filter(Number.isFinite));
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div>
        <h1 className="font-display text-2xl font-extrabold text-slate-900 sm:text-3xl">
          All Restaurants
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Browse kitchens and fresh dishes ready to order now.
        </p>
      </div>

      {/* Search & Cuisine Filters */}
      <div className="space-y-3">
        <Card padding="sm">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Search restaurants or dishes (e.g. Pizza, Biryani, Paneer)..."
              className="h-10 w-full rounded-xl border border-slate-200 pl-10 pr-3.5 text-sm outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
            />
          </div>
        </Card>

        <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
          {CUISINE_FILTERS.map((cat) => {
            const active = selectedCuisine === cat.query && !filterText;
            return (
              <button
                key={cat.label}
                type="button"
                onClick={() => {
                  setFilterText('');
                  setSelectedCuisine(cat.query);
                }}
                className={`shrink-0 rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-tomato-500 bg-tomato-500 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-tomato-200 hover:bg-tomato-50/50'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Results */}
      {loading ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-64 animate-pulse rounded-2xl bg-slate-200/70" />
          ))}
        </div>
      ) : filteredMenus.length === 0 ? (
        <EmptyState
          icon={<Store className="h-7 w-7" />}
          title="No matching restaurants found"
          description="Try clearing your search filter or register a new restaurant kitchen."
          action={
            filterText || selectedCuisine ? (
              <Button
                variant="outline"
                onClick={() => {
                  setFilterText('');
                  setSelectedCuisine('');
                }}
              >
                Show All Restaurants
              </Button>
            ) : (
              <a href="/auth/login?role=RESTAURANT" target="_blank" rel="noreferrer">
                <Button variant="primary">Restaurant Sign In</Button>
              </a>
            )
          }
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredMenus.map((entry) => {
            const minPrice = getMinPrice(entry);
            return (
              <Link
                key={entry.restaurant.id}
                to={`/restaurants/${entry.restaurant.id}`}
                className="group overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-soft transition-all hover:-translate-y-0.5 hover:shadow-card"
              >
                <div className="relative h-44 overflow-hidden bg-slate-100">
                  <img
                    src={getRestaurantBanner(entry.restaurant.id)}
                    alt={entry.restaurant.name}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div className="absolute right-3 top-3">
                    <Badge tone="fresh">
                      {entry.items.length} {entry.items.length === 1 ? 'Dish' : 'Dishes'}
                    </Badge>
                  </div>
                </div>
                <div className="p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg font-bold text-slate-900 group-hover:text-tomato-600">
                        {entry.restaurant.name}
                      </h2>
                      {minPrice !== null && (
                        <p className="mt-0.5 text-xs font-semibold text-slate-500">
                          Starting from {formatPrice(minPrice)}
                        </p>
                      )}
                    </div>
                    <ArrowRight className="h-5 w-5 text-slate-400 group-hover:text-tomato-500 shrink-0" />
                  </div>

                  {entry.items.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {entry.items.slice(0, 3).map((item) => (
                        <span
                          key={item.id}
                          className="rounded-lg bg-cream-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                        >
                          {item.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
