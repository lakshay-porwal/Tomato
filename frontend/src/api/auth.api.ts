import type { AuthResponse, SafeUser } from '../types/api';
import { apiClient } from './client';

export type PublicRegisterRole = 'CUSTOMER' | 'RESTAURANT' | 'RIDER';

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  role?: PublicRegisterRole;
  restaurantName?: string;
  latitude?: number;
  longitude?: number;
  capacity?: number;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export async function registerCustomer(payload: RegisterPayload): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/api/auth/register', payload);
  return data;
}

export async function loginUser(payload: LoginPayload): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/api/auth/login', payload);
  return data;
}

export async function refreshAuthToken(refreshToken: string): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/api/auth/refresh', {
    refresh_token: refreshToken,
  });
  return data;
}

export async function fetchCurrentUser(): Promise<SafeUser> {
  const { data } = await apiClient.get<{ user: SafeUser }>('/api/auth/me');
  return data.user;
}

export async function logoutUser(
  refreshToken?: string | null,
  accessToken?: string | null,
): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>(
    '/api/auth/logout',
    refreshToken ? { refresh_token: refreshToken } : undefined,
    accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : undefined,
  );
  return data;
}
