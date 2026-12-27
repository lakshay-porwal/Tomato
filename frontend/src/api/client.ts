import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import type { ApiErrorEnvelope, AuthResponse } from '../types/api';

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') || 'http://localhost:4000';

export const AUTH_TOKEN_STORAGE_KEY = 'tomato_auth_token';
export const AUTH_REFRESH_TOKEN_STORAGE_KEY = 'tomato_refresh_token';

export class ApiClientError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function readTokenWithFallback(key: string): string | null {
  try {
    const sessionVal = sessionStorage.getItem(key);
    if (sessionVal) {
      return sessionVal;
    }
    const localVal = localStorage.getItem(key);
    if (localVal) {
      sessionStorage.setItem(key, localVal);
      return localVal;
    }
    return null;
  } catch {
    return null;
  }
}

export function getStoredToken(): string | null {
  return readTokenWithFallback(AUTH_TOKEN_STORAGE_KEY);
}

export function getStoredRefreshToken(): string | null {
  return readTokenWithFallback(AUTH_REFRESH_TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      const currentSession = sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      if (!currentSession || localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) === currentSession) {
        localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function setStoredRefreshToken(refreshToken: string | null): void {
  try {
    if (refreshToken) {
      sessionStorage.setItem(AUTH_REFRESH_TOKEN_STORAGE_KEY, refreshToken);
      localStorage.setItem(AUTH_REFRESH_TOKEN_STORAGE_KEY, refreshToken);
    } else {
      const currentSession = sessionStorage.getItem(AUTH_REFRESH_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(AUTH_REFRESH_TOKEN_STORAGE_KEY);
      if (
        !currentSession ||
        localStorage.getItem(AUTH_REFRESH_TOKEN_STORAGE_KEY) === currentSession
      ) {
        localStorage.removeItem(AUTH_REFRESH_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function setStoredAuthTokens(token: string | null, refreshToken: string | null): void {
  setStoredToken(token);
  setStoredRefreshToken(refreshToken);
}

export function normalizeApiError(error: unknown): ApiClientError {
  if (error instanceof ApiClientError) {
    return error;
  }

  if (axios.isAxiosError(error)) {
    const axiosErr = error as AxiosError<ApiErrorEnvelope>;
    const status = axiosErr.response?.status ?? 0;
    const envelope = axiosErr.response?.data;

    if (envelope?.error?.code && envelope?.error?.message) {
      return new ApiClientError(status, envelope.error.code, envelope.error.message);
    }

    if (!axiosErr.response) {
      return new ApiClientError(
        0,
        'NETWORK_ERROR',
        `Unable to reach Tomato backend at ${API_BASE_URL}. Please ensure the API server is running.`,
      );
    }

    return new ApiClientError(
      status,
      'HTTP_ERROR',
      axiosErr.message || `Request failed with status ${status}`,
    );
  }

  if (error instanceof Error) {
    return new ApiClientError(0, 'UNKNOWN_ERROR', error.message);
  }

  return new ApiClientError(0, 'UNKNOWN_ERROR', 'An unexpected error occurred');
}

type UnauthorizedHandler = () => void;
type TokenRefreshedHandler = (newToken: string) => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;
let tokenRefreshedHandler: TokenRefreshedHandler | null = null;

export function registerUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function registerTokenRefreshedHandler(handler: TokenRefreshedHandler | null): void {
  tokenRefreshedHandler = handler;
}

let activeRefreshPromise: Promise<string | null> | null = null;

/**
 * Exchange the stored 7-day refresh token for a fresh 1-day access token + rotated refresh token.
 * Coalesces concurrent 401 refresh attempts into a single network request.
 */
export async function refreshAccessToken(): Promise<string | null> {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) {
    return null;
  }

  activeRefreshPromise = (async () => {
    try {
      const { data } = await axios.post<AuthResponse>(
        `${API_BASE_URL}/api/auth/refresh`,
        { refresh_token: refreshToken },
        {
          timeout: 15000,
          headers: { 'Content-Type': 'application/json' },
        },
      );
      setStoredAuthTokens(data.token, data.refreshToken ?? refreshToken);
      tokenRefreshedHandler?.(data.token);
      return data.token;
    } catch (err) {
      const normalized = normalizeApiError(err);
      if (normalized.statusCode === 401) {
        setStoredAuthTokens(null, null);
      }
      return null;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

type RetryableRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean };

apiClient.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    const axiosErr = axios.isAxiosError(error) ? error : null;
    const originalConfig = axiosErr?.config as RetryableRequestConfig | undefined;
    const normalized = normalizeApiError(error);

    const isAuthAttempt =
      originalConfig?.url?.includes('/api/auth/login') ||
      originalConfig?.url?.includes('/api/auth/register') ||
      originalConfig?.url?.includes('/api/auth/refresh');

    if (
      normalized.statusCode === 401 &&
      normalized.code !== 'INVALID_CREDENTIALS' &&
      !isAuthAttempt &&
      originalConfig &&
      !originalConfig._retry
    ) {
      originalConfig._retry = true;
      const freshToken = await refreshAccessToken();
      if (freshToken) {
        originalConfig.headers.Authorization = `Bearer ${freshToken}`;
        return apiClient.request(originalConfig);
      }
      setStoredAuthTokens(null, null);
      unauthorizedHandler?.();
      return Promise.reject(normalized);
    }

    if (
      normalized.statusCode === 401 &&
      normalized.code !== 'INVALID_CREDENTIALS' &&
      !isAuthAttempt &&
      unauthorizedHandler
    ) {
      setStoredAuthTokens(null, null);
      unauthorizedHandler();
    }
    return Promise.reject(normalized);
  },
);
