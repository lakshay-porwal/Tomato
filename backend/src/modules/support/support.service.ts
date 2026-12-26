import { OrderStatus, PaymentStatus } from '@prisma/client';
import {
  callLlmChatCompletion,
  resolveLlmConfig,
  type LlmChatMessage,
  type LlmToolDefinition,
} from './support.llm';
import {
  getDelayReason,
  getEstimatedArrival,
  getOrderDetails,
  getRiderLocation,
  type DelayClassification,
  type DelayReasonToolResult,
  type EstimatedArrivalToolResult,
  type OrderDetailsToolResult,
  type RiderLocationToolResult,
} from './support.tools';

const MAX_TOOL_ROUNDS = 4;

const SUPPORT_SYSTEM_PROMPT = `You are Tomato's customer support assistant.
You must ALWAYS call the backend tools before answering any question about an order.
STRICT GROUNDING RULES:
- Never invent or guess an order status, rider identity, rider location, ETA, payment status, or delay reason.
- Never claim a delay reason unless supported by actual tool evidence.
- If rider location or ETA is missing or unavailable, state clearly that it is unavailable.
- Keep your answer concise, factual, and polite.`;

const SUPPORT_TOOLS: LlmToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'getOrderDetails',
      description: 'Fetch actual order status, payment status, total, and timeline from PostgreSQL.',
      parameters: {
        type: 'object',
        properties: {
          order_id: { type: 'string', description: 'The order UUID' },
        },
        required: ['order_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getRiderLocation',
      description: 'Fetch actual assigned rider coordinates from Redis GEO.',
      parameters: {
        type: 'object',
        properties: {
          order_id: { type: 'string', description: 'The order UUID' },
        },
        required: ['order_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getEstimatedArrival',
      description: 'Calculate estimated arrival time (ETA) from actual rider coordinates and restaurant destination.',
      parameters: {
        type: 'object',
        properties: {
          order_id: { type: 'string', description: 'The order UUID' },
        },
        required: ['order_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getDelayReason',
      description: 'Classify delay reason strictly from verified order timeline and operational data.',
      parameters: {
        type: 'object',
        properties: {
          order_id: { type: 'string', description: 'The order UUID' },
        },
        required: ['order_id'],
      },
    },
  },
];

export interface SupportAskResponse {
  answer: string;
  source: 'ai' | 'fallback';
  toolsUsed: string[];
  order: {
    id: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    total: string;
    riderAssigned: boolean;
    location: { lat: number; lng: number } | null;
    eta_minutes: number | null;
    delayReason: DelayClassification;
  };
}

function buildFallbackAnswer(
  details: OrderDetailsToolResult,
  location: RiderLocationToolResult,
  eta: EstimatedArrivalToolResult,
  delay: DelayReasonToolResult,
): string {
  const parts: string[] = [
    `Your order ${details.orderId} from ${details.restaurantName} is currently ${details.status} (payment status: ${details.paymentStatus}, total: ${details.total}).`,
  ];

  if (!details.riderAssigned) {
    parts.push('No rider has been assigned yet, so live rider location and ETA are unavailable.');
  } else if (!location.available || location.lat === null || location.lng === null) {
    parts.push(
      `A rider (${details.riderName ?? 'assigned'}) is assigned, but live rider location and ETA are currently unavailable.`,
    );
  } else {
    const etaText =
      eta.available && eta.eta_minutes !== null
        ? `estimated arrival in about ${eta.eta_minutes} minute(s) (straight-line approximation)`
        : 'ETA is currently unavailable';
    parts.push(
      `Your rider (${details.riderName ?? 'assigned'}) was last seen at (${location.lat}, ${location.lng}), with ${etaText}.`,
    );
  }

  parts.push(`Delay assessment (${delay.classification}): ${delay.evidence}.`);
  return parts.join(' ');
}

function hasInventedOrderStatus(
  answer: string,
  actualStatus: OrderStatus,
  etaMinutes: number | null,
  riderAssigned: boolean,
): boolean {
  const claimRegex = /\b(?:status(?:\s+is)?|currently)\s+(PLACED|ACCEPTED|READY|PICKED_UP|DELIVERED|CANCELLED)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = claimRegex.exec(answer)) !== null) {
    if (match[1].toUpperCase() !== actualStatus) {
      return true;
    }
  }

  if (etaMinutes === null && /\b\d+\s*(?:minutes?|mins?)\s*(?:away|eta|arrival)\b/i.test(answer)) {
    return true;
  }

  if (riderAssigned && /\bno\s+rider\s+(?:has\s+been\s+|is\s+)?assigned\b/i.test(answer)) {
    return true;
  }

  return false;
}

/**
 * Answer a customer support question about their own order using tool-calling LLM
 * grounded in verified PostgreSQL & Redis data, with deterministic backend fallback.
 */
export async function askCustomerSupport(
  orderId: string,
  customerUserId: string,
  question: string,
): Promise<SupportAskResponse> {
  // Enforce order existence and ownership upfront before any AI provider call
  const verifiedDetails = await getOrderDetails(orderId, customerUserId);

  const toolsUsed = new Set<string>();
  let cachedLocation: RiderLocationToolResult | undefined;
  let cachedEta: EstimatedArrivalToolResult | undefined;
  let cachedDelay: DelayReasonToolResult | undefined;

  const executeTool = async (name: string): Promise<unknown> => {
    toolsUsed.add(name);
    switch (name) {
      case 'getOrderDetails':
        return verifiedDetails;
      case 'getRiderLocation':
        cachedLocation ??= await getRiderLocation(orderId, customerUserId);
        return cachedLocation;
      case 'getEstimatedArrival':
        cachedEta ??= await getEstimatedArrival(orderId, customerUserId);
        return cachedEta;
      case 'getDelayReason':
        cachedDelay ??= await getDelayReason(orderId, customerUserId);
        return cachedDelay;
      default:
        return { error: `Unknown or unsupported read-only tool: ${name}` };
    }
  };

  let aiAnswer: string | null = null;
  const llmConfig = resolveLlmConfig();

  if (llmConfig) {
    try {
      const messages: LlmChatMessage[] = [
        { role: 'system', content: SUPPORT_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Order ID: ${orderId}\nCustomer question: ${question}`,
        },
      ];

      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const assistantMsg = await callLlmChatCompletion(llmConfig, messages, SUPPORT_TOOLS);

        if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
          messages.push({
            role: 'assistant',
            content: assistantMsg.content,
            tool_calls: assistantMsg.tool_calls,
          });

          for (const toolCall of assistantMsg.tool_calls) {
            // Always bind to verified (orderId, customerUserId); ignore any spoofed order_id
            const toolResult = await executeTool(toolCall.function.name);
            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              content: JSON.stringify(toolResult),
            });
          }
          continue;
        }

        if (assistantMsg.content && assistantMsg.content.trim().length > 0) {
          aiAnswer = assistantMsg.content.trim();
        }
        break;
      }
    } catch (error) {
      console.error(
        'AI support provider error; falling back to grounded backend summary:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      aiAnswer = null;
    }
  }

  // Ensure verified facts are always populated regardless of which tools the LLM called
  cachedLocation ??= await getRiderLocation(orderId, customerUserId);
  cachedEta ??= await getEstimatedArrival(orderId, customerUserId);
  cachedDelay ??= await getDelayReason(orderId, customerUserId);

  const shouldUseFallback =
    !aiAnswer ||
    toolsUsed.size === 0 ||
    hasInventedOrderStatus(
      aiAnswer,
      verifiedDetails.status,
      cachedEta.available ? cachedEta.eta_minutes : null,
      verifiedDetails.riderAssigned,
    );

  if (shouldUseFallback) {
    toolsUsed.add('getOrderDetails');
    toolsUsed.add('getRiderLocation');
    toolsUsed.add('getEstimatedArrival');
    toolsUsed.add('getDelayReason');
  }

  const finalAnswer = shouldUseFallback
    ? buildFallbackAnswer(verifiedDetails, cachedLocation, cachedEta, cachedDelay)
    : aiAnswer!;

  return {
    answer: finalAnswer,
    source: shouldUseFallback ? 'fallback' : 'ai',
    toolsUsed: Array.from(toolsUsed),
    order: {
      id: verifiedDetails.orderId,
      status: verifiedDetails.status,
      paymentStatus: verifiedDetails.paymentStatus,
      total: verifiedDetails.total,
      riderAssigned: verifiedDetails.riderAssigned,
      location:
        cachedLocation.available && cachedLocation.lat !== null && cachedLocation.lng !== null
          ? { lat: cachedLocation.lat, lng: cachedLocation.lng }
          : null,
      eta_minutes: cachedEta.available ? cachedEta.eta_minutes : null,
      delayReason: cachedDelay.classification,
    },
  };
}
