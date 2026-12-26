import type { AuthResponse, SafeUser } from '../types/api';
import { apiClient } from './client';

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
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

export async function fetchCurrentUser(): Promise<SafeUser> {
  const { data } = await apiClient.get<{ user: SafeUser }>('/api/auth/me');
  return data.user;
}

export async function logoutUser(): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>('/api/auth/logout');
  return data;
}
