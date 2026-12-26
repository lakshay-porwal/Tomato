import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export interface SavedRestaurantRef {
  id: string;
  name: string;
  itemCount?: number;
}

export interface DeliveryCoordinates {
  lat: number;
  lng: number;
  label: string;
}

interface WorkspaceState {
  savedRestaurants: SavedRestaurantRef[];
  customerOrderIds: string[];
  activeRestaurantId: string | null;
  restaurantOrderIds: string[];
  activeRiderId: string | null;
  riderActiveOrderIds: string[];
  riderHistoryOrderIds: string[];
  adminOrderIds: string[];
  deliveryLocation: DeliveryCoordinates | null;

  saveRestaurant: (restaurant: SavedRestaurantRef) => void;
  removeSavedRestaurant: (restaurantId: string) => void;
  addCustomerOrderId: (orderId: string) => void;
  setActiveRestaurantId: (restaurantId: string | null) => void;
  addRestaurantOrderId: (orderId: string) => void;
  setActiveRiderId: (riderId: string | null) => void;
  addRiderActiveOrderId: (orderId: string) => void;
  moveRiderOrderToHistory: (orderId: string) => void;
  addAdminOrderId: (orderId: string) => void;
  setDeliveryLocation: (coords: DeliveryCoordinates | null) => void;
}

function prependUnique(list: string[], id: string, limit = 50): string[] {
  const trimmed = id.trim();
  if (!trimmed) return list;
  return [trimmed, ...list.filter((item) => item !== trimmed)].slice(0, limit);
}

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set) => ({
      savedRestaurants: [],
      customerOrderIds: [],
      activeRestaurantId: null,
      restaurantOrderIds: [],
      activeRiderId: null,
      riderActiveOrderIds: [],
      riderHistoryOrderIds: [],
      adminOrderIds: [],
      deliveryLocation: null,

      saveRestaurant: (restaurant) =>
        set((state) => ({
          savedRestaurants: [
            restaurant,
            ...state.savedRestaurants.filter((r) => r.id !== restaurant.id),
          ].slice(0, 30),
        })),

      removeSavedRestaurant: (restaurantId) =>
        set((state) => ({
          savedRestaurants: state.savedRestaurants.filter((r) => r.id !== restaurantId),
        })),

      addCustomerOrderId: (orderId) =>
        set((state) => ({
          customerOrderIds: prependUnique(state.customerOrderIds, orderId),
        })),

      setActiveRestaurantId: (restaurantId) =>
        set({ activeRestaurantId: restaurantId ? restaurantId.trim() : null }),

      addRestaurantOrderId: (orderId) =>
        set((state) => ({
          restaurantOrderIds: prependUnique(state.restaurantOrderIds, orderId),
        })),

      setActiveRiderId: (riderId) =>
        set({ activeRiderId: riderId ? riderId.trim() : null }),

      addRiderActiveOrderId: (orderId) =>
        set((state) => ({
          riderActiveOrderIds: prependUnique(state.riderActiveOrderIds, orderId),
        })),

      moveRiderOrderToHistory: (orderId) =>
        set((state) => ({
          riderActiveOrderIds: state.riderActiveOrderIds.filter((id) => id !== orderId),
          riderHistoryOrderIds: prependUnique(state.riderHistoryOrderIds, orderId),
        })),

      addAdminOrderId: (orderId) =>
        set((state) => ({
          adminOrderIds: prependUnique(state.adminOrderIds, orderId),
        })),

      setDeliveryLocation: (coords) => set({ deliveryLocation: coords }),
    }),
    {
      name: 'tomato-live-workspace',
      storage: createJSONStorage(() => sessionStorage),
    },
  ),
);
