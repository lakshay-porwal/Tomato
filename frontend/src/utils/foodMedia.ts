import { hashString } from './format';

const FOOD_PHOTOS = {
  pizza: 'https://images.unsplash.com/photo-1513104890138-7c749659a591?auto=format&fit=crop&w=800&q=80',
  flatbread: 'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?auto=format&fit=crop&w=800&q=80',
  burger: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=800&q=80',
  fries: 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?auto=format&fit=crop&w=800&q=80',
  wings: 'https://images.unsplash.com/photo-1527477396000-e27163b481c2?auto=format&fit=crop&w=800&q=80',
  biryani: 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?auto=format&fit=crop&w=800&q=80',
  curry: 'https://images.unsplash.com/photo-1585937421612-70a008356fbe?auto=format&fit=crop&w=800&q=80',
  tandoori: 'https://images.unsplash.com/photo-1599487488170-d11ec9c172f0?auto=format&fit=crop&w=800&q=80',
  salad: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=800&q=80',
  ramen: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=800&q=80',
  sushi: 'https://images.unsplash.com/photo-1579871494447-9811cf80d66c?auto=format&fit=crop&w=800&q=80',
  bowl: 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=800&q=80',
  toast: 'https://images.unsplash.com/photo-1525351484163-7529414344d8?auto=format&fit=crop&w=800&q=80',
  dessert: 'https://images.unsplash.com/photo-1551024601-bec78aea704b?auto=format&fit=crop&w=800&q=80',
  drink: 'https://images.unsplash.com/photo-1572490122747-3968b75cc699?auto=format&fit=crop&w=800&q=80',
  coffee: 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=800&q=80',
};

const FALLBACK_LIST = Object.values(FOOD_PHOTOS);

const RESTAURANT_BANNERS = [
  'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1552566626-52f8b828add9?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=1200&q=80',
];

export const HERO_FOOD_IMAGE =
  'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1400&q=80';

export function getDishImage(nameOrId: string): string {
  const lower = nameOrId.toLowerCase();
  if (lower.includes('flatbread') || lower.includes('knots')) return FOOD_PHOTOS.flatbread;
  if (lower.includes('pizza')) return FOOD_PHOTOS.pizza;
  if (lower.includes('burger')) return FOOD_PHOTOS.burger;
  if (lower.includes('fries')) return FOOD_PHOTOS.fries;
  if (lower.includes('wing')) return FOOD_PHOTOS.wings;
  if (lower.includes('biryani')) return FOOD_PHOTOS.biryani;
  if (lower.includes('ramen') || lower.includes('gyoza')) return FOOD_PHOTOS.ramen;
  if (lower.includes('sushi')) return FOOD_PHOTOS.sushi;
  if (lower.includes('salad') || lower.includes('falafel')) return FOOD_PHOTOS.salad;
  if (lower.includes('toast')) return FOOD_PHOTOS.toast;
  if (lower.includes('tiramisu') || lower.includes('tukda') || lower.includes('parfait')) {
    return FOOD_PHOTOS.dessert;
  }
  if (lower.includes('shake') || lower.includes('lassi')) return FOOD_PHOTOS.drink;
  if (lower.includes('matcha') || lower.includes('brew') || lower.includes('coffee')) {
    return FOOD_PHOTOS.coffee;
  }
  if (lower.includes('tandoori') || lower.includes('kebab') || lower.includes('roll')) {
    return FOOD_PHOTOS.tandoori;
  }
  if (
    lower.includes('paneer') ||
    lower.includes('butter chicken') ||
    lower.includes('dal') ||
    lower.includes('thali') ||
    lower.includes('salan')
  ) {
    return FOOD_PHOTOS.curry;
  }
  if (lower.includes('bowl')) return FOOD_PHOTOS.bowl;
  return FALLBACK_LIST[hashString(nameOrId) % FALLBACK_LIST.length];
}

export function getRestaurantBanner(nameOrId: string): string {
  return RESTAURANT_BANNERS[hashString(nameOrId) % RESTAURANT_BANNERS.length];
}
