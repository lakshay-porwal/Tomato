import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Minus, Plus, Search, ShoppingBag, UtensilsCrossed } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getRestaurantMenu } from '../../api/restaurants.api';
import { useCartStore } from '../../store/cartStore';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { MenuItemDto, RestaurantMenuResponse } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { getDishImage, getRestaurantBanner } from '../../utils/foodMedia';
import { subscribeMenuUpdated } from '../../utils/tabSync';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { MenuCardSkeleton } from '../../components/ui/Skeleton';

export function RestaurantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const addToast = useToastStore((s) => s.addToast);
  const saveRestaurant = useWorkspaceStore((s) => s.saveRestaurant);
  const {
    restaurantId: cartRestaurantId,
    restaurantName: cartRestaurantName,
    items: cartItems,
    addItem,
    updateQuantity,
    getSubtotal,
    getTotalItems,
  } = useCartStore();

  const [data, setData] = useState<RestaurantMenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingSwitchItem, setPendingSwitchItem] = useState<MenuItemDto | null>(null);

  const loadMenu = useCallback(() => {
    if (!id) return;
    getRestaurantMenu(id)
      .then((res) => {
        setData(res);
        setError(null);
        saveRestaurant({
          id: res.restaurant.id,
          name: res.restaurant.name,
          itemCount: res.items.length,
        });
      })
      .catch((err) => {
        setError(normalizeApiError(err).message);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [id, saveRestaurant]);

  useEffect(() => {
    setLoading(true);
    loadMenu();
    return subscribeMenuUpdated((updatedId) => {
      if (!updatedId || updatedId === id) {
        loadMenu();
      }
    });
  }, [id, loadMenu]);

  const getCartQuantity = (menuItemId: string): number => {
    if (!data || cartRestaurantId !== data.restaurant.id) return 0;
    return cartItems.find((i) => i.menuItemId === menuItemId)?.quantity ?? 0;
  };

  const handleAddToCart = (item: MenuItemDto) => {
    if (!data) return;
    const result = addItem(data.restaurant.id, data.restaurant.name, item, false);
    if (result.requiresConfirmation) {
      setPendingSwitchItem(item);
      return;
    }
    addToast({ type: 'success', title: `Added ${item.name} to cart` });
  };

  const handleConfirmSwitchRestaurant = () => {
    if (!data || !pendingSwitchItem) return;
    addItem(data.restaurant.id, data.restaurant.name, pendingSwitchItem, true);
    addToast({
      type: 'info',
      title: `Switched cart to ${data.restaurant.name}`,
      description: `Added ${pendingSwitchItem.name}`,
    });
    setPendingSwitchItem(null);
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="h-52 animate-pulse rounded-2xl bg-slate-200/80" />
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <MenuCardSkeleton key={n} />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <EmptyState
          icon={<UtensilsCrossed className="h-7 w-7" />}
          title="Could not load restaurant menu"
          description={error || 'Restaurant not found.'}
          action={
            <Link to="/restaurants">
              <Button variant="primary">Back to Restaurants</Button>
            </Link>
          }
        />
      </div>
    );
  }

  const filteredItems = data.items.filter((item) =>
    item.name.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );
  const totalCartItems = getTotalItems();

  return (
    <div className="pb-24">
      {/* Banner */}
      <div className="relative h-56 sm:h-64 bg-slate-900">
        <img
          src={getRestaurantBanner(data.restaurant.id)}
          alt={data.restaurant.name}
          className="h-full w-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/40 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 text-white">
          <Link
            to="/restaurants"
            className="mb-3 inline-flex items-center gap-1.5 text-xs font-semibold text-white/85 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" /> All Restaurants
          </Link>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="font-display text-2xl font-extrabold sm:text-4xl">
                {data.restaurant.name}
              </h1>
              <p className="mt-1 text-xs text-slate-300">Freshly prepared to order</p>
            </div>
            <Badge tone="fresh">{data.items.length} Available Dishes</Badge>
          </div>
        </div>
      </div>

      {/* Menu Content */}
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="font-display text-xl font-bold text-slate-900">Menu</h2>
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search dishes..."
              className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
            />
          </div>
        </div>

        {filteredItems.length === 0 ? (
          <EmptyState
            icon={<UtensilsCrossed className="h-7 w-7" />}
            title="No dishes match your search"
            description="Try clearing the search query or check back later for menu updates."
          />
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => {
              const qty = getCartQuantity(item.id);
              return (
                <Card key={item.id} padding="none" className="overflow-hidden flex flex-col">
                  <div className="relative h-44 bg-slate-100">
                    <img
                      src={getDishImage(item.name)}
                      alt={item.name}
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute right-3 top-3">
                      <Badge tone={item.isAvailable ? 'fresh' : 'red'}>
                        {item.isAvailable ? 'Available' : 'Unavailable'}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex flex-1 flex-col justify-between p-4">
                    <div>
                      <h3 className="font-display text-lg font-bold text-slate-900">{item.name}</h3>
                      <p className="mt-1 font-display text-base font-extrabold text-tomato-600">
                        {formatPrice(item.price)}
                      </p>
                    </div>

                    <div className="mt-4">
                      {qty === 0 ? (
                        <Button
                          variant="primary"
                          className="w-full"
                          disabled={!item.isAvailable}
                          onClick={() => handleAddToCart(item)}
                        >
                          Add to Cart
                        </Button>
                      ) : (
                        <div className="flex items-center justify-between rounded-xl border border-tomato-200 bg-tomato-50 p-1">
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, qty - 1)}
                            aria-label={`Decrease ${item.name} quantity`}
                            className="flex h-8 w-10 items-center justify-center rounded-lg bg-white text-tomato-600 shadow-sm hover:bg-tomato-100"
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                          <span className="font-display text-sm font-bold text-tomato-700">
                            {qty} in cart
                          </span>
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, qty + 1)}
                            aria-label={`Increase ${item.name} quantity`}
                            className="flex h-8 w-10 items-center justify-center rounded-lg bg-tomato-500 text-white shadow-sm hover:bg-tomato-600"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Cart Bar */}
      {totalCartItems > 0 && (
        <div className="fixed inset-x-0 bottom-16 z-30 mx-auto max-w-2xl px-4 md:bottom-6">
          <Link
            to="/cart"
            className="flex items-center justify-between rounded-2xl bg-tomato-500 px-5 py-3.5 text-white shadow-card hover:bg-tomato-600 transition-colors"
          >
            <div className="flex items-center gap-3">
              <ShoppingBag className="h-5 w-5" />
              <div>
                <p className="text-sm font-bold">
                  {totalCartItems} item{totalCartItems > 1 ? 's' : ''} • {formatPrice(getSubtotal())}
                </p>
                <p className="text-xs text-tomato-100">
                  From {cartRestaurantName || 'Selected Restaurant'}
                </p>
              </div>
            </div>
            <span className="text-sm font-bold">View Cart →</span>
          </Link>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingSwitchItem)}
        title="Replace items in your cart?"
        description={`Your cart currently contains items from "${cartRestaurantName}". Orders can only be placed from one restaurant at a time. Replace your cart with ${pendingSwitchItem?.name}?`}
        confirmLabel="Replace Cart"
        variant="primary"
        onConfirm={handleConfirmSwitchRestaurant}
        onCancel={() => setPendingSwitchItem(null)}
      />
    </div>
  );
}
