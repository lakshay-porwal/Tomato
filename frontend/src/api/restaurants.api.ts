import type {
  MenuItemDto,
  RestaurantEarningsDto,
  RestaurantListItem,
  RestaurantMenuResponse,
} from '../types/api';
import { apiClient } from './client';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

/**
 * Returns configured fallback restaurant UUIDs from `VITE_FEATURED_RESTAURANT_IDS` if any.
 */
export function getFeaturedRestaurantIds(): string[] {
  const raw = import.meta.env.VITE_FEATURED_RESTAURANT_IDS;
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => isValidUuid(id));
}

/** Fetch all real restaurants directly from PostgreSQL (`GET /api/restaurants`). */
export async function listRestaurants(): Promise<RestaurantListItem[]> {
  const { data } = await apiClient.get<{ restaurants: RestaurantListItem[] }>('/api/restaurants');
  return data.restaurants;
}

/** Fetch the authenticated restaurant owner's restaurant profile (`GET /api/restaurants/me`). */
export async function getMyRestaurant(): Promise<RestaurantListItem> {
  const { data } = await apiClient.get<{ restaurant: RestaurantListItem }>('/api/restaurants/me');
  return data.restaurant;
}

/** Fetch revenue and settlement summary for the authenticated restaurant owner. */
export async function getMyRestaurantEarnings(): Promise<RestaurantEarningsDto> {
  const { data } = await apiClient.get<{ earnings: RestaurantEarningsDto }>(
    '/api/restaurants/me/earnings',
  );
  return data.earnings;
}

/** Fetch all menu items (available and unavailable) for the authenticated restaurant owner. */
export async function getMyRestaurantMenu(): Promise<RestaurantMenuResponse> {
  const { data } = await apiClient.get<RestaurantMenuResponse>('/api/restaurants/me/menu');
  return data;
}

/** Add a new dish to the authenticated restaurant's menu (`POST /api/restaurants/me/menu`). */
export async function createMyMenuItem(payload: {
  name: string;
  price: number;
  isAvailable?: boolean;
}): Promise<MenuItemDto> {
  const { data } = await apiClient.post<{ item: MenuItemDto }>('/api/restaurants/me/menu', payload);
  return data.item;
}

/** Update a dish in the authenticated restaurant's menu (`PATCH /api/restaurants/me/menu/:itemId`). */
export async function updateMyMenuItem(
  itemId: string,
  payload: { name?: string; price?: number; isAvailable?: boolean },
): Promise<MenuItemDto> {
  const { data } = await apiClient.patch<{ item: MenuItemDto }>(
    `/api/restaurants/me/menu/${itemId}`,
    payload,
  );
  return data.item;
}

/** Delete a dish from the authenticated restaurant's menu (`DELETE /api/restaurants/me/menu/:itemId`). */
export async function deleteMyMenuItem(itemId: string): Promise<void> {
  await apiClient.delete(`/api/restaurants/me/menu/${itemId}`);
}

/** Fetch available menu items for a restaurant from `GET /api/restaurants/:id/menu`. */
export async function getRestaurantMenu(restaurantId: string): Promise<RestaurantMenuResponse> {
  const trimmed = restaurantId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Restaurant ID must be a valid UUID.');
  }
  const { data } = await apiClient.get<RestaurantMenuResponse>(`/api/restaurants/${trimmed}/menu`);
  return data;
}
