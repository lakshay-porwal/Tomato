import { env } from '../../config/env';

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description: string }>;
      required: string[];
    };
  };
}

export interface LlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type LlmChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface LlmConfig {
  provider: 'groq' | 'openai';
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function resolveLlmConfig(): LlmConfig | null {
  const hasGroqKey = Boolean(env.GROQ_API_KEY || (env.AI_PROVIDER !== 'openai' && env.AI_API_KEY));
  const hasOpenAiKey = Boolean(env.OPENAI_API_KEY || (env.AI_PROVIDER === 'openai' && env.AI_API_KEY));

  const provider =
    env.AI_PROVIDER ?? (hasGroqKey ? 'groq' : hasOpenAiKey ? 'openai' : undefined);

  if (!provider) {
    return null;
  }

  const apiKey =
    provider === 'groq'
      ? env.GROQ_API_KEY ?? env.AI_API_KEY
      : env.OPENAI_API_KEY ?? env.AI_API_KEY;
  if (!apiKey) {
    return null;
  }

  const baseUrl =
    env.AI_BASE_URL ??
    (provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1');
  const model =
    env.AI_MODEL ?? (provider === 'groq' ? 'openai/gpt-oss-20b' : 'gpt-4o-mini');

  return { provider, apiKey, baseUrl, model };
}

interface ChatCompletionsResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: LlmToolCall[];
    };
  }>;
}

/** Call Groq or OpenAI Chat Completions API with tool definitions. */
export async function callLlmChatCompletion(
  config: LlmConfig,
  messages: LlmChatMessage[],
  tools: LlmToolDefinition[],
): Promise<{ content: string | null; tool_calls?: LlmToolCall[] }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);

  try {
    const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages,
        tools,
        tool_choice: 'auto',
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`LLM provider returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as ChatCompletionsResponse;
    const message = payload.choices?.[0]?.message;
    if (!message) {
      throw new Error('LLM provider returned empty choices');
    }

    return {
      content: message.content ?? null,
      tool_calls: message.tool_calls,
    };
  } finally {
    clearTimeout(timeout);
  }
}
