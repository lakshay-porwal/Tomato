import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { useCartStore } from '../../store/cartStore';
import { formatPrice } from '../../utils/format';
import { getDishImage } from '../../utils/foodMedia';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';

export function CartPage() {
  const {
    restaurantId,
    restaurantName,
    items,
    updateQuantity,
    removeItem,
    clearCart,
    getSubtotal,
  } = useCartStore();

  const [confirmClear, setConfirmClear] = useState(false);

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <EmptyState
          icon={<ShoppingBag className="h-7 w-7" />}
          title="Your cart is empty"
          description="Explore a restaurant menu and add delicious dishes to start an order."
          action={
            <Link to="/restaurants">
              <Button variant="primary">Browse Restaurants</Button>
            </Link>
          }
        />
      </div>
    );
  }

  const subtotal = getSubtotal();

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-slate-900">Your Cart</h1>
          <p className="text-sm text-slate-600">
            Ordering from{' '}
            <Link
              to={`/restaurants/${restaurantId}`}
              className="font-semibold text-tomato-600 hover:underline"
            >
              {restaurantName || restaurantId}
            </Link>
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setConfirmClear(true)}
          leftIcon={<Trash2 className="h-4 w-4 text-tomato-600" />}
        >
          Clear Cart
        </Button>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-3 lg:col-span-2">
          {items.map((item) => (
            <Card key={item.menuItemId} padding="sm" className="flex items-center gap-4">
              <img
                src={getDishImage(item.name)}
                alt={item.name}
                className="h-20 w-20 shrink-0 rounded-xl object-cover bg-slate-100"
              />
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-base font-bold text-slate-900 truncate">
                  {item.name}
                </h2>
                <p className="text-sm font-medium text-slate-600">
                  {formatPrice(item.unitPrice)} each
                </p>

                <div className="mt-2.5 flex flex-wrap items-center gap-3">
                  <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5">
                    <button
                      type="button"
                      onClick={() => updateQuantity(item.menuItemId, item.quantity - 1)}
                      aria-label={`Decrease quantity for ${item.name}`}
                      className="flex h-7 w-8 items-center justify-center rounded-lg hover:bg-white"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="w-8 text-center text-sm font-bold">{item.quantity}</span>
                    <button
                      type="button"
                      onClick={() => updateQuantity(item.menuItemId, item.quantity + 1)}
                      aria-label={`Increase quantity for ${item.name}`}
                      className="flex h-7 w-8 items-center justify-center rounded-lg hover:bg-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => removeItem(item.menuItemId)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-tomato-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </button>
                </div>
              </div>
              <div className="text-right">
                <p className="font-display text-base font-extrabold text-slate-900">
                  {formatPrice(item.unitPrice * item.quantity)}
                </p>
              </div>
            </Card>
          ))}
        </div>

        <div>
          <Card className="sticky top-24 space-y-4">
            <h2 className="font-display text-lg font-bold text-slate-900">Order Summary</h2>
            <div className="space-y-2 border-b border-slate-100 pb-4 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>Item subtotal</span>
                <span>{formatPrice(subtotal)}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Estimated backend total</span>
                <span>{formatPrice(subtotal)}</span>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-display text-base font-bold text-slate-900">Total</span>
              <span className="font-display text-xl font-extrabold text-tomato-600">
                {formatPrice(subtotal)}
              </span>
            </div>
            <Link to="/checkout" className="block">
              <Button
                variant="primary"
                size="lg"
                className="w-full"
                rightIcon={<ArrowRight className="h-4 w-4" />}
              >
                Proceed to Checkout
              </Button>
            </Link>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        title="Clear shopping cart?"
        description="This will remove all items from your cart."
        confirmLabel="Clear Cart"
        onConfirm={() => {
          clearCart();
          setConfirmClear(false);
        }}
        onCancel={() => setConfirmClear(false)}
      />
    </div>
  );
}
