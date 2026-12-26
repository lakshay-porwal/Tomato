import type { SupportAskResponse } from '../types/api';
import { apiClient } from './client';
import { isValidUuid } from './restaurants.api';

export async function askTomatoSupport(
  orderId: string,
  question: string,
): Promise<SupportAskResponse> {
  const trimmedOrderId = orderId.trim();
  const trimmedQuestion = question.trim();

  if (!isValidUuid(trimmedOrderId)) {
    throw new Error('Please provide a valid Order UUID.');
  }
  if (!trimmedQuestion) {
    throw new Error('Please enter a question.');
  }
  if (trimmedQuestion.length > 1000) {
    throw new Error('Question must not exceed 1000 characters.');
  }

  const { data } = await apiClient.post<SupportAskResponse>('/api/support/ask', {
    order_id: trimmedOrderId,
    question: trimmedQuestion,
  });
  return data;
}
