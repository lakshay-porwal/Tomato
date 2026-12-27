import type { OrderChatChannel, OrderChatMessageDto } from '../types/api';
import { apiClient } from './client';
import { isValidUuid } from './restaurants.api';

export async function listOrderMessages(
  orderId: string,
  channel?: OrderChatChannel,
): Promise<OrderChatMessageDto[]> {
  const trimmed = orderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Order ID must be a valid UUID.');
  }
  const { data } = await apiClient.get<{ messages: OrderChatMessageDto[] }>(
    `/api/orders/${trimmed}/messages`,
    channel ? { params: { channel } } : undefined,
  );
  return data.messages;
}

export async function sendOrderMessage(
  orderId: string,
  payload: { body: string; channel: OrderChatChannel },
): Promise<OrderChatMessageDto> {
  const trimmed = orderId.trim();
  if (!isValidUuid(trimmed)) {
    throw new Error('Order ID must be a valid UUID.');
  }
  const { data } = await apiClient.post<{ message: OrderChatMessageDto }>(
    `/api/orders/${trimmed}/messages`,
    payload,
  );
  return data.message;
}
