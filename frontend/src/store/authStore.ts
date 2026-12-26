import { create } from 'zustand';
import {
  fetchCurrentUser,
  loginUser,
  logoutUser,
  registerCustomer,
  type LoginPayload,
  type RegisterPayload,
} from '../api/auth.api';
import {
  getStoredToken,
  normalizeApiError,
  registerUnauthorizedHandler,
  setStoredToken,
} from '../api/client';
import { getMyRestaurant } from '../api/restaurants.api';
import { getMyRider } from '../api/riders.api';
import type { Role, SafeUser } from '../types/api';
import { useWorkspaceStore } from './workspaceStore';

async function syncRoleProfile(user: SafeUser): Promise<void> {
  const workspace = useWorkspaceStore.getState();
  if (user.role === 'RESTAURANT') {
    const rest = await getMyRestaurant().catch(() => null);
    if (rest) {
      workspace.setActiveRestaurantId(rest.id);
      workspace.saveRestaurant({ id: rest.id, name: rest.name, itemCount: rest.menuItemCount });
    }
  } else if (user.role === 'RIDER') {
    const rider = await getMyRider().catch(() => null);
    if (rider) {
      workspace.setActiveRiderId(rider.id);
    }
  }
}

interface AuthState {
  user: SafeUser | null;
  token: string | null;
  isInitialized: boolean;
  isLoading: boolean;
  error: string | null;
  initAuth: () => Promise<void>;
  login: (payload: LoginPayload) => Promise<SafeUser>;
  register: (payload: RegisterPayload) => Promise<SafeUser>;
  logout: () => Promise<void>;
  clearError: () => void;
  setTokenSession: (token: string) => Promise<SafeUser>;
}

export function getDefaultHomeForRole(role?: Role | null): string {
  switch (role) {
    case 'RESTAURANT':
      return '/restaurant/dashboard';
    case 'RIDER':
      return '/rider/dashboard';
    case 'ADMIN':
      return '/admin/dashboard';
    case 'CUSTOMER':
    default:
      return '/';
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: getStoredToken(),
  isInitialized: false,
  isLoading: false,
  error: null,

  initAuth: async () => {
    registerUnauthorizedHandler(() => {
      setStoredToken(null);
      set({ user: null, token: null, isInitialized: true });
    });

    const existingToken = getStoredToken();
    if (!existingToken) {
      set({ user: null, token: null, isInitialized: true });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      const user = await fetchCurrentUser();
      await syncRoleProfile(user);
      set({ user, token: existingToken, isInitialized: true, isLoading: false });
    } catch (err) {
      const apiErr = normalizeApiError(err);
      setStoredToken(null);
      set({
        user: null,
        token: null,
        isInitialized: true,
        isLoading: false,
        error: apiErr.statusCode === 401 ? null : apiErr.message,
      });
    }
  },

  login: async (payload) => {
    set({ isLoading: true, error: null });
    try {
      const res = await loginUser(payload);
      setStoredToken(res.token);
      await syncRoleProfile(res.user);
      set({ user: res.user, token: res.token, isLoading: false, isInitialized: true });
      return res.user;
    } catch (err) {
      const apiErr = normalizeApiError(err);
      set({ isLoading: false, error: apiErr.message });
      throw apiErr;
    }
  },

  register: async (payload) => {
    set({ isLoading: true, error: null });
    try {
      const res = await registerCustomer(payload);
      setStoredToken(res.token);
      await syncRoleProfile(res.user);
      set({ user: res.user, token: res.token, isLoading: false, isInitialized: true });
      return res.user;
    } catch (err) {
      const apiErr = normalizeApiError(err);
      set({ isLoading: false, error: apiErr.message });
      throw apiErr;
    }
  },

  logout: async () => {
    const hadToken = Boolean(get().token);
    setStoredToken(null);
    set({ user: null, token: null, error: null });
    if (hadToken) {
      await logoutUser().catch(() => undefined);
    }
  },

  setTokenSession: async (token: string) => {
    setStoredToken(token);
    set({ token, isLoading: true, error: null });
    try {
      const user = await fetchCurrentUser();
      await syncRoleProfile(user);
      set({ user, token, isLoading: false, isInitialized: true });
      return user;
    } catch (err) {
      const apiErr = normalizeApiError(err);
      setStoredToken(null);
      set({ user: null, token: null, isLoading: false, error: apiErr.message });
      throw apiErr;
    }
  },

  clearError: () => set({ error: null }),
}));
