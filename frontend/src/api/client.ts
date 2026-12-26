import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import type { ApiErrorEnvelope } from '../types/api';

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') || 'http://localhost:4000';

export const AUTH_TOKEN_STORAGE_KEY = 'tomato_auth_token';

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

export function getStoredToken(): string | null {
  try {
    // Use sessionStorage so each browser tab can stay logged in as a different role simultaneously
    return sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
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
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function registerUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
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

apiClient.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    const normalized = normalizeApiError(error);
    if (
      normalized.statusCode === 401 &&
      normalized.code !== 'INVALID_CREDENTIALS' &&
      unauthorizedHandler
    ) {
      unauthorizedHandler();
    }
    return Promise.reject(normalized);
  },
);
