import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Trash2, UtensilsCrossed } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import {
  createMyMenuItem,
  deleteMyMenuItem,
  getMyRestaurantMenu,
  updateMyMenuItem,
} from '../../api/restaurants.api';
import { useToastStore } from '../../store/toastStore';
import type { RestaurantMenuResponse } from '../../types/api';
import { formatPrice } from '../../utils/format';
import { getDishImage } from '../../utils/foodMedia';
import { broadcastMenuUpdated } from '../../utils/tabSync';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { RESTAURANT_NAV_ITEMS } from '../../components/layout/portalNav';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';

export function RestaurantMenuPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [menu, setMenu] = useState<RestaurantMenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [dishName, setDishName] = useState('');
  const [dishPrice, setDishPrice] = useState('');
  const [adding, setAdding] = useState(false);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const fetchMenu = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMyRestaurantMenu();
      setMenu(res);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not load menu',
        description: normalizeApiError(err).message,
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void fetchMenu();
  }, [fetchMenu]);

  const handleAddDish = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = dishName.trim();
    const price = Number(dishPrice);
    if (trimmed.length < 2) {
      addToast({ type: 'error', title: 'Dish name must be at least 2 characters' });
      return;
    }
    if (!Number.isFinite(price) || price <= 0) {
      addToast({ type: 'error', title: 'Enter a valid positive price' });
      return;
    }

    setAdding(true);
    try {
      const item = await createMyMenuItem({ name: trimmed, price, isAvailable: true });
      setMenu((prev) => (prev ? { ...prev, items: [...prev.items, item] } : prev));
      broadcastMenuUpdated(menu?.restaurant.id);
      setDishName('');
      setDishPrice('');
      addToast({ type: 'success', title: `Added ${item.name}` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to add dish',
        description: normalizeApiError(err).message,
      });
    } finally {
      setAdding(false);
    }
  };

  const handleToggleAvailability = async (itemId: string, current: boolean) => {
    setMutatingId(itemId);
    try {
      const updated = await updateMyMenuItem(itemId, { isAvailable: !current });
      setMenu((prev) =>
        prev
          ? { ...prev, items: prev.items.map((i) => (i.id === itemId ? updated : i)) }
          : prev,
      );
      broadcastMenuUpdated(menu?.restaurant.id);
      addToast({
        type: 'info',
        title: `${updated.name} marked ${updated.isAvailable ? 'Available' : 'Unavailable'}`,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Update failed',
        description: normalizeApiError(err).message,
      });
    } finally {
      setMutatingId(null);
    }
  };

  const handleDelete = async (itemId: string, name: string) => {
    setMutatingId(itemId);
    try {
      await deleteMyMenuItem(itemId);
      setMenu((prev) =>
        prev ? { ...prev, items: prev.items.filter((i) => i.id !== itemId) } : prev,
      );
      broadcastMenuUpdated(menu?.restaurant.id);
      addToast({ type: 'info', title: `Deleted ${name}` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not delete dish',
        description: normalizeApiError(err).message,
      });
    } finally {
      setMutatingId(null);
    }
  };

  return (
    <DashboardLayout
      title="Restaurant Portal"
      subtitle={menu ? menu.restaurant.name : 'Live Menu Management'}
      navItems={RESTAURANT_NAV_ITEMS}
    >
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-extrabold text-slate-900">Your Menu</h1>
        <Button
          variant="outline"
          size="sm"
          isLoading={loading}
          onClick={() => void fetchMenu()}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          Refresh
        </Button>
      </div>

      {/* Add Dish Form */}
      <Card>
        <h2 className="font-display text-base font-bold text-slate-900">Add a New Dish</h2>
        <form onSubmit={handleAddDish} className="mt-3 grid gap-3 sm:grid-cols-4">
          <input
            type="text"
            value={dishName}
            onChange={(e) => setDishName(e.target.value)}
            placeholder="Dish name (e.g. Butter Paneer Bowl)"
            required
            className="h-10 sm:col-span-2 rounded-xl border border-slate-200 px-3.5 text-sm outline-none focus:border-tomato-500"
          />
          <input
            type="number"
            step="0.01"
            min="1"
            value={dishPrice}
            onChange={(e) => setDishPrice(e.target.value)}
            placeholder="Price (₹)"
            required
            className="h-10 rounded-xl border border-slate-200 px-3.5 text-sm outline-none focus:border-tomato-500"
          />
          <Button
            type="submit"
            variant="primary"
            isLoading={adding}
            leftIcon={<Plus className="h-4 w-4" />}
          >
            Add Dish
          </Button>
        </form>
      </Card>

      {!menu && !loading ? (
        <EmptyState
          icon={<UtensilsCrossed className="h-7 w-7" />}
          title="No restaurant menu found"
          description="Could not load menu items for this restaurant account."
        />
      ) : menu && menu.items.length === 0 ? (
        <EmptyState
          icon={<UtensilsCrossed className="h-7 w-7" />}
          title="Your menu is empty"
          description="Add your first dish above so customers can start ordering from your kitchen."
        />
      ) : menu ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {menu.items.map((item) => (
            <Card key={item.id} padding="none" className="overflow-hidden flex flex-col">
              <img
                src={getDishImage(item.name)}
                alt={item.name}
                className="h-36 w-full object-cover bg-slate-100"
              />
              <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="font-display text-base font-bold text-slate-900">{item.name}</h2>
                    <Badge tone={item.isAvailable ? 'fresh' : 'red'}>
                      {item.isAvailable ? 'Available' : 'Unavailable'}
                    </Badge>
                  </div>
                  <p className="mt-1 font-display text-lg font-extrabold text-tomato-600">
                    {formatPrice(item.price)}
                  </p>
                </div>

                <div className="flex gap-2 border-t border-slate-100 pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    isLoading={mutatingId === item.id}
                    onClick={() => void handleToggleAvailability(item.id, item.isAvailable)}
                  >
                    {item.isAvailable ? 'Mark Sold Out' : 'Mark Available'}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    isLoading={mutatingId === item.id}
                    onClick={() => void handleDelete(item.id, item.name)}
                    aria-label={`Delete ${item.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      ) : null}
    </DashboardLayout>
  );
}
