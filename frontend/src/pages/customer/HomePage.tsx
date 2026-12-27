import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Bike,
  Clock,
  Compass,
  ExternalLink,
  Headphones,
  MapPin,
  Search,
  ShieldCheck,
  Store,
  User,
} from 'lucide-react';
import { getRestaurantMenu, listRestaurants } from '../../api/restaurants.api';
import { useAuthStore } from '../../store/authStore';
import { useCartStore } from '../../store/cartStore';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { MenuItemDto, RestaurantMenuResponse } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { getDishImage, getRestaurantBanner, HERO_FOOD_IMAGE } from '../../utils/foodMedia';
import { subscribeMenuUpdated } from '../../utils/tabSync';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

const CATEGORIES = [
  { label: 'All', query: '' },
  { label: 'Pizza', query: 'pizza' },
  { label: 'Burgers', query: 'burger' },
  { label: 'Biryani', query: 'biryani' },
  { label: 'Paneer & Curry', query: 'paneer' },
  { label: 'Bowls', query: 'bowl' },
  { label: 'Salads', query: 'salad' },
];

export function HomePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.addToast);
  const { deliveryLocation, setDeliveryLocation } = useWorkspaceStore();
  const addItem = useCartStore((s) => s.addItem);

  const [searchInput, setSearchInput] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [locating, setLocating] = useState(false);
  const [loadedMenus, setLoadedMenus] = useState<RestaurantMenuResponse[]>([]);
  const [loadingMenus, setLoadingMenus] = useState(true);

  const fetchStorefront = useCallback(async () => {
    try {
      const restaurants = await listRestaurants();
      const targetIds = restaurants.map((r) => r.id).slice(0, 12);
      if (targetIds.length === 0) {
        setLoadedMenus([]);
        return;
      }
      const results = await Promise.allSettled(targetIds.map((rid) => getRestaurantMenu(rid)));
      const ok: RestaurantMenuResponse[] = [];
      for (const res of results) {
        if (res.status === 'fulfilled') ok.push(res.value);
      }
      setLoadedMenus(ok);
    } catch {
      setLoadedMenus([]);
    } finally {
      setLoadingMenus(false);
    }
  }, []);

  useEffect(() => {
    void fetchStorefront();
    return subscribeMenuUpdated(() => {
      void fetchStorefront();
    });
  }, [fetchStorefront]);

  const handleUseBrowserLocation = () => {
    if (!('geolocation' in navigator)) {
      addToast({
        type: 'warning',
        title: 'Location unavailable',
        description: 'Your browser does not support location access.',
      });
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          label: 'Current Location',
        };
        setDeliveryLocation(coords);
        addToast({
          type: 'success',
          title: 'Delivery location updated',
          description: `${coords.lat}, ${coords.lng}`,
        });
      },
      (err) => {
        setLocating(false);
        addToast({
          type: 'error',
          title: 'Location permission denied',
          description: err.message,
        });
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handleHeroSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (!trimmed) {
      navigate('/restaurants');
      return;
    }
    navigate(`/restaurants?q=${encodeURIComponent(trimmed)}`);
  };

  const featuredDishes: Array<{
    restaurantId: string;
    restaurantName: string;
    item: MenuItemDto;
  }> = [];
  for (const menu of loadedMenus) {
    for (const item of menu.items) {
      const q = (selectedCategory || searchInput).trim().toLowerCase();
      if (!q || item.name.toLowerCase().includes(q) || menu.restaurant.name.toLowerCase().includes(q)) {
        featuredDishes.push({
          restaurantId: menu.restaurant.id,
          restaurantName: menu.restaurant.name,
          item,
        });
      }
    }
  }

  const handleQuickAdd = (
    restaurantId: string,
    restaurantName: string,
    item: MenuItemDto,
  ) => {
    const result = addItem(restaurantId, restaurantName, item, false);
    if (result.requiresConfirmation) {
      addToast({
        type: 'warning',
        title: 'Cart has items from another restaurant',
        description: 'Open the restaurant menu to switch your cart.',
      });
      navigate(`/restaurants/${restaurantId}`);
      return;
    }
    addToast({
      type: 'success',
      title: `Added ${item.name}`,
      description: `From ${restaurantName}`,
    });
  };

  return (
    <div className="space-y-10 pb-16">
      {/* Hero */}
      <section className="relative overflow-hidden bg-slate-950 text-white">
        <img
          src={HERO_FOOD_IMAGE}
          alt="Freshly plated dishes"
          className="absolute inset-0 h-full w-full object-cover opacity-35"
        />
        <div className="relative mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
          <div className="max-w-2xl space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-cream-100 backdrop-blur-sm border border-white/15">
              <Clock className="h-3.5 w-3.5 text-fresh-500" />
              Fresh Kitchens • Fast Local Delivery
            </div>

            <h1 className="font-display text-3xl font-extrabold tracking-tight sm:text-5xl">
              Craving something great? <span className="text-tomato-400">Delivered fresh</span> to
              your door.
            </h1>

            <p className="text-sm text-slate-200 sm:text-base">
              Discover neighborhood restaurants, pay seamlessly with UPI or Cash on Delivery, and
              follow your rider every step of the way.
            </p>

            {/* Search + Location bar */}
            <form
              onSubmit={handleHeroSearch}
              className="flex flex-col gap-2.5 rounded-2xl bg-white p-2 shadow-card sm:flex-row sm:items-center"
            >
              <button
                type="button"
                onClick={handleUseBrowserLocation}
                disabled={locating}
                className="flex items-center gap-2 rounded-xl bg-cream-100 px-3 py-2.5 text-left text-xs font-semibold text-slate-800 hover:bg-cream-200 transition-colors shrink-0"
              >
                <MapPin className="h-4 w-4 text-tomato-500 shrink-0" />
                <span className="max-w-[160px] truncate">
                  {locating
                    ? 'Locating...'
                    : deliveryLocation
                      ? `${deliveryLocation.lat}, ${deliveryLocation.lng}`
                      : 'Detect Location'}
                </span>
              </button>

              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search restaurants or dishes..."
                  className="h-11 w-full rounded-xl bg-transparent pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 outline-none"
                />
              </div>

              <Button type="submit" variant="primary" size="md" className="shrink-0">
                Search
              </Button>
            </form>
          </div>
        </div>
      </section>

      {/* Role Portal Switcher */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-soft">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                {user ? `Signed in as ${user.name}` : 'Get Started on Tomato'}
              </h2>
              <p className="text-xs text-slate-500">
                Switch or open Customer, Restaurant, and Rider portals in separate tabs anytime.
              </p>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/70 bg-cream-50/70 p-3.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-tomato-100 text-tomato-600">
                  <User className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-slate-900">Customer</p>
                  <p className="truncate text-[11px] text-slate-500">Order food & track delivery</p>
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <Link to="/auth/login?role=CUSTOMER">
                  <Button variant="outline" size="sm">Sign In</Button>
                </Link>
                <Link to="/auth/register?role=CUSTOMER">
                  <Button variant="primary" size="sm">Register</Button>
                </Link>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/70 bg-cream-50/70 p-3.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                  <Store className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-slate-900">Restaurant</p>
                  <p className="truncate text-[11px] text-slate-500">Manage menu & orders</p>
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <a href="/auth/login?role=RESTAURANT" target="_blank" rel="noreferrer">
                  <Button variant="outline" size="sm" rightIcon={<ExternalLink className="h-3 w-3" />}>
                    Sign In
                  </Button>
                </a>
                <a href="/auth/register?role=RESTAURANT" target="_blank" rel="noreferrer">
                  <Button variant="primary" size="sm">
                    Register
                  </Button>
                </a>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/70 bg-cream-50/70 p-3.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-skyinfo-100 text-skyinfo-700">
                  <Bike className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-slate-900">Rider</p>
                  <p className="truncate text-[11px] text-slate-500">Accept & deliver orders</p>
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <a href="/auth/login?role=RIDER" target="_blank" rel="noreferrer">
                  <Button variant="outline" size="sm" rightIcon={<ExternalLink className="h-3 w-3" />}>
                    Sign In
                  </Button>
                </a>
                <a href="/auth/register?role=RIDER" target="_blank" rel="noreferrer">
                  <Button variant="primary" size="sm">
                    Register
                  </Button>
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Categories */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-xl font-bold text-slate-900">Browse by Category</h2>
          <Link
            to="/restaurants"
            className="inline-flex items-center gap-1 text-sm font-semibold text-tomato-600 hover:underline"
          >
            All Restaurants <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
        <div className="mt-4 flex gap-2.5 overflow-x-auto pb-2 no-scrollbar">
          {CATEGORIES.map((cat) => {
            const active = selectedCategory === cat.query;
            return (
              <button
                key={cat.label}
                type="button"
                onClick={() => setSelectedCategory(cat.query)}
                className={`shrink-0 rounded-full border px-4 py-2 text-sm font-semibold transition-all ${
                  active
                    ? 'border-tomato-500 bg-tomato-500 text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-tomato-200 hover:bg-tomato-50/50'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Restaurants */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">Popular Restaurants</h2>
            <p className="text-sm text-slate-600">
              Explore menus from active kitchens ready to cook your meal.
            </p>
          </div>
          <Link to="/restaurants">
            <Button variant="outline" size="sm" leftIcon={<Compass className="h-4 w-4" />}>
              View All
            </Button>
          </Link>
        </div>

        {!loadingMenus && loadedMenus.length === 0 && (
          <EmptyState
            icon={<Store className="h-7 w-7" />}
            title="No restaurants listed yet"
            description="Sign in with a Restaurant partner account to add dishes and accept orders."
            action={
              <a href="/auth/login?role=RESTAURANT" target="_blank" rel="noreferrer">
                <Button variant="primary">Partner Sign In</Button>
              </a>
            }
          />
        )}

        {loadingMenus ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-64 animate-pulse rounded-2xl bg-slate-200/70" />
            ))}
          </div>
        ) : loadedMenus.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {loadedMenus.map((entry) => (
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
                <div className="p-4 space-y-2">
                  <h3 className="font-display text-lg font-bold text-slate-900 group-hover:text-tomato-600">
                    {entry.restaurant.name}
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {entry.items.slice(0, 3).map((item) => (
                      <span
                        key={item.id}
                        className="rounded-lg bg-cream-100 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                      >
                        {item.name}
                      </span>
                    ))}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        ) : null}
      </section>

      {/* Popular Dishes */}
      {featuredDishes.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold text-slate-900">Popular Dishes</h2>
            <span className="text-xs font-semibold text-slate-500">
              {featuredDishes.length} available
            </span>
          </div>

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {featuredDishes.slice(0, 8).map(({ restaurantId, restaurantName, item }) => (
              <Card key={item.id} padding="none" className="overflow-hidden flex flex-col">
                <div className="h-40 overflow-hidden bg-slate-100">
                  <img
                    src={getDishImage(item.name)}
                    alt={item.name}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="flex flex-1 flex-col justify-between p-4">
                  <div>
                    <p className="text-xs font-semibold text-tomato-600 truncate">
                      {restaurantName}
                    </p>
                    <h3 className="mt-0.5 font-display text-base font-bold text-slate-900">
                      {item.name}
                    </h3>
                  </div>
                  <div className="mt-4 flex items-center justify-between gap-2">
                    <span className="font-display text-base font-extrabold text-slate-900">
                      {formatPrice(item.price)}
                    </span>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => handleQuickAdd(restaurantId, restaurantName, item)}
                    >
                      Add
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}

      {/* Highlights */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-5 md:grid-cols-3">
          <Card className="bg-cream-100/80 border-cream-200">
            <ShieldCheck className="h-7 w-7 text-tomato-500" />
            <h3 className="mt-3 font-display text-base font-bold text-slate-900">
              Flexible Payments
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              Pay instantly via UPI or choose Cash on Delivery when your food arrives at your door.
            </p>
          </Card>
          <Card className="bg-skyinfo-50/70 border-skyinfo-100">
            <MapPin className="h-7 w-7 text-skyinfo-600" />
            <h3 className="mt-3 font-display text-base font-bold text-slate-900">
              Live Order Tracking
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              Follow every stage from kitchen acceptance to rider pickup and doorstep arrival.
            </p>
          </Card>
          <Card className="bg-assistant-50/80 border-assistant-100">
            <Headphones className="h-7 w-7 text-assistant-600" />
            <h3 className="mt-3 font-display text-base font-bold text-slate-900">
              Instant Order Help
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              Need an ETA check or status update? Chat with Tomato Help anytime from the bottom
              corner.
            </p>
          </Card>
        </div>
      </section>
    </div>
  );
}
