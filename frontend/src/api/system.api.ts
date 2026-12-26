import type { EvalActorsResponse, HealthResponse } from '../types/api';
import { apiClient } from './client';

export async function checkHealth(): Promise<HealthResponse> {
  const { data } = await apiClient.get<HealthResponse>('/health');
  return data;
}

export async function checkReadiness(): Promise<HealthResponse> {
  const { data } = await apiClient.get<HealthResponse>('/ready');
  return data;
}

export async function seedEvalActors(params: {
  riders: number;
  restaurants: number;
  customers: number;
  near: { lat: number; lng: number };
  rider_capacity?: number;
}): Promise<EvalActorsResponse> {
  const { data } = await apiClient.post<EvalActorsResponse>('/api/eval/actors', params);
  return data;
}
