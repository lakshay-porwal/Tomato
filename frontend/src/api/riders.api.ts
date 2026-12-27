import type {
  AcceptOfferResponse,
  AdminDispatchOfferSummary,
  AdminRiderSummary,
  RejectOfferResponse,
  RiderEarningsDto,
  RiderLocationDto,
  RiderOfferSummary,
  RiderOfflineResponse,
  RiderProfileDto,
} from '../types/api';
import { apiClient } from './client';
import { isValidUuid } from './restaurants.api';

export async function listAdminRiders(): Promise<AdminRiderSummary[]> {
  const { data } = await apiClient.get<{ riders: AdminRiderSummary[] }>('/api/riders');
  return data.riders;
}

export async function listAdminDispatchOffers(): Promise<AdminDispatchOfferSummary[]> {
  const { data } = await apiClient.get<{ offers: AdminDispatchOfferSummary[] }>(
    '/api/riders/dispatch/offers',
  );
  return data.offers;
}

export async function getMyRider(): Promise<RiderProfileDto> {
  const { data } = await apiClient.get<{ rider: RiderProfileDto }>('/api/riders/me');
  return data.rider;
}

export async function getMyRiderEarnings(): Promise<RiderEarningsDto> {
  const { data } = await apiClient.get<{ earnings: RiderEarningsDto }>('/api/riders/me/earnings');
  return data.earnings;
}

export async function updateRiderLocation(
  riderId: string,
  coords: { lat: number; lng: number },
): Promise<RiderLocationDto> {
  const trimmed = riderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Rider ID must be a valid UUID.');
  }
  const { data } = await apiClient.post<{ location: RiderLocationDto }>(
    `/api/riders/${trimmed}/location`,
    coords,
  );
  return data.location;
}

export async function goRiderOffline(riderId: string): Promise<RiderOfflineResponse> {
  const trimmed = riderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Rider ID must be a valid UUID.');
  }
  const { data } = await apiClient.post<RiderOfflineResponse>(`/api/riders/${trimmed}/offline`);
  return data;
}

export async function getRiderOffers(riderId: string): Promise<RiderOfferSummary[]> {
  const trimmed = riderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Rider ID must be a valid UUID.');
  }
  const { data } = await apiClient.get<{ offers: RiderOfferSummary[] }>(
    `/api/riders/${trimmed}/offers`,
  );
  return data.offers;
}

export async function acceptRiderOffer(
  riderId: string,
  offerId: string,
): Promise<AcceptOfferResponse> {
  const rId = riderId.trim();
  const oId = offerId.trim();
  if (!isValidUuid(rId) || !isValidUuid(oId)) {
    throw new Error('Rider ID and Offer ID must be valid UUIDs.');
  }
  const { data } = await apiClient.post<AcceptOfferResponse>(
    `/api/riders/${rId}/offers/${oId}/accept`,
  );
  return data;
}

export async function rejectRiderOffer(
  riderId: string,
  offerId: string,
): Promise<RejectOfferResponse> {
  const rId = riderId.trim();
  const oId = offerId.trim();
  if (!isValidUuid(rId) || !isValidUuid(oId)) {
    throw new Error('Rider ID and Offer ID must be valid UUIDs.');
  }
  const { data } = await apiClient.post<RejectOfferResponse>(
    `/api/riders/${rId}/offers/${oId}/reject`,
  );
  return data;
}
