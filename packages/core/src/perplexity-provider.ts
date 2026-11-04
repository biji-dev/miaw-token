import { ProviderCredentialMissingError } from './errors.js';
import { parseResponsesSseFrames } from './responses-events.js';
import type {
  ChatMessage,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderModelListRequest,
  ProviderResponseRequest,
  ProviderStreamEvent,
  ProviderTextResult,
  ProviderTool,
  ProviderToolCall,
  ProviderToolChoice,
  ReasoningEffort
} from './types.js';

export const PERPLEXITY_PROVIDER_ID = 'perplexity';
export const PERPLEXITY_DEFAULT_BASE_URL = 'https://api.perplexity.ai/v1';
export const PERPLEXITY_CONSOLE_URL = 'https://console.perplexity.ai';
// Live /models (re-checked 2026-11-04 on our key, M4 sweep) serves 54 ids
// across the openai/anthropic/google/xai/perplexity vendors; six carry the
// `perplexity/` prefix. The curated subset picks the four generalist chat
// models — the aggregator applies this allowlist to the provider's
// unfiltered upstream list (sonar and deepseek-v4-pro-0813 stay
// un-curated). 2026-11-04: nemotron-3-ultra-550b-a55b is DEAD upstream and
// swapped for its replacement perplexity/nemotron-3.5-super-120b-a12b
// (chat-pinned green on /v1/responses the same day).
export const PERPLEXITY_CURATED_MODELS = [
  'perplexity/kimi-k3',
  'perplexity/glm-5.3',
  'perplexity/glm-5.3-flash',
  'perplexity/nemotron-3.5-super-120b-a12b'
] as const;

/**
 * Perplexity's Agent API accepts `reasoning:{effort}` with low|medium|high
 * (all three live-verified 2026-10-08 on kimi-k3). One shared truth mapping
 * the gateway's five-level ladder; an absent reasoningEffort sends no
 * `reasoning` field at all so the upstream default stands.
 */
const PERPLEXITY_EFFORT_BY_REASONING_EFFORT: Record<ReasoningEffort, 'low' | 'medium' | 'high'> = {
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'high'
};

type FetchLike = typeof fetch;

export interface PerplexityProviderOptions {
  /** Agent API base URL override (defaults to https://api.perplexity.ai/v1). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

type PerplexityUsage = {
  input_tokens?: number;
  output_tokens?: number;
};

/** POST /responses payload — an OpenAI Responses-protocol object. */
interface PerplexityResponsePayload {
  id?: string;
  model?: string;
  status?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: unknown }>;
    call_id?: string;
    name?: string;
    arguments?: string;
  }>;
  usage?: PerplexityUsage;
}

/** SSE event payload on the streaming /responses surface. */
interface PerplexityStreamEvent {
  type?: string;
  delta?: unknown;
  item?: { type?: string; call_id?: string; name?: string; arguments?: string };
  response?: { status?: string; usage?: PerplexityUsage };
}

export class PerplexityProvider implements ProviderAdapter {
  readonly id = PERPLEXITY_PROVIDER_ID;
  readonly supportsTools = true;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(options: PerplexityProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? PERPLEXITY_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }

    const response = await this.fetchFn(`${this.baseUrl}/models`, {
      headers: createPerplexityHeaders(request.credential)
    });

    if (!response.ok) {
      throw new Error(`Perplexity model list failed (${response.status}): ${await response.text()}`);
    }

    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (data.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  /**
   * Native Responses passthrough: the Agent API speaks the OpenAI Responses
   * protocol directly, so `input` and the flat tool defs ride verbatim (their
   * native shape) and only the stateless pin (`store:false`) is added.
   */
  async responses(request: ProviderResponseRequest): Promise<ProviderTextResult> {
    const credential = assertPerplexityCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createPerplexityHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        input: request.input,
        max_output_tokens: request.maxOutputTokens,
        store: false,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        ...(request.reasoningEffort ? { reasoning: { effort: request.reasoningEffort } } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`Perplexity request failed (${response.status}): ${await response.text()}`);
    }

    return perplexityResponseToTextResult(
      (await response.json()) as PerplexityResponsePayload,
      request.providerModel
    );
  }

  /**
   * Native Responses passthrough, streaming: the Agent API's Responses SSE
   * rides through VERBATIM via the shared wire parser — no translation on
   * this path. Their quirks (whole function_call items in output_item.added,
   * a single output_item.done, the empty message placeholder dropped from the
   * final output, NO [DONE], usage with a cost block inside response.completed's
   * .response.usage) reach the client untouched; the emulated-chat translation
   * (parsePerplexitySse) is NOT used here and stays unchanged.
   */
  async *streamResponses(
    request: ProviderResponseRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertPerplexityCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createPerplexityHeaders(credential),
      body: JSON.stringify({
        model: request.providerModel,
        input: request.input,
        max_output_tokens: request.maxOutputTokens,
        store: false,
        stream: true,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        ...(request.reasoningEffort ? { reasoning: { effort: request.reasoningEffort } } : {})
      })
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Perplexity request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Perplexity stream failed (${response.status}): ${await response.text()}`);
    }

    yield* parseResponsesSseFrames(response);
  }

  /**
   * The Agent API is Responses-NATIVE — there is no /chat/completions
   * upstream (live-verified 2026-10-08: 404). The chat surface comes from
   * translating chat→Responses inside the provider (the delegation pattern
   * of the ChatGPT subscription provider, but structured: no prompt
   * flattening), which is what makes /v1/chat/completions and the
   * /v1/messages via-chat emulation work.
   */
  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    const credential = assertPerplexityCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createPerplexityHeaders(credential),
      body: JSON.stringify(createPerplexityResponsesBody(request, false))
    });

    if (!response.ok) {
      throw new Error(`Perplexity request failed (${response.status}): ${await response.text()}`);
    }

    return perplexityResponseToTextResult(
      (await response.json()) as PerplexityResponsePayload,
      request.providerModel
    );
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertPerplexityCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createPerplexityHeaders(credential),
      body: JSON.stringify(createPerplexityResponsesBody(request, true))
    });

    const contentType = response.headers.get('content-type') ?? '';

    if (!response.ok) {
      throw new Error(`Perplexity request failed (${response.status}): ${await response.text()}`);
    }

    if (!contentType.includes('text/event-stream')) {
      // Some errors arrive as a 200 JSON body instead of an SSE stream.
      throw new Error(`Perplexity stream failed (${response.status}): ${await response.text()}`);
    }

    yield* this.parsePerplexitySse(response, request.providerModel);
  }

  private async *parsePerplexitySse(
    response: Response,
    model: string
  ): AsyncIterable<ProviderStreamEvent> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const created = Math.floor(this.now() / 1000);
    const responseId = `chatcmpl-${crypto.randomUUID()}`;
    const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model };

    let buffer = '';
    let eventName = '';
    let lastUsage: PerplexityUsage | undefined;
    let sentRole = false;
    // Live shape (2026-10-08): response.created → in_progress →
    // output_item.added (message | function_call) → output_text.delta →
    // output_text.done → output_item.done → response.completed (usage inside
    // .response.usage). Function-call items arrive WHOLE in output_item.added
    // — no argument deltas — so each maps to a single whole-call chunk. There
    // is NO [DONE] sentinel; the stream ends after response.completed.
    let seenToolCall = false;
    let finished = false;

    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null, usage?: unknown) => ({
      type: 'chat.completion.chunk' as const,
      data: {
        ...baseChunk,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...(usage !== undefined ? { usage } : {})
      }
    });

    const closingChunk = (finishReason: 'stop' | 'length' | 'tool_calls') =>
      chunk(
        {},
        finishReason,
        lastUsage
          ? {
              prompt_tokens: lastUsage.input_tokens,
              completion_tokens: lastUsage.output_tokens
            }
          : undefined
      );

    while (!finished) {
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

        let event: PerplexityStreamEvent;
        try {
          event = JSON.parse(payload) as PerplexityStreamEvent;
        } catch {
          continue;
        }

        // Every event here carries an `event:` line; fall back to the parsed
        // JSON `type` when the name is absent. sequence_number and the
        // created/in_progress/output_item.done/output_text.done noise are
        // ignored by falling through.
        const type = eventName || event.type;
        eventName = '';

        if (type === 'response.output_item.added' && event.item?.type === 'function_call') {
          seenToolCall = true;
          yield chunk({
            tool_calls: [
              {
                index: 0,
                id: event.item.call_id,
                type: 'function',
                function: { name: event.item.name, arguments: event.item.arguments }
              }
            ]
          });
          continue;
        }

        if (type === 'response.output_text.delta') {
          if (typeof event.delta === 'string' && event.delta.length > 0) {
            if (!sentRole) {
              sentRole = true;
              yield chunk({ role: 'assistant', content: '' });
            }
            yield chunk({ content: event.delta });
          }
          continue;
        }

        if (type === 'response.completed') {
          finished = true;
          if (event.response?.usage) {
            lastUsage = event.response.usage;
          }
          // Thinking models can burn the whole budget on hidden reasoning
          // (status "incomplete", empty output) — surfaced as `length`.
          yield closingChunk(
            seenToolCall ? 'tool_calls' : event.response?.status === 'incomplete' ? 'length' : 'stop'
          );
          return;
        }

        if (type === 'response.output_item.added' && event.item?.type === 'message' && !sentRole) {
          sentRole = true;
          yield chunk({ role: 'assistant', content: '' });
        }
      }
    }

    if (!finished) {
      // Stream ended without response.completed; close politely with what we have.
      yield closingChunk('stop');
    }
  }
}

export function createPerplexityHeaders(credential: ProviderCredential): Record<string, string> {
  return {
    authorization: `Bearer ${credential.value}`,
    'content-type': 'application/json'
  };
}

/**
 * Maps chat `tool_choice` onto the Responses protocol's flat shape —
 * 'auto'/'required' pass verbatim; the nested chat function choice collapses
 * to `{type:'function', name}`.
 */
function toResponsesToolChoice(choice: ProviderToolChoice): unknown {
  if (typeof choice === 'string') {
    return choice;
  }
  return { type: 'function', name: choice.function.name };
}

/** Nested chat tool def → the Responses protocol's flat `{type:'function', name, …}` shape. */
function toResponsesTool(tool: ProviderTool): Record<string, unknown> {
  return {
    type: 'function',
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters
  };
}

/**
 * Maps chat messages onto Responses-protocol input items: system/user/
 * assistant ride verbatim by role; an assistant carrying tool_calls is
 * followed by one whole `function_call` item per call; role 'tool' becomes
 * the correlated `function_call_output`.
 */
export function chatMessagesToResponsesInput(messages: ChatMessage[]): unknown[] {
  const input: unknown[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: message.content
      });
      continue;
    }
    // Tool-loop round 2s carry assistant turns whose content is empty (the
    // /v1/messages bridge emits exactly this shape); the Agent API rejects
    // an assistant message with empty content ("input[n]: content cannot be
    // empty", live 2026-10-08), so such a turn rides as the bare
    // function_call items alone — verified accepted upstream.
    const hasToolCalls = (message.tool_calls?.length ?? 0) > 0;
    if (!(message.role === 'assistant' && hasToolCalls && message.content === '')) {
      input.push({ role: message.role, content: message.content });
    }
    for (const call of message.tool_calls ?? []) {
      input.push({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments
      });
    }
  }
  return input;
}

/**
 * Builds the POST /responses body the chat surface delegates to. toolChoice
 * 'none' suppresses BOTH fields (a tools array without a usable choice is
 * noise); flat tool defs / function choice are the protocol's shape.
 */
export function createPerplexityResponsesBody(
  request: ProviderChatCompletionRequest,
  stream: boolean
): Record<string, unknown> {
  const suppressTools = request.toolChoice === 'none';
  return {
    model: request.providerModel,
    input: chatMessagesToResponsesInput(request.messages),
    temperature: request.temperature,
    max_output_tokens: request.maxTokens,
    // Stateless: the gateway never resumes a stored response.
    store: false,
    stream,
    // Omitted when reasoningEffort is absent — upstream default stands.
    ...(request.reasoningEffort
      ? { reasoning: { effort: PERPLEXITY_EFFORT_BY_REASONING_EFFORT[request.reasoningEffort] } }
      : {}),
    ...(request.tools && !suppressTools
      ? { tools: request.tools.map((tool) => toResponsesTool(tool)) }
      : {}),
    ...(request.toolChoice !== undefined && !suppressTools
      ? { tool_choice: toResponsesToolChoice(request.toolChoice) }
      : {})
  };
}

/**
 * Maps a POST /responses payload onto the gateway's text result. Text is the
 * concat of every `output_text` block across output items (the array lives
 * under the items, unlike chat's message.content); function_call items
 * become tool calls correlated by `call_id` — the id clients echo back as
 * `tool_call_id`. Missing name/arguments degrade defensively (empty name,
 * `'{}'` arguments) so downstream toProviderToolCalls-style consumers never
 * see undefined.
 */
export function perplexityResponseToTextResult(
  data: PerplexityResponsePayload,
  providerModel: string
): ProviderTextResult {
  const content: string[] = [];
  const toolCalls: ProviderToolCall[] = [];

  for (const item of data.output ?? []) {
    if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id ?? '',
        type: 'function',
        function: {
          name: item.name ?? '',
          arguments: item.arguments ?? '{}'
        }
      });
      continue;
    }
    for (const block of item.content ?? []) {
      if (block.type === 'output_text' && typeof block.text === 'string') {
        content.push(block.text);
      }
    }
  }

  return {
    id: data.id ?? `resp_${crypto.randomUUID()}`,
    model: data.model ?? providerModel,
    content: content.join(''),
    usage: {
      inputTokens: data.usage?.input_tokens,
      outputTokens: data.usage?.output_tokens
    },
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    finishReason: toolCalls.length > 0 ? 'tool_calls' : data.status === 'incomplete' ? 'length' : 'stop'
  };
}

function assertPerplexityCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'api-key' && credential.value) {
    return credential;
  }

  throw new ProviderCredentialMissingError(
    'Perplexity credentials are missing. Set PERPLEXITY_API_KEY to an API key from ' +
      'console.perplexity.ai before using this provider (see docs/PERPLEXITY-GUIDE.md).'
  );
}
