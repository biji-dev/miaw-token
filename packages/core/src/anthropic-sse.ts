import type { ProviderCredential, ProviderStreamEvent, ProviderTextResult } from './types.js';

/**
 * Shared helpers for vendors' Anthropic-compatible `/anthropic` surfaces —
 * the zai-subscription pattern (`api.z.ai/api/anthropic` precedent) applied
 * to deepseek/moonshot/minimax. The aggregator duck-types on `messages` /
 * `streamMessages` presence, so providers using these helpers get native
 * `/v1/messages` routing for free.
 */

export const ANTHROPIC_VERSION = '2023-06-01';

/** Bearer-style auth for vendor Anthropic surfaces (zai-subscription
 *  precedent; live-verified on deepseek 2026-10-05). */
export function createVendorAnthropicHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'anthropic-version': ANTHROPIC_VERSION,
    'content-type': 'application/json'
  };
}

/**
 * Derives a vendor's Anthropic-compatible base URL from its OpenAI-style
 * base URL: strip a trailing `/v1`, append `/anthropic`. This keeps the CN
 * twins moving together (e.g. `api.moonshot.cn/v1` → `api.moonshot.cn/anthropic`)
 * when only the OpenAI-style base override is configured.
 */
export function deriveAnthropicBaseUrl(openaiStyleBaseUrl: string): string {
  return `${openaiStyleBaseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')}/anthropic`;
}

export interface VendorAnthropicMessageResponse {
  id?: string;
  model?: string;
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number } & Record<string, unknown>;
}

/** Maps a vendor's non-streaming Anthropic message response onto the gateway
 *  text result — the first text block wins (thinking/tool_use blocks stay
 *  upstream-only on this text-only surface). Cache-hit prompts report
 *  input_tokens 0 with the real count in the cache_* fields (live: moonshot
 *  2026-10-05), so all three are summed like the OpenAI aliases
 *  (prompt_tokens includes cached). */
export function toProviderTextResult(
  data: VendorAnthropicMessageResponse,
  providerModel: string
): ProviderTextResult {
  const usage = data.usage as
    | { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number }
    | undefined;
  return {
    id: data.id ?? `msg_${crypto.randomUUID()}`,
    model: data.model ?? providerModel,
    content: data.content?.find((item) => item.type === 'text')?.text ?? '',
    usage: {
      inputTokens:
        (usage?.input_tokens ?? 0) +
        (usage?.cache_read_input_tokens ?? 0) +
        (usage?.cache_creation_input_tokens ?? 0),
      outputTokens: usage?.output_tokens
    }
  };
}

/**
 * Anthropic-compatible SSE passthrough: yields each vendor event as
 * `{ type, data }` so the gateway re-frames it verbatim (message_start →
 * content_block_delta → message_stop, ping and thinking deltas included).
 * Event types are inferred from the data payload's `type` field when a
 * vendor omits the `event:` line; OpenAI-style `[DONE]` sentinels are
 * tolerated silently.
 */
export async function* parseAnthropicSseStream(
  response: Response
): AsyncIterable<ProviderStreamEvent> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName: string | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        // A blank line closes the current event frame.
        eventName = undefined;
        continue;
      }
      if (trimmed.startsWith(':')) {
        continue;
      }
      if (trimmed.startsWith('event:')) {
        eventName = trimmed.slice(6).trim();
        continue;
      }
      if (!trimmed.startsWith('data:')) {
        continue;
      }

      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') {
        continue;
      }

      let data: unknown;
      try {
        data = JSON.parse(payload);
      } catch {
        continue;
      }

      const type =
        eventName ??
        (typeof data === 'object' && data !== null && typeof (data as { type?: unknown }).type === 'string'
          ? (data as { type: string }).type
          : undefined);
      if (!type) {
        continue;
      }

      yield { type, data };
      eventName = undefined;
    }
  }
}
