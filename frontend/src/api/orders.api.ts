import type {
  CreateOrderPayload,
  OrderDto,
  OrderStatus,
  UpiConfirmResponse,
} from '../types/api';
import { apiClient } from './client';
import { isValidUuid } from './restaurants.api';

export async function listOrders(): Promise<OrderDto[]> {
  const { data } = await apiClient.get<{ orders: OrderDto[] }>('/api/orders');
  return data.orders;
}

export async function createOrder(
  payload: CreateOrderPayload,
  idempotencyKey: string,
): Promise<OrderDto> {
  if (!idempotencyKey.trim()) {
    throw new Error('Idempotency-Key is required to place an order.');
  }
  if (!isValidUuid(payload.restaurant_id)) {
    throw new Error('restaurant_id must be a valid UUID.');
  }
  if (payload.items.length === 0) {
    throw new Error('Order must contain at least one item.');
  }

  const { data } = await apiClient.post<{ order: OrderDto }>('/api/orders', payload, {
    headers: {
      'Idempotency-Key': idempotencyKey.trim(),
    },
  });
  return data.order;
}

export async function confirmUpiPayment(
  orderId: string,
  upiId?: string,
): Promise<UpiConfirmResponse> {
  const trimmed = orderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Order ID must be a valid UUID.');
  }
  const { data } = await apiClient.post<UpiConfirmResponse>('/api/payments/upi/confirm', {
    order_id: trimmed,
    ...(upiId?.trim() ? { upi_id: upiId.trim() } : {}),
  });
  return data;
}

export async function getOrderById(orderId: string): Promise<OrderDto> {
  const trimmed = orderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Order ID must be a valid UUID.');
  }
  const { data } = await apiClient.get<{ order: OrderDto }>(`/api/orders/${trimmed}`);
  return data.order;
}

export async function updateOrderStatus(orderId: string, status: OrderStatus): Promise<OrderDto> {
  const trimmed = orderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Order ID must be a valid UUID.');
  }
  const { data } = await apiClient.patch<{ order: OrderDto }>(`/api/orders/${trimmed}/status`, {
    status,
  });
  return data.order;
}
