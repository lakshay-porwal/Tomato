import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { MenuItemDto } from '../types/api';

export interface CartItem {
  menuItemId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

interface CartState {
  restaurantId: string | null;
  restaurantName: string | null;
  items: CartItem[];
  addItem: (
    restaurantId: string,
    restaurantName: string,
    item: MenuItemDto,
    replaceIfDifferentRestaurant?: boolean,
  ) => { added: boolean; requiresConfirmation: boolean };
  updateQuantity: (menuItemId: string, quantity: number) => void;
  removeItem: (menuItemId: string) => void;
  clearCart: () => void;
  getSubtotal: () => number;
  getTotalItems: () => number;
}

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      restaurantId: null,
      restaurantName: null,
      items: [],

      addItem: (restaurantId, restaurantName, item, replaceIfDifferentRestaurant = false) => {
        const state = get();
        if (
          state.restaurantId &&
          state.restaurantId !== restaurantId &&
          state.items.length > 0 &&
          !replaceIfDifferentRestaurant
        ) {
          return { added: false, requiresConfirmation: true };
        }

        const baseItems =
          state.restaurantId && state.restaurantId !== restaurantId ? [] : state.items;
        const unitPrice = Number(item.price);
        const existing = baseItems.find((i) => i.menuItemId === item.id);

        const nextItems = existing
          ? baseItems.map((i) =>
              i.menuItemId === item.id
                ? { ...i, quantity: Math.min(50, i.quantity + 1), unitPrice }
                : i,
            )
          : [
              ...baseItems,
              {
                menuItemId: item.id,
                name: item.name,
                unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
                quantity: 1,
              },
            ];

        set({
          restaurantId,
          restaurantName,
          items: nextItems,
        });
        return { added: true, requiresConfirmation: false };
      },

      updateQuantity: (menuItemId, quantity) => {
        if (quantity <= 0) {
          get().removeItem(menuItemId);
          return;
        }
        const clamped = Math.min(50, Math.max(1, Math.floor(quantity)));
        set((state) => ({
          items: state.items.map((item) =>
            item.menuItemId === menuItemId ? { ...item, quantity: clamped } : item,
          ),
        }));
      },

      removeItem: (menuItemId) => {
        set((state) => {
          const nextItems = state.items.filter((i) => i.menuItemId !== menuItemId);
          return {
            items: nextItems,
            restaurantId: nextItems.length === 0 ? null : state.restaurantId,
            restaurantName: nextItems.length === 0 ? null : state.restaurantName,
          };
        });
      },

      clearCart: () => set({ restaurantId: null, restaurantName: null, items: [] }),

      getSubtotal: () =>
        get().items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),

      getTotalItems: () => get().items.reduce((sum, item) => sum + item.quantity, 0),
    }),
    {
      name: 'tomato-live-cart',
    },
  ),
);
