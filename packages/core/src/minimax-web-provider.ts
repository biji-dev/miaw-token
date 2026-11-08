import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { flattenChatMessagesForTextProviders } from './chat-content-parts.js';
import {
  generateMinimaxWebDeviceId,
  generateMinimaxWebUuid,
  signMinimaxWebRequest
} from './minimax-web-signature.js';
import type {
  OpenAIImageData,
  OpenAIImagesResponse,
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderImageEditRequest,
  ProviderImageGenerationRequest,
  ProviderModelListRequest,
  ProviderStreamEvent,
  ProviderTextResult
} from './types.js';

export const MINIMAX_WEB_PROVIDER_ID = 'minimax-web';
export const MINIMAX_WEB_DEFAULT_BASE_URL = 'https://agent.minimax.io';
export const MINIMAX_WEB_DEFAULT_STREAM_BASE_URL = 'https://agent-stream.minimax.io';
export const MINIMAX_WEB_AGENTS_PATH = '/minimax-cloud/api/v1/agent';
export const MINIMAX_WEB_SESSION_CREATE_PREFIX = '/minimax-cloud/api/v1/agent/';
export const MINIMAX_WEB_SESSION_CREATE_SUFFIX = '/session';
export const MINIMAX_WEB_SESSION_PREFIX = '/minimax-cloud/api/v1/session/';
export const MINIMAX_WEB_MESSAGE_SUFFIX = '/message';
export const MINIMAX_WEB_RENEWAL_PATH = '/v1/api/user/renewal';
export const MINIMAX_WEB_USER_INFO_PATH = '/v1/api/user/info';
export const MINIMAX_WEB_THINKING_SUFFIX = ':thinking';
/**
 * The single minimax-web image static's providerModel (our own naming — the
 * upstream image model id is connector-hidden behind the mcode-tools
 * connector, it never appears on the wire; aligned with the PAYG lane's
 * image-01 family — roadmap spec #16).
 */
export const MINIMAX_WEB_IMAGE_MODEL = 'image-01';
/**
 * Chat model that drives the agentic image turn (the UI's default picker;
 * live-verified completing image turns on the free tier 2026-10-12 — the
 * M3.1-Flash model object works on the provider's first-agent
 * resolution AND the UI's chat-role agent; id renamed from -Preview when
 * the registry graduated it 2026-10-22).
 */
export const MINIMAX_WEB_IMAGE_CHAT_MODEL = 'minimax-m3.1-flash';
/**
 * Cap for n — one agentic turn batches the requests (live: "Generate two
 * different images" → one batched tool call, 2/2 images); beyond 4 the turn
 * gets slow and flaky, same cap as the other web rounds.
 */
export const MINIMAX_WEB_IMAGE_MAX_N = 4;
/**
 * Gateway-side cap for edit reference count. Upstream declares NO input_urls
 * maxItems in the tool schema and 2 references are live-proven (edit-campaign
 * E7, 2026-10-26); the cap is our flakiness guard, mirroring MINIMAX_WEB_IMAGE_MAX_N.
 */
export const MINIMAX_WEB_IMAGE_MAX_EDIT_REFS = 4;
/** The tool's aspect_ratio enum (capture-pinned, all 6 values — no 3:2/2:3). */
export const MINIMAX_WEB_IMAGE_ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'] as const;
/**
 * Drive-API path prefix for resolving a generate_image node_id to a
 * pre-signed PUBLIC Aliyun OSS URL (the UI's own resolution path —
 * live-verified signed GET `…/drive/file/{node_id}/download-url`).
 */
export const MINIMAX_WEB_DRIVE_FILE_PATH = '/minimax-cloud/api/v1/drive/file/';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

/**
 * MiniMax Agent (agent.minimax.io — the consumer chat, a SEPARATE login
 * from the platform.minimax.io PAYG API) speaks a signed-fingerprint HTTP
 * dialect, clean-room derived from live-captured traffic + the site's own
 * JS bundle and live-verified 2026-10-05 (record:
 * docs/MINIMAX-WEB-RESEARCH.md). Every request carries TWO different
 * rotating JWTs (header = localStorage._token, query =
 * user_detail_agent.token), an 18-digit `user_id` (realUserID — a string
 * everywhere, float64 would silently target another account), and an MD5
 * signature pair (`x-signature`, `yy`) over the ordered query string and
 * body (see minimax-web-signature.ts). Chat = create-session POST on the
 * agent host, then an SSE message POST on agent-stream; reasoning models
 * stream `thinking_content` chunks; usage rides the final assistant
 * restatement frame; the role:user echo frame repeats our prompt and must
 * be dropped; upstream errors arrive in-stream as `[Error] …` assistant
 * messages. Sessions are deleted after every turn (best-effort, covering
 * pre-stream exits).
 */

export interface MinimaxWebModelSpec {
  displayName: string;
  /** context_limit forwarded in the model object (from the live config). */
  contextLimit: number;
  /** The model object's `reasoning` flag (M3 is switchable; M2.7 pair is bare). */
  reasoning?: boolean;
  /** Only MiniMax-M3.1-Flash accepts thinking:{effort} (the graduated stable id). */
  effort?: boolean;
  /** Whether live completions emit thinking_content chunks. */
  streamsThinking: boolean;
}

/**
 * The wire models the free (Go) tier actually completes, pinned from the
 * live /minimax-cloud/api/v1/config listing + live completions. Re-pinned
 * 2026-10-22: the registry serves exactly MiniMax-M3.1-Flash (graduated
 * from -Preview) and MiniMax-M3 — the M2.7 pair answers 1406010011
 * "explicit model is not registered" at session create, so it is gone.
 * The `:thinking` suffix is the kimi-web convention for the switchable
 * reasoning variant. Never fall back to un-curated ids.
 */
export const MINIMAX_WEB_MODEL_SPECS: Record<string, MinimaxWebModelSpec> = {
  'minimax-m3.1-flash': {
    displayName: 'MiniMax M3.1 Flash',
    contextLimit: 512000,
    reasoning: true,
    effort: true,
    streamsThinking: false
  },
  'minimax-m3': {
    displayName: 'MiniMax M3',
    contextLimit: 450000,
    reasoning: false,
    streamsThinking: false
  },
  'minimax-m3:thinking': {
    displayName: 'MiniMax M3 (thinking)',
    contextLimit: 450000,
    reasoning: true,
    streamsThinking: true
  }
};

/** Splits a catalog id into base id + thinking flag (`minimax-m3:thinking`). */
export function splitMinimaxWebModel(model: string): { base: string; thinking: boolean } {
  if (model.endsWith(MINIMAX_WEB_THINKING_SUFFIX)) {
    return { base: model.slice(0, -MINIMAX_WEB_THINKING_SUFFIX.length), thinking: true };
  }
  return { base: model, thinking: false };
}

/** Catalog base id → upstream model_id (from the live config listing). */
const UPSTREAM_MODEL_IDS: Record<string, string> = {
  'minimax-m3.1-flash': 'MiniMax-M3.1-Flash',
  'minimax-m3': 'MiniMax-M3'
};

/** Builds the upstream model object for a curated id (shapes live-verified). */
export function buildMinimaxWebModelObject(model: string): Record<string, unknown> {
  const spec = MINIMAX_WEB_MODEL_SPECS[model];
  if (!spec) {
    throw new Error(
      `Unknown MiniMax Agent web model "${model}". The connector serves ` +
        `(${Object.keys(MINIMAX_WEB_MODEL_SPECS).join(', ')}), pinned from the live config.`
    );
  }
  const { base } = splitMinimaxWebModel(model);
  const object: Record<string, unknown> = {
    provider_id: 'minimax',
    model_id: UPSTREAM_MODEL_IDS[base] ?? base
  };
  object.reasoning = spec.reasoning === true;
  if (spec.effort) {
    // MiniMax-M3.1-Flash accepts the effort ladder; M3 REJECTS a
    // thinking key outright (live-probed: in-stream invalid reasoning_effort).
    object.thinking = { effort: 'default' };
  }
  object.context_limit = spec.contextLimit;
  return object;
}

/** The durable credential blob written by npm run auth:minimax-web. */
export interface MinimaxWebSession {
  /** The header JWT (localStorage._token). */
  token: string;
  /**
   * The query-string JWT (user_detail_agent.token) — a DIFFERENT rotating
   * token; the two can lag each other by one renewal. Renewal responses
   * refresh both.
   */
  queryToken?: string;
  /**
   * Identity params lifted verbatim from a captured business request
   * (user_id/realUserID as a string, uuid, device_id, screen, timezone,
   * version_code, …). Missing entries fall back to the signature module's
   * bundle defaults.
   */
  fingerprint?: Record<string, string>;
  userAgent?: string;
  capturedAt?: string;
}

export interface MinimaxWebProviderOptions {
  baseUrl?: string;
  streamBaseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Notified whenever a renewal mints a fresh token pair (token-file write-back). */
  onTokenRefreshed?: (session: MinimaxWebSession) => void;
}

/** The consumer sign-in must be redone by hand when both JWTs are stale. */
export class MinimaxWebSessionExpiredError extends Error {
  constructor(detail?: string) {
    super(
      `The MiniMax Agent session is no longer valid${detail ? `: ${detail}` : ''}. ` +
        'An empty-body 401 means the token is spent (or the egress IP is region-gated). ' +
        'Run npm run auth:minimax-web to sign in again (see docs/MINIMAX-WEB-GUIDE.md).'
    );
    this.name = 'MinimaxWebSessionExpiredError';
  }
}

/** The account is rate-limited or cooling down. */
export class MinimaxWebRateLimitError extends Error {
  readonly retryAfterSeconds: number | undefined;
  readonly retryAt: string | undefined;

  constructor(retryAfterSeconds?: number, now: () => number = Date.now) {
    super(
      retryAfterSeconds !== undefined
        ? `MiniMax Agent rate-limited this account; retry at ${new Date(
            now() + retryAfterSeconds * 1000
          ).toISOString()}.`
        : 'MiniMax Agent rate-limited this account; retry after a short cooldown.'
    );
    this.name = 'MinimaxWebRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.retryAt =
      retryAfterSeconds !== undefined
        ? new Date(now() + retryAfterSeconds * 1000).toISOString()
        : undefined;
  }
}

/**
 * The signature stack rejected a request we believe we signed correctly —
 * the bundle rotated its recipe. Dedicated churn-surface error: it points
 * maintainers at the isolated signature module, not at re-login.
 */
export class MinimaxWebSignatureRejectedError extends Error {
  constructor(detail?: string) {
    super(
      `MiniMax Agent rejected the request signature${detail ? `: ${detail}` : ''}. ` +
        'This means the web bundle rotated its signing recipe — the swap surface is ' +
        'packages/core/src/minimax-web-signature.ts; see docs/MINIMAX-WEB-RESEARCH.md ' +
        'for the derivation record and how to re-capture.'
    );
    this.name = 'MinimaxWebSignatureRejectedError';
  }
}

/** The account tier cannot use the requested model. */
export class MinimaxWebTierError extends Error {
  constructor(detail?: string) {
    super(
      `MiniMax Agent refused this model for the current account tier${detail ? `: ${detail}` : ''}. ` +
        'See docs/MINIMAX-WEB-GUIDE.md for what the free tier reaches.'
    );
    this.name = 'MinimaxWebTierError';
  }
}

/**
 * Parses MINIMAX_WEB_TOKEN: the JSON session blob from the login capture,
 * or a bare JWT paste (identity is then bootstrapped live from
 * /v1/api/user/info; the fingerprint falls back to the bundle's own
 * synthetic defaults).
 */
export function parseMinimaxWebCredentialValue(value: string): MinimaxWebSession {
  const trimmed = value.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as MinimaxWebSession;
      if (typeof parsed.token === 'string' && parsed.token.length > 20) {
        return parsed;
      }
    } catch {
      // Fall through to the bare-token path.
    }
  }
  if (trimmed.length > 20) {
    return { token: trimmed };
  }
  throw new Error(
    'MINIMAX_WEB_TOKEN is neither the session blob from npm run auth:minimax-web nor a JWT paste.'
  );
}

/**
 * Flattens a chat into the single `content` string the Agent API expects
 * (stateless — every gateway turn is a fresh upstream session, so the
 * whole conversation rides one prompt). Same shape as the other web
 * bridges: bare content for a single user message, `Role: text` blocks
 * otherwise.
 */
export function flattenMinimaxMessages(
  messages: Array<{ role: string; content: string }>
): string {
  if (messages.length === 1 && messages[0].role === 'user') {
    return messages[0].content;
  }
  return messages
    .map((message) => {
      const label =
        message.role === 'assistant' ? 'Assistant' : message.role === 'system' ? 'System' : 'User';
      return `${label}: ${message.content}`;
    })
    .join('\n\n');
}

/** Builds the message POST body (fresh turn UUID per turn, like the site). */
export function createMinimaxWebMessageBody(options: {
  content: string;
  model: string;
  turnId: string;
}): Record<string, unknown> {
  return {
    content: options.content,
    model: buildMinimaxWebModelObject(options.model),
    turn_id: options.turnId,
    worktreeMode: false
  };
}

/**
 * One entry of the agent's `tool_calls` array (streaming chunk + final
 * restatement frames). `tool_call_result_data` is a JSON STRING — the
 * bash-tool envelope wrapping the real tool JSON (the image node ids live
 * at the third parse level, see extractMinimaxWebImageNodeIds).
 */
interface MinimaxStreamToolCall {
  tool_name?: string;
  /** 2 = completed (the result-carrying frames; 1/4/5 are progress). */
  tool_call_status?: number;
  tool_call_args?: string;
  tool_call_result_data?: string;
}

interface MinimaxStreamFrame {
  agent_message?: {
    role?: string;
    msg_content?: string;
    finish_reason?: string;
    tool_calls?: MinimaxStreamToolCall[];
    usage?: {
      total_tokens?: number;
      input_tokens?: number;
      output_tokens?: number;
      cache_read?: number;
      cache_write?: number;
    };
  };
  agent_message_chunk?: {
    msg_content?: string;
    thinking_content?: string;
    finish?: boolean;
    finish_reason?: string;
    role?: string;
    tool_calls?: MinimaxStreamToolCall[];
  };
  [key: string]: unknown;
}

/**
 * Decodes the Agent SSE stream: `data:{...}` JSON frames dispatched by
 * payload KEYS (the numeric `type` renumbers across builds). Emits
 * role/content/reasoning chunks and a closing chunk with finish + usage.
 * Throws honestly on in-stream errors: upstream failures arrive as a
 * `finish_reason:"error"` chunk plus an assistant restatement whose
 * msg_content starts with `[Error] …`.
 */
export async function* parseMinimaxWebStream(
  body: ReadableStream<Uint8Array>,
  options: { model: string; now?: () => number }
): AsyncIterable<ProviderStreamEvent> {
  const now = options.now ?? Date.now;
  const created = Math.floor(now() / 1000);
  const responseId = `chatcmpl-${crypto.randomUUID()}`;
  const baseChunk = { id: responseId, object: 'chat.completion.chunk', created, model: options.model };

  let sentRole = false;
  let finishReason: string | null = null;
  let lastUsage: { prompt_tokens?: number; completion_tokens?: number } | undefined;

  const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({
    type: 'chat.completion.chunk' as const,
    data: {
      ...baseChunk,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage !== undefined ? { usage } : {})
    }
  });

  const emitDelta = function* (delta: Record<string, unknown>): Generator<ProviderStreamEvent> {
    if (!sentRole) {
      sentRole = true;
      yield chunk({ role: 'assistant', content: '' });
    }
    yield chunk(delta);
  };

  const handleFrame = function* (frame: MinimaxStreamFrame): Generator<ProviderStreamEvent> {
    const chunkFrame = frame.agent_message_chunk;
    if (chunkFrame) {
      if (typeof chunkFrame.thinking_content === 'string' && chunkFrame.thinking_content.length > 0) {
        yield* emitDelta({ reasoning_content: chunkFrame.thinking_content });
      }
      if (typeof chunkFrame.msg_content === 'string' && chunkFrame.msg_content.length > 0) {
        yield* emitDelta({ content: chunkFrame.msg_content });
      }
      if (chunkFrame.finish === true && typeof chunkFrame.finish_reason === 'string') {
        finishReason = chunkFrame.finish_reason;
      }
      return;
    }
    const message = frame.agent_message;
    if (message?.role === 'assistant') {
      // Final restatement: the only trustworthy usage source, and the
      // carrier of in-stream errors. Chunk text already streamed the
      // content — never re-emit it (that would double the answer).
      if (message.usage) {
        const input = message.usage.input_tokens ?? 0;
        const cached = (message.usage.cache_read ?? 0) + (message.usage.cache_write ?? 0);
        lastUsage = {
          prompt_tokens: input + cached,
          completion_tokens: message.usage.output_tokens ?? 0
        };
      }
      if (typeof message.finish_reason === 'string') {
        finishReason = message.finish_reason;
      }
      const content = message.msg_content;
      if (typeof content === 'string' && content.trim().length > 0) {
        // Drift pinned live 2026-11-08: error restatements no longer carry
        // the historical `[Error]` prefix — the Token Plan 2067 wall arrives
        // bare ("42212:The Token Plan usage limit …") on a restatement whose
        // own finish_reason is "error". Any error-finish restatement is an
        // upstream failure surface; answers finish stop/normal and never
        // take this branch. The `[Error]` prefix stays accepted for
        // restatements that carry it without an error finish_reason.
        if (message.finish_reason === 'error' || /^\[Error\]/i.test(content.trim())) {
          throw classifyMinimaxInStreamError(content.trim());
        }
      }
    }
    // role:"user" frames echo our own prompt — dropped on purpose.
    // type:10 keep-alives, query_collapse_view and unknown frames ignored.
  };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  const flushFrame = function* (): Generator<ProviderStreamEvent> {
    if (dataLines.length === 0) {
      return;
    }
    const joined = dataLines.join('\n');
    dataLines = [];
    let frame: MinimaxStreamFrame;
    try {
      frame = JSON.parse(joined) as MinimaxStreamFrame;
    } catch {
      return; // keep-alive or partial noise — not a JSON frame
    }
    yield* handleFrame(frame);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') {
        yield* flushFrame();
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
      }
    }
  }
  buffer += decoder.decode();
  for (const line of buffer.split('\n')) {
    if (line.trim() === '') {
      yield* flushFrame();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
  }
  yield* flushFrame();

  if (finishReason === 'error') {
    throw new Error(
      'MiniMax Agent ended the turn with an in-stream error before any message text was readable.'
    );
  }
  if (!sentRole) {
    yield chunk({ role: 'assistant', content: '' });
  }
  yield chunk({}, finishReason && finishReason !== 'error' ? finishReason : 'stop', lastUsage);
}

/** Classifies in-stream `[Error] …` assistant restatements (HTTP 200). */
export function classifyMinimaxInStreamError(content: string): Error {
  if (/invalid reasoning_effort|invalid model|model.*not.*(found|support)/i.test(content)) {
    return new Error(
      `MiniMax Agent rejected the model selection (${content.slice(0, 160)}). The connector serves ` +
        `(${Object.keys(MINIMAX_WEB_MODEL_SPECS).join(', ')}), pinned from the live config.`
    );
  }
  if (/rate.?limit|too many|频繁|稍后再试|cooldown/i.test(content)) {
    return new MinimaxWebRateLimitError();
  }
  if (/credit|余额|权限|会员|订阅|升级|tier|subscription|quota/i.test(content)) {
    return new MinimaxWebTierError(content.slice(0, 160));
  }
  return new Error(`MiniMax Agent web stream failed: ${content.slice(0, 200)}`);
}

/** Retry-After arrives as delay seconds or an HTTP-date. */
export function parseMinimaxRetryAfterSeconds(
  value: string | null,
  now: () => number = Date.now
): number | undefined {
  if (!value) {
    return undefined;
  }
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber >= 0) {
    return asNumber;
  }
  const date = Date.parse(value);
  if (!Number.isNaN(date)) {
    return Math.max(0, (date - now()) / 1000);
  }
  return undefined;
}

/**
 * Derives the SSE host the way the site does: swap the leading `agent.`
 * host prefix for `agent-stream.` on the same domain. Returns undefined
 * for non-agent hosts (the default stream base is used then).
 */
export function deriveMinimaxWebStreamBaseUrl(baseUrl: string): string | undefined {
  try {
    const parsed = new URL(baseUrl);
    if (!parsed.hostname.startsWith('agent.')) {
      return undefined;
    }
    return `${parsed.protocol}//agent-stream.${parsed.hostname.slice('agent.'.length)}`;
  } catch {
    return undefined;
  }
}

/**
 * Maps an OpenAI WxH size onto the generate_image tool's
 * {aspect_ratio, resolution} steering (captured live 2026-10-12, roadmap
 * spec #16). The tool has NO 3:2/2:3 enum — a ratio must match one of the
 * 6 enums within ~2% relative tolerance (1536x1024 is honestly unmappable),
 * and the resolution snaps from the long side: <2048 → 1K, <4096 → 2K,
 * else 4K. Verified live anchors: 1024x1024 → 1:1 1K (came back 1024×1024),
 * 2752x1536 → 16:9 2K (came back 2752×1536), 2400x1792 → 4:3 2K (came back
 * 2400×1792). Returns undefined when the ratio matches no enum.
 */
export function mapMinimaxWebImageSize(
  size: string
): { aspect: string; resolution: '1K' | '2K' | '4K' } | undefined {
  const match = /^(\d+)x(\d+)$/i.exec(size.trim());
  if (!match) {
    return undefined;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0) || !(height > 0)) {
    return undefined;
  }
  const ratio = width / height;
  const aspect = MINIMAX_WEB_IMAGE_ASPECTS.find((candidate) => {
    const [enumWidth, enumHeight] = candidate.split(':');
    const target = Number(enumWidth) / Number(enumHeight);
    return Math.abs(ratio - target) / target <= 0.02;
  });
  if (!aspect) {
    return undefined;
  }
  const longSide = Math.max(width, height);
  const resolution = longSide < 2048 ? '1K' : longSide < 4096 ? '2K' : '4K';
  return { aspect, resolution };
}

/**
 * The steering preamble (capture-shaped, both forms live-verified
 * 2026-10-12 — the agent REWRITES prompts, so count/aspect/resolution must
 * be explicit to stay deterministic):
 *   n=1: `Generate one image: <prompt>. Use aspect ratio <a> and resolution <r>.`
 *   n>1: `Generate <n> different images of the following: <prompt>. Use aspect
 *         ratio <a> and resolution <r> for every image.`
 * (live: "Generate two different images" → one batched tool call, 2/2 images;
 * "Use 16:9" → 2752×1536; "1:1 + 1K" → 1024×1024.)
 */
export function createMinimaxWebImagePrompt(options: {
  prompt: string;
  count: number;
  aspect: string;
  resolution: string;
}): string {
  if (options.count > 1) {
    return (
      `Generate ${options.count} different images of the following: ${options.prompt}. ` +
      `Use aspect ratio ${options.aspect} and resolution ${options.resolution} for every image.`
    );
  }
  return (
    `Generate one image: ${options.prompt}. ` +
    `Use aspect ratio ${options.aspect} and resolution ${options.resolution}.`
  );
}

/**
 * The edit steering preamble (capture-shaped from the 2026-10-26 i2i rounds,
 * roadmap spec #16's edit section): the reference URLs ride the prompt as the
 * generate_image tool's input_urls parameter, count/aspect/resolution steer
 * like generation, and the bridge clause covers the one live-pinned failure
 * mode — the tool's service reads MiniMax-internal URLs directly but ARBITRARY
 * external URLs fail per-request ("input_urls could not be read or decoded"),
 * at which point the agent downloads the file, re-uploads it via
 * `mcode-tools upload-temp-url`, and retries with the returned temp_url
 * (observed recovering autonomously; the clause makes it deterministic).
 */
export function createMinimaxWebImageEditPrompt(options: {
  prompt: string;
  count: number;
  urls: string[];
  aspect: string;
  resolution: string;
  /** Appended when any reference is NOT a MiniMax-internal OSS URL. */
  bridgeClause?: boolean;
}): string {
  const urlList = options.urls.join(', ');
  const both =
    options.urls.length > 1
      ? ` (all ${options.urls.length} URLs, in order, as the entries of the generate_image tool's input_urls parameter)`
      : " (as the generate_image tool's input_urls parameter)";
  const countClause =
    options.count > 1
      ? `Generate ${options.count} different edited versions of the reference image. Use aspect ratio ${options.aspect} and resolution ${options.resolution} for every image.`
      : `Generate exactly one edited image. Use aspect ratio ${options.aspect} and resolution ${options.resolution}.`;
  const bridge =
    options.bridgeClause === true
      ? ' If the tool reports that input_urls could not be read or decoded, download the reference image(s) from the given URL(s) into your workspace, run mcode-tools upload-temp-url on each downloaded file, and retry with the returned temp_url value(s).'
      : '';
  return (
    `Edit the reference image${options.urls.length > 1 ? 's' : ''} at ${urlList}: ${options.prompt}. ` +
    `Use ${options.urls.length > 1 ? 'those images' : 'that image'} as the edit input${both} and keep the subject recognizable. ` +
    countClause +
    bridge
  );
}

/**
 * Whether a reference URL is MiniMax-internal OSS — the one host family the
 * generate_image service reads directly from input_urls (live-pinned: Mavis
 * pre-signed URLs pass through verbatim; everything else needs the agent's
 * upload-temp_url bridge).
 */
export function isMinimaxWebInternalImageUrl(url: string): boolean {
  return /^https:\/\/matrix-internal\.oss[a-z0-9-]*\.aliyuncs\.com\//.test(url.trim());
}

/** Level-2 bash-tool envelope wrapped around every tool result string. */
interface MinimaxToolResultEnvelope {
  content?: Array<{ type?: string; text?: string }>;
}

/** Level-3 generate_image batch result — node_id is the stable seam. */
interface MinimaxGenerateImageResult {
  success_items?: Array<{ node_id?: string; file_name?: string }>;
}

/**
 * Walks an agent-stream SSE body the way parseMinimaxWebStream does
 * (`data:` lines accumulated across a blank-line flush, frames dispatched
 * by payload keys) and hands each JSON frame to the visitor. Keep-alives
 * and partial noise are skipped.
 */
function walkMinimaxWebSseFrames(
  sseText: string,
  visit: (frame: MinimaxStreamFrame) => void
): void {
  let dataLines: string[] = [];
  const flushFrame = (): void => {
    if (dataLines.length === 0) {
      return;
    }
    const joined = dataLines.join('\n');
    dataLines = [];
    try {
      visit(JSON.parse(joined) as MinimaxStreamFrame);
    } catch {
      return; // keep-alive or partial noise — not a JSON frame
    }
  };
  for (const line of sseText.split('\n')) {
    if (line.trim() === '') {
      flushFrame();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
  }
  flushFrame();
}

/**
 * Scans a full agent-stream SSE body for generate_image success_items node
 * ids (captured live 2026-10-12, roadmap spec #16). The result frames carry
 * `tool_calls[].tool_call_result_data` — a JSON STRING with three parse
 * levels: SSE frame → bash envelope `{"content":[{"type":"text","text":…}]}` →
 * tool JSON `{"code":0,…,"success_items":[{"node_id":"…"}]}` (only level-3
 * objects with a success_items array matter; frames REPEAT — streaming chunk
 * + final restatement — so ids dedup by node_id, first-seen order). A regex
 * fallback over the raw string covers parse-shape drift (the agent sometimes
 * wraps args in files, but results keep this shape).
 */
export function extractMinimaxWebImageNodeIds(sseText: string): string[] {
  const nodeIds: string[] = [];
  const seen = new Set<string>();
  const record = (nodeId: string): void => {
    if (nodeId.length > 0 && !seen.has(nodeId)) {
      seen.add(nodeId);
      nodeIds.push(nodeId);
    }
  };
  const scanToolResult = (raw: string): void => {
    try {
      // Level 2: the bash-tool envelope, then level 3: the tool JSON.
      const envelope = JSON.parse(raw) as MinimaxToolResultEnvelope;
      const inner = envelope.content?.[0]?.text;
      if (typeof inner === 'string') {
        const result = JSON.parse(inner) as MinimaxGenerateImageResult;
        if (Array.isArray(result.success_items)) {
          for (const item of result.success_items) {
            if (item && typeof item.node_id === 'string') {
              record(item.node_id);
            }
          }
        }
      }
    } catch {
      // Parse-shape drift — the regex fallback below still covers it.
    }
    for (const match of raw.matchAll(/"node_id"\s*:\s*"(\d{13,})"/g)) {
      if (match[1]) {
        record(match[1]);
      }
    }
  };
  walkMinimaxWebSseFrames(sseText, (frame) => {
    for (const holder of [frame.agent_message_chunk, frame.agent_message]) {
      for (const toolCall of holder?.tool_calls ?? []) {
        if (typeof toolCall?.tool_call_result_data === 'string') {
          scanToolResult(toolCall.tool_call_result_data);
        }
      }
    }
  });
  return nodeIds;
}

/**
 * Finds the final assistant restatement's msg_content in an SSE body
 * (role:'assistant', non-empty msg_content, finish_reason:'stop') — the
 * honest carrier of what the agent did when a turn produced no image.
 */
function findMinimaxWebFinalAssistantContent(sseText: string): string | undefined {
  let content: string | undefined;
  walkMinimaxWebSseFrames(sseText, (frame) => {
    const message = frame.agent_message;
    if (
      message?.role === 'assistant' &&
      typeof message.msg_content === 'string' &&
      message.msg_content.length > 0 &&
      message.finish_reason === 'stop'
    ) {
      content = message.msg_content;
    }
  });
  return content;
}

export class MinimaxWebProvider implements ProviderAdapter {
  readonly id = MINIMAX_WEB_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly streamBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly onTokenRefreshed: ((session: MinimaxWebSession) => void) | undefined;

  /** Live bootstrap caches, keyed by the credential paste. */
  private readonly sessions = new Map<string, MinimaxWebSession>();
  private agentCache = new Map<string, string>();

  constructor(options: MinimaxWebProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? MINIMAX_WEB_DEFAULT_BASE_URL).replace(/\/$/, '');
    // The SSE host is the site's own agent.→agent-stream. host swap on the
    // SAME domain (MINIMAX_WEB_BASE_URL=intl/CN switch moves both hosts).
    const derivedStreamBase = deriveMinimaxWebStreamBaseUrl(this.baseUrl);
    this.streamBaseUrl = (
      options.streamBaseUrl ?? derivedStreamBase ?? MINIMAX_WEB_DEFAULT_STREAM_BASE_URL
    ).replace(/\/$/, '');
    this.fetchFn = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.onTokenRefreshed = options.onTokenRefreshed;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    let content = '';
    let reasoning = '';
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;
    const id = `chatcmpl-${crypto.randomUUID()}`;

    for await (const event of this.streamChatCompletion(request)) {
      if (event.type !== 'chat.completion.chunk') {
        continue;
      }
      const chunk = event.data as {
        choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
      }
      if (delta?.reasoning_content) {
        reasoning += delta.reasoning_content;
      }
      if (chunk.usage) {
        usage = {
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens
        };
      }
    }

    return {
      id,
      model: request.model,
      content: content.length > 0 ? content : reasoning,
      ...(usage ? { usage } : {})
    };
  }

  async *streamChatCompletion(
    request: ProviderChatCompletionRequest
  ): AsyncIterable<ProviderStreamEvent> {
    const credential = assertMinimaxWebCredential(request.credential);
    const session = this.resolveSession(credential.value);
    if (!MINIMAX_WEB_MODEL_SPECS[request.providerModel]) {
      throw new Error(
        `Unknown MiniMax Agent web model "${request.providerModel}". The connector serves ` +
          `(${Object.keys(MINIMAX_WEB_MODEL_SPECS).join(', ')}), pinned from the live config.`
      );
    }

    const prompt = flattenMinimaxMessages(flattenChatMessagesForTextProviders(request.messages));

    // One honest retry per turn: the JWT pair rotates via
    // /v1/api/user/renewal; a 401 anywhere (agent list, session create,
    // message POST) triggers one renewal + write-back before the honest
    // re-login error.
    for (let attempt = 0; ; attempt += 1) {
      const agentId = await this.withRenewalRetry(session, attempt, () =>
        this.resolveAgentId(session)
      );
      const sessionId = await this.withRenewalRetry(session, attempt, () =>
        this.createSession(session, agentId, request.providerModel)
      );

      // Every gateway turn creates a chat in the account's history;
      // delete it best-effort once the turn is over (live-verified
      // DELETE /minimax-cloud/api/v1/session/{id} → {"success":true}).
      // The guard covers the WHOLE turn — cleanup fires on success, on
      // mid-stream errors, AND on pre-stream exits (401-renewal retry,
      // 429, non-ok, missing body) so a failed turn never orphans a chat.
      try {
        const messageBody = createMinimaxWebMessageBody({
          content: prompt,
          model: request.providerModel,
          turnId: crypto.randomUUID()
        });
        const bodyString = JSON.stringify(messageBody);
        const response = await this.fetchStream(
          session,
          `${MINIMAX_WEB_SESSION_PREFIX}${sessionId}${MINIMAX_WEB_MESSAGE_SUFFIX}`,
          bodyString
        );
        if (response.status === 401 && attempt === 0) {
          await this.renewSession(session);
          continue;
        }
        if (response.status === 429) {
          const retryAfter = parseMinimaxRetryAfterSeconds(
            response.headers.get('retry-after'),
            this.now
          );
          throw new MinimaxWebRateLimitError(retryAfter, this.now);
        }
        if (!response.ok) {
          throw await classifyHttpFailure(response);
        }
        const stream = response.body as ReadableStream<Uint8Array> | null;
        if (!stream) {
          throw new Error('MiniMax Agent returned no stream body');
        }
        yield* parseMinimaxWebStream(stream, { model: request.model, now: this.now });
        return;
      } finally {
        void this.deleteSession(session, sessionId);
      }
    }
  }

  async listModels(request: ProviderModelListRequest): Promise<string[]> {
    if (!request.credential) {
      return [];
    }
    return Object.keys(MINIMAX_WEB_MODEL_SPECS);
  }

  /**
   * Image generation on the ordinary chat SSE (captured live 2026-10-12,
   * roadmap spec #16): the composer's "Image Generation" button is
   * COSMETIC — the message POST is byte-identical to a chat turn, and the
   * image comes from an agentic tool loop (the chat model infers image
   * intent from the prompt text and calls the runtime-level
   * `connector__matrix__generate_image` tool in its remote workspace).
   * The tool-result frames inside the same SSE stream carry
   * success_items[].node_id; a signed drive API resolves each node_id to a
   * pre-signed PUBLIC Aliyun OSS URL (plain fetch, no auth, ~2 h expiry —
   * same caveat as the other OSS rounds), so BOTH response formats are
   * real — b64 from the byte fetch, url passthrough. One turn batches n
   * via prompt steering (capped; the agent decides the batch, live 2/2);
   * the count/aspect/resolution ride the preamble because the agent
   * REWRITES prompts. Generation renders carry a baked
   * "Generated by MiniMax AI" watermark (no format knob — output_format
   * refused honestly; the container itself is upstream-decided per render,
   * JPEG and PNG both live-observed 2026-10-26), and quality has no upstream
   * knob either. A turn without
   * node ids (agent chatted/refused) and a short count are honest errors —
   * partials are never padded.
   */
  async imageGeneration(request: ProviderImageGenerationRequest): Promise<OpenAIImagesResponse> {
    // Guard 1: same credential requirements as chat.
    const credential = assertMinimaxWebCredential(request.credential);

    // The aggregator's prefix fallback resolves any minimax-web/<id> to
    // this provider, so an un-curated id must die here — silently
    // generating on a bogus id would alias the model (the gemini-web
    // precedent). image-01 is OUR OWN naming: the upstream image model id
    // is connector-hidden (never on the wire; roadmap spec #16).
    if (request.providerModel !== MINIMAX_WEB_IMAGE_MODEL) {
      throw new InvalidRequestError(
        `Unknown model "${request.providerModel}" for MiniMax web image generation — the only ` +
          `image model is minimax-web/${MINIMAX_WEB_IMAGE_MODEL} (the upstream image model id ` +
          'is connector-hidden — it never appears on the wire; image-01 is our own naming ' +
          'aligned with the PAYG image-01 family) — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    // quality: ANY value is refused — the tool exposes no quality knob.
    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `Invalid quality "${request.quality}" for MiniMax web image generation — upstream has ` +
          'no quality knob — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    // output_format is refused: upstream always serves JPEG (with a baked
    // "Generated by MiniMax AI" watermark) and there is no re-encode lane.
    if (request.outputFormat !== undefined) {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for MiniMax web image generation — ` +
          'upstream decides the container per render (JPEG and PNG both live-observed 2026-10-26) ' +
          'and there is no format knob — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    // n is served by ONE agentic turn that batches the count via prompt
    // steering (~25–50 s per turn — 25 s one 1K image, ~50 s a 2×2K batch).
    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > MINIMAX_WEB_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for MiniMax web image generation — one agentic turn batches ` +
          `the count, ~25-50 s per turn, 1-${MINIMAX_WEB_IMAGE_MAX_N} — see ` +
          'docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    // size snaps to the tool's aspect_ratio enum + the resolution ladder;
    // omitted → 1:1 1K (the deterministic default). A ratio with no enum
    // (3:2/2:3 — e.g. 1536x1024) is honestly unmappable.
    const steering = request.size === undefined
      ? { aspect: '1:1', resolution: '1K' as const }
      : mapMinimaxWebImageSize(request.size);
    if (!steering) {
      throw new InvalidRequestError(
        `Invalid size "${request.size}" for MiniMax web image generation — the width/height ` +
          `ratio must match one of ${MINIMAX_WEB_IMAGE_ASPECTS.join(', ')} within ~2% (the ` +
          'tool has no 3:2/2:3 enum), and the resolution snaps from the long side: ' +
          '<2048 → 1K, <4096 → 2K, else 4K — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    const session = this.resolveSession(credential.value);
    const prompt = createMinimaxWebImagePrompt({
      prompt: request.prompt,
      count,
      aspect: steering.aspect,
      resolution: steering.resolution
    });

    return this.runImageTurn(session, prompt, count, request.responseFormat);
  }

  /**
   * Identity-preserving image editing on the SAME agentic tool loop
   * (edit-campaign E7, live-pinned 2026-10-26): the reference URLs ride the
   * steering preamble as the generate_image tool's input_urls parameter
   * (string array, NO upstream count cap — 2 refs live-proven). The tool's
   * service reads MiniMax-internal OSS URLs directly; arbitrary external
   * URLs fail per-request ("input_urls could not be read or decoded") and
   * the agent bridges them (download → mcode-tools upload-temp_url → retry),
   * so the preamble carries the bridge clause for non-internal references.
   * Everything else follows generation semantics: size → aspect+resolution
   * steering (live-pinned: a 16:9 steer on a 1:1 reference came back
   * 1376×768), n → prompt steering, the container is upstream-decided per
   * render (JPEG and PNG both live-observed; no knob) — and, unlike t2i,
   * edit renders came back WITHOUT the baked watermark (2/2 vision checks).
   * References must be public http(s) URLs: the gateway holds no upload
   * lane (upload-temp-url is the agent's runtime CLI) and a prompt-carried
   * data-URL would demand the model emit ~150k tokens of tool args against
   * the ~20k free window — b64 is refused honestly.
   */
  async imageEdit(request: ProviderImageEditRequest): Promise<OpenAIImagesResponse> {
    const credential = assertMinimaxWebCredential(request.credential);

    if (request.providerModel !== MINIMAX_WEB_IMAGE_MODEL) {
      throw new InvalidRequestError(
        `Unknown model "${request.providerModel}" for MiniMax web image editing — the only ` +
          `image model is minimax-web/${MINIMAX_WEB_IMAGE_MODEL} (the upstream image model id ` +
          'is connector-hidden — it never appears on the wire; image-01 is our own naming ' +
          'aligned with the PAYG image-01 family) — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    if (request.quality !== undefined) {
      throw new InvalidRequestError(
        `Invalid quality "${request.quality}" for MiniMax web image editing — upstream has no ` +
          'quality knob — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    if (request.outputFormat !== undefined) {
      throw new InvalidRequestError(
        `Invalid output_format "${request.outputFormat}" for MiniMax web image editing — ` +
          'upstream decides the container per render (JPEG and PNG both live-observed 2026-10-26) ' +
          'and there is no format knob — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    if (request.mask !== undefined) {
      throw new InvalidRequestError(
        'MiniMax web image editing does not support the "mask" parameter — edits are ' +
          'identity-preserving input_urls i2i: the reference subject is kept while the prompt ' +
          're-imagines the scene, and upstream has no region mask. See ' +
          'docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    const count = request.n ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > MINIMAX_WEB_IMAGE_MAX_N) {
      throw new InvalidRequestError(
        `Invalid n ${request.n} for MiniMax web image editing — one agentic turn batches ` +
          `the count, ~60-80 s per turn, 1-${MINIMAX_WEB_IMAGE_MAX_N} — see ` +
          'docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    const steering = request.size === undefined
      ? { aspect: '1:1', resolution: '1K' as const }
      : mapMinimaxWebImageSize(request.size);
    if (!steering) {
      throw new InvalidRequestError(
        `Invalid size "${request.size}" for MiniMax web image editing — the width/height ` +
          `ratio must match one of ${MINIMAX_WEB_IMAGE_ASPECTS.join(', ')} within ~2% (the ` +
          'tool has no 3:2/2:3 enum), and the resolution snaps from the long side: ' +
          '<2048 → 1K, <4096 → 2K, else 4K — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }

    // References: public http(s) URLs only, one per input_urls entry. No
    // upstream cap exists (string[] schema, 2 live-proven); beyond 4 the
    // agent turn gets slow and flaky — the same guard as n.
    const references = typeof request.image === 'string' ? [request.image] : request.image;
    if (references.length === 0) {
      throw new InvalidRequestError(
        'MiniMax web image editing needs at least one image reference — "image" was empty. ' +
          'Pass public http(s):// URL(s) (multiple references are supported); the connector ' +
          'has no upload lane for base64 data, so raw base64 and data: URLs are refused — ' +
          'see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }
    if (references.length > MINIMAX_WEB_IMAGE_MAX_EDIT_REFS) {
      throw new InvalidRequestError(
        `Too many image references for MiniMax web image editing — ${references.length} ` +
          `provided, at most ${MINIMAX_WEB_IMAGE_MAX_EDIT_REFS} accepted (upstream declares ` +
          'no count cap and 2 are live-proven, but longer reference lists make the agentic ' +
          'turn slow and flaky) — see docs/MINIMAX-WEB-GUIDE.md.'
      );
    }
    const invalidReferences = references.filter(
      (reference) => !/^https?:\/\//i.test(reference.trim())
    );
    if (invalidReferences.length > 0) {
      throw new InvalidRequestError(
        'MiniMax web image editing accepts public http(s):// URL references only — got ' +
          `${invalidReferences.length} base64/data: entr${invalidReferences.length === 1 ? 'y' : 'ies'}. ` +
          'The edit rides an agentic tool whose input_urls parameter is URL-driven; the ' +
          'connector has no upload lane for raw bytes (a prompt-carried data-URL would need ' +
          '~150k tokens of model-emitted tool args against the free tier\'s ~20k window). ' +
          'Host the reference where it is publicly fetchable and pass its URL — see ' +
          'docs/MINIMAX-WEB-GUIDE.md.'
      );
    }
    const urls = references.map((reference) => reference.trim());

    const session = this.resolveSession(credential.value);
    const prompt = createMinimaxWebImageEditPrompt({
      prompt: request.prompt,
      count,
      urls,
      aspect: steering.aspect,
      resolution: steering.resolution,
      bridgeClause: urls.some((url) => !isMinimaxWebInternalImageUrl(url))
    });

    return this.runImageTurn(session, prompt, count, request.responseFormat);
  }

  /**
   * The shared agentic image turn behind imageGeneration and imageEdit: one
   * steering-preamble message POST on the chat SSE, node-id extraction from
   * the tool-result frames, drive-URL resolution per node, and the response
   * formats (b64 byte fetch / pre-signed url passthrough).
   */
  private async runImageTurn(
    session: MinimaxWebSession,
    prompt: string,
    count: number,
    responseFormat: 'url' | 'b64_json' | undefined
  ): Promise<OpenAIImagesResponse> {
    // One honest retry per turn — the same shape as streamChatCompletion:
    // the JWT pair rotates via /v1/api/user/renewal, and a 401 anywhere
    // (agent list, session create, message POST) triggers one renewal +
    // write-back before the honest re-login error. The SSE body is read to
    // the END — the stream close IS the turn boundary.
    for (let attempt = 0; ; attempt += 1) {
      const agentId = await this.withRenewalRetry(session, attempt, () =>
        this.resolveAgentId(session)
      );
      const sessionId = await this.withRenewalRetry(session, attempt, () =>
        this.createSession(session, agentId, MINIMAX_WEB_IMAGE_CHAT_MODEL)
      );

      // Whole-turn guard — cleanup fires on success, on short counts, AND
      // on pre-stream exits (401-renewal retry, 429, non-ok) so a failed
      // turn never orphans a chat.
      try {
        const messageBody = createMinimaxWebMessageBody({
          content: prompt,
          model: MINIMAX_WEB_IMAGE_CHAT_MODEL,
          turnId: crypto.randomUUID()
        });
        const response = await this.fetchStream(
          session,
          `${MINIMAX_WEB_SESSION_PREFIX}${sessionId}${MINIMAX_WEB_MESSAGE_SUFFIX}`,
          JSON.stringify(messageBody)
        );
        if (response.status === 401 && attempt === 0) {
          await this.renewSession(session);
          continue;
        }
        if (response.status === 429) {
          throw new MinimaxWebRateLimitError(
            parseMinimaxRetryAfterSeconds(response.headers.get('retry-after'), this.now),
            this.now
          );
        }
        if (!response.ok) {
          throw await classifyHttpFailure(response);
        }
        const text = await response.text();

        const nodeIds = extractMinimaxWebImageNodeIds(text);
        if (nodeIds.length === 0) {
          // The agent chatted or refused — the final assistant restatement
          // is the honest "why".
          const finalContent = findMinimaxWebFinalAssistantContent(text);
          throw new Error(
            finalContent
              ? `MiniMax Agent completed the turn without generating an image: ${finalContent.slice(0, 160)}`
              : 'MiniMax Agent completed the turn without generating an image (the turn ' +
                'carried no assistant restatement).'
          );
        }
        if (nodeIds.length < count) {
          throw new Error(
            `MiniMax Agent generated ${nodeIds.length} of the ${count} requested images ` +
              '(node ids: ' +
              `${nodeIds.join(', ')}) — the agent under-delivered; retry the request.`
          );
        }

        // Drive URL lane (the UI's own resolution path, cloud-family signed
        // GET) — each node_id → a pre-signed PUBLIC Aliyun OSS URL.
        const urls: string[] = [];
        for (const nodeId of nodeIds.slice(0, count)) {
          const payload = await this.fetchJson<{ download_url?: string }>(
            session,
            'cloud',
            'GET',
            `${MINIMAX_WEB_DRIVE_FILE_PATH}${nodeId}/download-url`,
            undefined
          );
          if (!payload.download_url) {
            throw new Error(
              `MiniMax Agent drive API returned no download_url for node ${nodeId} ` +
                `(${JSON.stringify(payload).slice(0, 160)}).`
            );
          }
          urls.push(payload.download_url);
        }

        const data: OpenAIImageData[] = [];
        for (const url of urls) {
          if (responseFormat === 'url') {
            // The pre-signed URL verbatim (~2 h expiry, like the other OSS
            // rounds).
            data.push({ url });
            continue;
          }
          // The OSS URL is PUBLIC — a plain fetch with NO auth headers and
          // NO cookies returns the bytes (live-verified 200 image/jpeg,
          // ~100 KB–1 MB with Exif).
          const image = await this.fetchFn(url);
          if (!image.ok) {
            throw new Error(
              `MiniMax web image download failed (HTTP ${image.status}): ${url.slice(0, 120)}`
            );
          }
          data.push({ b64_json: Buffer.from(await image.arrayBuffer()).toString('base64') });
        }

        return { created: Math.floor(this.now() / 1000), data };
      } finally {
        void this.deleteSession(session, sessionId);
      }
    }
  }

  /** Runs a pre-stream call, renewing once on an expired-session 401. */
  private async withRenewalRetry<T>(
    session: MinimaxWebSession,
    attempt: number,
    call: () => Promise<T>
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof MinimaxWebSessionExpiredError && attempt === 0) {
        await this.renewSession(session);
        return await call();
      }
      throw error;
    }
  }

  /** Creates a fresh upstream chat session for one gateway turn. */
  private async createSession(
    session: MinimaxWebSession,
    agentId: string,
    model: string
  ): Promise<string> {
    const payload = await this.fetchJson<{
      session_id?: string;
      base_resp?: { status_code?: number; status_msg?: string };
    }>(
      session,
      'cloud',
      'POST',
      `${MINIMAX_WEB_SESSION_CREATE_PREFIX}${agentId}${MINIMAX_WEB_SESSION_CREATE_SUFFIX}`,
      JSON.stringify({ model: buildMinimaxWebModelObject(model) })
    );
    if (!payload.session_id) {
      throw new Error(
        `MiniMax Agent did not create a chat session (${JSON.stringify(payload).slice(0, 160)}).`
      );
    }
    return payload.session_id;
  }

  /** Best-effort chat cleanup; failures are swallowed on purpose. */
  private async deleteSession(session: MinimaxWebSession, sessionId: string): Promise<void> {
    try {
      await this.fetchJson(
        session,
        'cloud',
        'DELETE',
        `${MINIMAX_WEB_SESSION_PREFIX}${sessionId}`,
        undefined
      );
    } catch {
      // A leftover chat is cosmetic; the account history keeps one extra
      // throwaway conversation.
    }
  }

  /** Parses (and caches) the credential blob for a raw credential value. */
  private resolveSession(raw: string): MinimaxWebSession {
    const cached = this.sessions.get(raw);
    if (cached) {
      return cached;
    }
    const session = parseMinimaxWebCredentialValue(raw);
    this.sessions.set(raw, session);
    return session;
  }

  /**
   * Discovers the account's first agent id (the UI's new-chat default —
   * live-verified: the capture's session create used exactly this one).
   * The id sits in the misleadingly named `name` field of the agent list.
   */
  private async resolveAgentId(session: MinimaxWebSession): Promise<string> {
    const cacheKey = session.queryToken ?? session.token;
    const cached = this.agentCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    await this.ensureIdentity(session);
    const payload = await this.fetchJson<{
      agents?: Array<{ name?: string | number }>;
    }>(session, 'cloud', 'GET', MINIMAX_WEB_AGENTS_PATH, undefined, {
      extraParams: [['limit', '20']]
    });
    const first = payload.agents?.find((agent) => agent.name !== undefined);
    if (!first) {
      throw new Error('MiniMax Agent returned no agent for this account.');
    }
    const agentId = String(first.name);
    this.agentCache.set(cacheKey, agentId);
    return agentId;
  }

  /**
   * Fills missing identity (user_id/queryToken/uuid/device_id) for bare
   * token pastes via the user-info bootstrap endpoint (user_id=0 is the
   * only value that endpoint accepts). Capture blobs skip this entirely.
   */
  private async ensureIdentity(session: MinimaxWebSession): Promise<void> {
    const fingerprint = (session.fingerprint ??= {});
    if (fingerprint.user_id && session.queryToken) {
      return;
    }
    const payload = await this.fetchJson<{
      data?: { userInfo?: { realUserID?: string } };
    }>(session, 'account', 'GET', MINIMAX_WEB_USER_INFO_PATH, undefined);
    const realUserId = payload.data?.userInfo?.realUserID;
    if (typeof realUserId === 'string' && realUserId.length > 0) {
      fingerprint.user_id = realUserId;
    }
    session.queryToken ??= session.token;
    fingerprint.uuid ??= generateMinimaxWebUuid();
    fingerprint.device_id ??= generateMinimaxWebDeviceId();
  }

  /**
   * Refreshes the rotating JWT pair via POST /v1/api/user/renewal and
   * writes the fresh session back through onTokenRefreshed. Both slots
   * converge on the returned token (live-verified the app does the same).
   */
  private async renewSession(session: MinimaxWebSession): Promise<void> {
    const payload = await this.fetchJson<{
      data?: { token?: string };
    }>(session, 'account', 'POST', MINIMAX_WEB_RENEWAL_PATH, undefined);
    const fresh = payload.data?.token;
    if (typeof fresh === 'string' && fresh.length > 20) {
      session.token = fresh;
      session.queryToken = fresh;
      session.capturedAt = new Date(this.now()).toISOString();
      this.onTokenRefreshed?.({ ...session });
    }
  }

  private buildHeaders(session: MinimaxWebSession): Record<string, string> {
    // Minimal header set live-verified 2026-10-05: sec-fetch/sec-ch-ua
    // headers and browser TLS are NOT required — plain node fetch passes
    // once the signature pair is correct.
    return {
      accept: '*/*',
      'content-type': 'application/json',
      'user-agent': session.userAgent ?? DEFAULT_USER_AGENT,
      origin: this.baseUrl,
      referer: `${this.baseUrl}/`
    };
  }

  private async fetchStream(
    session: MinimaxWebSession,
    path: string,
    bodyString: string
  ): Promise<Response> {
    const signed = signMinimaxWebRequest({
      origin: this.streamBaseUrl,
      path,
      method: 'POST',
      bodyString,
      headerToken: session.token,
      queryToken: session.queryToken ?? session.token,
      fingerprint: session.fingerprint,
      family: 'sse',
      now: this.now
    });
    return this.fetchFn(signed.url, {
      method: 'POST',
      headers: { ...this.buildHeaders(session), ...signed.headers },
      body: bodyString
    });
  }

  private async fetchJson<T>(
    session: MinimaxWebSession,
    family: 'cloud' | 'account',
    method: string,
    path: string,
    bodyString: string | undefined,
    options: { extraParams?: [string, string][] } = {}
  ): Promise<T> {
    const signed = signMinimaxWebRequest({
      origin: this.baseUrl,
      path,
      method,
      bodyString,
      headerToken: session.token,
      queryToken: session.queryToken ?? session.token,
      fingerprint: session.fingerprint,
      family,
      extraParams: options.extraParams,
      now: this.now
    });

    const response = await this.fetchFn(signed.url, {
      method,
      headers: { ...this.buildHeaders(session), ...signed.headers },
      ...(bodyString !== undefined ? { body: bodyString } : {})
    });

    if (!response.ok) {
      throw await classifyHttpFailure(response);
    }
    return (await response.json().catch(() => ({}))) as T;
  }
}

async function classifyHttpFailure(response: Response): Promise<Error> {
  const text = await response.text().catch(() => '');
  if (response.status === 400 && /invalid signature/i.test(text)) {
    return new MinimaxWebSignatureRejectedError(text.slice(0, 120));
  }
  if (response.status === 401) {
    // Empty-body 401 = identity (token/user_id) or egress-IP gate.
    return new MinimaxWebSessionExpiredError(text.slice(0, 120) || 'empty 401 body');
  }
  if (response.status === 429) {
    return new MinimaxWebRateLimitError(
      parseMinimaxRetryAfterSeconds(response.headers.get('retry-after'))
    );
  }
  return new Error(
    `MiniMax Agent answered HTTP ${response.status}: ${text.slice(0, 160)}`
  );
}

export function assertMinimaxWebCredential(
  credential: ProviderCredential | undefined
): ProviderCredential {
  if (!credential || !credential.value || credential.value.trim().length === 0) {
    throw new ProviderCredentialMissingError(
      'The minimax-web provider needs a MiniMax Agent session. Set MINIMAX_WEB_TOKEN ' +
        '(or run npm run auth:minimax-web) — see docs/MINIMAX-WEB-GUIDE.md.'
    );
  }
  return credential;
}
