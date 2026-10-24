import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChatgptWebBlockedError,
  ChatgptWebProvider,
  ChatgptWebRateLimitError,
  ChatgptWebSessionExpiredError,
  ChatgptWebTurnstileRequiredError,
  buildChatgptConversationMessages,
  generateChatgptProofToken,
  parseChatgptWebSession
} from './chatgpt-web-provider.js';
import { createHash } from 'node:crypto';

const SESSION = {
  sessionToken: 'sess-token-1',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) TestChrome/129.0.0.0',
  deviceId: 'device-1',
  puid: 'puid-1',
  cfClearance: 'cf-1',
  accountId: 'acct-1'
};

const chatgptCredential = {
  provider: 'chatgpt-web',
  type: 'api-key' as const,
  value: JSON.stringify(SESSION)
};

function makeJwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from('{"alg":"RS256"}').toString('base64url'),
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    'sig'
  ].join('.');
}

const ACCESS_TOKEN = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 });

/** SSE fixture in chatgpt.com's delta protocol (add/append/patch ops). */
const CHATGPT_SSE_FIXTURE = [
  'data: "v1"',
  '',
  'data: {"type":"resume_conversation_token","conversation_id":"conv-1"}',
  '',
  `data: {"p":"","o":"add","v":{"message":{"id":"m0","author":{"role":"user"},"content":{"content_type":"text","parts":["hi"]},"status":"finished_successfully","recipient":"all"}},"c":0}`,
  '',
  `data: {"p":"","o":"add","v":{"message":{"id":"m1","author":{"role":"assistant"},"content":{"content_type":"text","parts":[""]},"status":"in_progress","recipient":"all"}},"c":1}`,
  '',
  `data: {"p":"/message/content/parts/0","o":"append","v":"Hello"}`,
  '',
  `data: {"p":"/message/content/parts/0","o":"append","v":" world"}`,
  '',
  `data: {"p":"","o":"patch","v":[{"p":"/message/status","o":"replace","v":"finished_successfully"},{"p":"/message/end_turn","o":"replace","v":true}]}`,
  '',
  'data: {"type":"message_stream_complete","conversation_id":"conv-1"}',
  '',
  'data: [DONE]',
  '',
  ''
].join('\n');

/** Reasoning fixture: a thoughts message streams before the text message. */
const CHATGPT_REASONING_SSE_FIXTURE = [
  'data: "v1"',
  '',
  `data: {"p":"","o":"add","v":{"message":{"id":"m1","author":{"role":"assistant"},"content":{"content_type":"thoughts","parts":[""]},"status":"in_progress","recipient":"all"}},"c":1}`,
  '',
  `data: {"p":"/message/content/parts/0","o":"append","v":"Thinking."}`,
  '',
  `data: {"p":"/message/content/parts/0","o":"append","v":" Twice."}`,
  '',
  `data: {"p":"","o":"add","v":{"message":{"id":"m2","author":{"role":"assistant"},"content":{"content_type":"text","parts":[""]},"status":"in_progress","recipient":"all"}},"c":2}`,
  '',
  `data: {"p":"/message/content/parts/0","o":"append","v":"Answer"}`,
  '',
  `data: {"p":"/message/content/parts/0","o":"append","v":" done."}`,
  '',
  `data: {"p":"","o":"patch","v":[{"p":"/message/status","o":"replace","v":"finished_successfully"},{"p":"/message/end_turn","o":"replace","v":true}]}`,
  '',
  'data: {"type":"message_stream_complete","conversation_id":"conv-1"}',
  '',
  'data: [DONE]',
  '',
  ''
].join('\n');

/**
 * The "instant" experience (auto slug, fast convo): the whole assistant
 * message arrives as ONE bare {"v":{"message":…}} snapshot — no `o` field,
 * no append stream (live-pinned 2026-10-24 against gpt-6 via auto).
 */
const CHATGPT_INSTANT_SSE_FIXTURE = [
  'data: "v1"',
  '',
  `data: {"type":"resume_conversation_token","conversation_id":"conv-1"}`,
  '',
  `data: {"v":{"message":{"id":"m1","author":{"role":"system"},"content":{"content_type":"text","parts":[""]},"status":"finished_successfully","recipient":"all"}},"c":0}`,
  '',
  `data: {"v":{"message":{"id":"m2","author":{"role":"user"},"content":{"content_type":"text","parts":["Say hi in one word"]},"status":"finished_successfully","recipient":"all"}},"c":1}`,
  '',
  `data: {"type":"message_marker","conversation_id":"conv-1","message_id":"m3","marker":"final_channel_token","event":"first"}`,
  '',
  `data: {"v":{"message":{"id":"m3","author":{"role":"assistant"},"content":{"content_type":"text","parts":["Hi!"]},"status":"in_progress","recipient":"all","metadata":{"model_dil_v2":{"code":"DIL.render()"}}}},"c":2}`,
  '',
  `data: {"o":"patch","v":[{"p":"/message/status","o":"replace","v":"finished_successfully"},{"p":"/message/end_turn","o":"replace","v":true}]}`,
  '',
  `data: {"type":"message_marker","conversation_id":"conv-1","message_id":"m3","marker":"last_token","event":"last"}`,
  '',
  'data: {"type":"message_stream_complete","conversation_id":"conv-1"}',
  '',
  'data: [DONE]',
  '',
  ''
].join('\n');

interface FetchCall {
  url: string;
  init: RequestInit;
}

function createFetchRouter(responses: {
  session?: Response[];
  requirements?: Response[];
  conversation?: Response[];
  models?: Response;
}) {
  const calls: FetchCall[] = [];
  let sessionIndex = 0;
  let requirementsIndex = 0;
  let conversationIndex = 0;

  const fetchMock = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const href = String(url);
    calls.push({ url: href, init });

    if (href.endsWith('/api/auth/session')) {
      const list = responses.session ?? [];
      const response = list[Math.min(sessionIndex, list.length - 1)];
      sessionIndex += 1;
      return response;
    }

    if (href.includes('/backend-api/sentinel/chat-requirements')) {
      const list = responses.requirements ?? [];
      const response = list[Math.min(requirementsIndex, list.length - 1)];
      requirementsIndex += 1;
      return response;
    }

    if (href.endsWith('/backend-api/conversation')) {
      const list = responses.conversation ?? [];
      const response = list[Math.min(conversationIndex, list.length - 1)];
      conversationIndex += 1;
      return response;
    }

    if (href.includes('/backend-api/conversation/conv-1')) {
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (href.includes('/backend-api/models')) {
      return (
        responses.models ??
        new Response(JSON.stringify([{ slug: 'auto' }, { slug: 'gpt-5.5' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      );
    }

    throw new Error(`unexpected fetch: ${href}`);
  });

  return { fetchMock, calls };
}

function createSessionResponse(token = ACCESS_TOKEN): Response {
  return new Response(JSON.stringify({ accessToken: token, user: { email: 'a@b.c' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
}

function createRequirementsResponse(
  overrides: Record<string, unknown> = {}
): Response {
  return new Response(
    JSON.stringify({
      token: 'requirements-token-1',
      proofofwork: { required: 'no' },
      turnstile: { required: 'no' },
      ...overrides
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function createSseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  });
}

function findCall(calls: FetchCall[], fragment: string): FetchCall | undefined {
  return calls.find((call) => call.url.includes(fragment));
}

function headerValue(call: FetchCall | undefined, name: string): string {
  const headers = call?.init.headers as Record<string, string> | undefined;
  return headers?.[name] ?? '';
}

describe('parseChatgptWebSession', () => {
  it('parses the captured JSON blob', () => {
    const session = parseChatgptWebSession(JSON.stringify(SESSION));
    expect(session.sessionToken).toBe('sess-token-1');
    expect(session.userAgent).toBe(SESSION.userAgent);
    expect(session.deviceId).toBe('device-1');
    expect(session.puid).toBe('puid-1');
    expect(session.cfClearance).toBe('cf-1');
    expect(session.accountId).toBe('acct-1');
  });

  it('accepts a bare session token with a default user agent', () => {
    const session = parseChatgptWebSession('raw-cookie-value');
    expect(session.sessionToken).toBe('raw-cookie-value');
    expect(session.userAgent).toContain('Chrome/');
  });

  it('rejects invalid JSON and missing session tokens', () => {
    expect(() => parseChatgptWebSession('{nope')).toThrow(/CHATGPT_WEB_SESSION/);
    expect(() => parseChatgptWebSession(JSON.stringify({ userAgent: 'x' }))).toThrow(
      /sessionToken/
    );
  });
});

describe('buildChatgptConversationMessages', () => {
  it('folds the system prompt into the first user message', () => {
    const built = buildChatgptConversationMessages([
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'bye' }
    ]);

    expect(built.messages).toHaveLength(3);
    expect(built.messages[0].content).toEqual({
      content_type: 'text',
      parts: ['Be terse.\n\nhi']
    });
    expect(built.messages[0].author).toEqual({ role: 'user' });
    expect(built.messages[1].author).toEqual({ role: 'assistant' });
    expect(built.messages[2].author).toEqual({ role: 'user' });
  });

  it('creates one user turn for system-only requests and drops empties', () => {
    const built = buildChatgptConversationMessages([
      { role: 'system', content: 'Only rules.' },
      { role: 'user', content: '   ' }
    ]);

    expect(built.messages).toHaveLength(1);
    expect(built.messages[0].content).toEqual({
      content_type: 'text',
      parts: ['Only rules.']
    });
  });
});

describe('generateChatgptProofToken', () => {
  it('produces a config whose hash satisfies the difficulty prefix', () => {
    const base64 = generateChatgptProofToken({
      seed: '0.8177732299988604',
      difficulty: '0',
      userAgent: SESSION.userAgent,
      now: 1_700_000_000_000,
      random: () => 0
    });

    const digest = createHash('sha3-512')
      .update(Buffer.from('0.8177732299988604', 'utf8'))
      .update(Buffer.from(base64, 'ascii'))
      .digest('hex');
    expect(digest.slice(0, 1)).toBe('0');

    const config = JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as unknown[];
    expect(config).toHaveLength(13);
    expect(config[4]).toBe(SESSION.userAgent);
    expect(typeof config[10]).toBe('string');
  });

  it('keeps solving deterministic for identical inputs', () => {
    const options = {
      seed: '0.5',
      difficulty: '0f',
      userAgent: SESSION.userAgent,
      now: 42,
      random: () => 0.25
    };
    expect(generateChatgptProofToken(options)).toBe(generateChatgptProofToken(options));
  });
});

describe('ChatgptWebProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requires a session credential', async () => {
    const provider = new ChatgptWebProvider();
    await expect(
      provider.chatCompletion({ model: 'auto', providerModel: 'auto', messages: [] })
    ).rejects.toThrow(/CHATGPT_WEB_SESSION/);
  });

  it('works without a credential in browser-transport mode, with in-page-safe headers', async () => {
    const { fetchMock, calls } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(CHATGPT_SSE_FIXTURE)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      browserTransport: true,
      userAgent: 'AgentChrome/153',
      deviceId: 'agent-device-1',
      random: () => 0
    });

    const result = await provider.chatCompletion({
      model: 'auto',
      providerModel: 'auto',
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(result.content).toBe('Hello world');
    const conversation = findCall(calls, '/backend-api/conversation');
    const headers = conversation?.init.headers as Record<string, string>;
    expect(headers['user-agent']).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers['oai-device-id']).toBe('agent-device-1');
    expect(headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);

    const models = await provider.listModels({});
    expect(models).toEqual(['auto', 'gpt-5.5']);
  });

  it('exchanges the session cookie for a bearer access token', async () => {
    const { fetchMock, calls } = createFetchRouter({ session: [createSessionResponse()] });
    const provider = new ChatgptWebProvider({ fetch: fetchMock as unknown as typeof fetch });

    const models = await provider.listModels({ credential: chatgptCredential });

    expect(models).toEqual(['auto', 'gpt-5.5']);
    const sessionCall = findCall(calls, '/api/auth/session');
    expect(headerValue(sessionCall, 'cookie')).toContain('__Secure-next-auth.session-token=sess-token-1');
    expect(headerValue(sessionCall, 'cookie')).toContain('cf_clearance=cf-1');
    const modelsCall = findCall(calls, '/backend-api/models');
    expect(headerValue(modelsCall, 'authorization')).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(headerValue(modelsCall, 'oai-device-id')).toBe('device-1');
    expect(headerValue(modelsCall, 'chatgpt-account-id')).toBe('acct-1');
    expect(headerValue(modelsCall, 'user-agent')).toBe(SESSION.userAgent);
  });

  it('returns an empty model list without a credential', async () => {
    const provider = new ChatgptWebProvider();
    expect(await provider.listModels({})).toEqual([]);
  });

  it('suppresses model listings while the resident browser is cold', async () => {
    const fetchMock = vi.fn();
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      browserTransport: true,
      browserReady: () => false
    });
    expect(await provider.listModels({ credential: chatgptCredential })).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('collects a buffered completion with sentinel headers and hides the conversation', async () => {
    const { fetchMock, calls } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(CHATGPT_SSE_FIXTURE)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    const result = await provider.chatCompletion({
      model: 'chatgpt-web/auto',
      providerModel: 'auto',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(result.content).toBe('Hello world');

    const conversation = findCall(calls, '/backend-api/conversation');
    expect(headerValue(conversation, 'authorization')).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(headerValue(conversation, 'openai-sentinel-chat-requirements-token')).toBe(
      'requirements-token-1'
    );
    expect(headerValue(conversation, 'openai-sentinel-proof-token')).toMatch(/^gAAAAAC/);
    expect(headerValue(conversation, 'openai-sentinel-turnstile-token')).toBe('');
    expect(headerValue(conversation, 'cookie')).toContain('_puid=puid-1');

    const body = JSON.parse(String(conversation?.init.body)) as {
      model: string;
      messages: Array<{ author: { role: string }; content: { parts: string[] } }>;
      history_and_training_disabled: boolean;
      supported_encodings: string[];
      conversation_mode: { kind: string };
    };
    expect(body.model).toBe('auto');
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content.parts).toEqual(['hi']);
    expect(body.history_and_training_disabled).toBe(true);
    expect(body.supported_encodings).toEqual(['v1']);
    expect(body.conversation_mode).toEqual({ kind: 'primary_assistant' });

    const hide = calls.find(
      (call) => call.url.endsWith('/conversation/conv-1') && call.init.method === 'PATCH'
    );
    expect(hide).toBeDefined();
    expect(JSON.parse(String(hide?.init.body))).toEqual({ is_visible: false });
  });

  it('solves proof-of-work when chat-requirements demands it', async () => {
    const { fetchMock, calls } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [
        createRequirementsResponse({
          proofofwork: { required: 'yes', seed: 'seed-abc', difficulty: '0' }
        })
      ],
      conversation: [createSseResponse(CHATGPT_SSE_FIXTURE)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    await provider.chatCompletion({
      model: 'auto',
      providerModel: 'auto',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    const conversation = findCall(calls, '/backend-api/conversation');
    const proof = headerValue(conversation, 'openai-sentinel-proof-token');
    expect(proof).toMatch(/^gAAAAAB/);

    const base64 = proof.slice('gAAAAAB'.length);
    const digest = createHash('sha3-512')
      .update(Buffer.from('seed-abc', 'utf8'))
      .update(Buffer.from(base64, 'ascii'))
      .digest('hex');
    expect(digest.slice(0, 1)).toBe('0');
  });

  it('streams role, content deltas, and a final stop chunk', async () => {
    const { fetchMock } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(CHATGPT_SSE_FIXTURE)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    const events: Array<Record<string, unknown>> = [];
    for await (const event of provider.streamChatCompletion({
      model: 'auto',
      providerModel: 'auto',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'hi' }]
    })) {
      events.push(event.data as Record<string, unknown>);
    }

    const deltas = events.map((data) => data.choices[0].delta as Record<string, unknown>);
    const finishReasons = events.map((data) => data.choices[0].finish_reason);

    expect(deltas[0]).toEqual({ role: 'assistant', content: '' });
    expect(deltas[1]).toEqual({ content: 'Hello' });
    expect(deltas[2]).toEqual({ content: ' world' });
    expect(deltas[3]).toEqual({});
    expect(finishReasons[3]).toBe('stop');
  });

  it('decodes entity references, including ones split across fragments', async () => {
    const appendLine = (text: string) =>
      `data: ${JSON.stringify({ p: '/message/content/parts/0', o: 'append', v: text })}`;
    const fixture = [
      'data: "v1"',
      '',
      `data: ${JSON.stringify({
        p: '',
        o: 'add',
        v: {
          message: {
            id: 'm1',
            author: { role: 'assistant' },
            content: { content_type: 'text', parts: [''] },
            status: 'in_progress',
            recipient: 'all'
          }
        },
        c: 1
      })}`,
      '',
      // GPT-5.x entity references arrive raw (chatgpt.com renders them from
      // annotations) and can split across append fragments.
      appendLine('Created by entity['),
      '',
      appendLine('"organization","OpenAI"]; I belong to the GPT'),
      '',
      appendLine(' family.'),
      '',
      'data: {"type":"message_stream_complete","conversation_id":"conv-1"}',
      '',
      'data: [DONE]',
      '',
      ''
    ].join('\n');

    const { fetchMock } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(fixture)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    const events: Array<Record<string, unknown>> = [];
    for await (const event of provider.streamChatCompletion({
      model: 'gpt-5-6',
      providerModel: 'gpt-5-6',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'who made you' }]
    })) {
      events.push(event.data as Record<string, unknown>);
    }

    const content = events
      .map((data) => data.choices[0].delta as Record<string, unknown>)
      .filter((delta) => typeof delta.content === 'string')
      .map((delta) => delta.content)
      .join('');

    expect(content).toBe('Created by OpenAI; I belong to the GPT family.');
    expect(JSON.stringify(events)).not.toContain('entity[');
  });

  it('diffs cumulative thoughts parts into reasoning deltas', async () => {
    const { fetchMock } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(CHATGPT_REASONING_SSE_FIXTURE)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    const events: Array<Record<string, unknown>> = [];
    for await (const event of provider.streamChatCompletion({
      model: 'auto',
      providerModel: 'auto',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'hi' }]
    })) {
      events.push(event.data as Record<string, unknown>);
    }

    const deltas = events.map((data) => data.choices[0].delta as Record<string, unknown>);
    expect(deltas[1]).toEqual({ reasoning_content: 'Thinking.' });
    expect(deltas[2]).toEqual({ reasoning_content: ' Twice.' });
    expect(deltas[3]).toEqual({ content: 'Answer' });
    expect(deltas[4]).toEqual({ content: ' done.' });
  });

  it('decodes bare message snapshots from the instant experience (auto / fast convo)', async () => {
    const { fetchMock } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(CHATGPT_INSTANT_SSE_FIXTURE)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    const result = await provider.chatCompletion({
      model: 'auto',
      providerModel: 'auto',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'Say hi in one word' }]
    });

    // The whole answer rides ONE bare {"v":{"message":…}} frame with no `o`
    // field and no appends — the snapshot must still surface as content.
    expect(result.content).toBe('Hi!');
  });

  it('refreshes the access token once when the conversation answers 401', async () => {
    const rotatedToken = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
    const { fetchMock, calls } = createFetchRouter({
      session: [createSessionResponse(ACCESS_TOKEN), createSessionResponse(rotatedToken)],
      requirements: [createRequirementsResponse(), createRequirementsResponse()],
      conversation: [
        new Response('unauthorized', { status: 401, headers: { 'content-type': 'text/plain' } }),
        createSseResponse(CHATGPT_SSE_FIXTURE)
      ]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    const result = await provider.chatCompletion({
      model: 'auto',
      providerModel: 'auto',
      credential: chatgptCredential,
      messages: [{ role: 'user', content: 'hi' }]
    });

    expect(result.content).toBe('Hello world');
    expect(calls.filter((call) => call.url.endsWith('/backend-api/conversation'))).toHaveLength(2);
    expect(calls.filter((call) => call.url.endsWith('/api/auth/session'))).toHaveLength(2);
  });

  it('surfaces an honest error when the session is gone', async () => {
    const emptySession = () =>
      new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const { fetchMock } = createFetchRouter({
      session: [emptySession(), emptySession()]
    });
    const provider = new ChatgptWebProvider({ fetch: fetchMock as unknown as typeof fetch });

    await expect(
      provider.chatCompletion({
        model: 'auto',
        providerModel: 'auto',
        credential: chatgptCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(ChatgptWebSessionExpiredError);
  });

  it('rejects honestly when turnstile is required', async () => {
    const { fetchMock } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [
        createRequirementsResponse({ turnstile: { required: 'yes', dx: 'xyz' } })
      ]
    });
    const provider = new ChatgptWebProvider({ fetch: fetchMock as unknown as typeof fetch });

    await expect(
      provider.chatCompletion({
        model: 'auto',
        providerModel: 'auto',
        credential: chatgptCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(ChatgptWebTurnstileRequiredError);
  });

  it('classifies a Cloudflare challenge by the cf-mitigated header, not just the body', async () => {
    // The 2026-10-24 drift shape: chatgpt.com's edge answers 403 with
    // cf-mitigated: challenge on generic HTML that never names Cloudflare —
    // the response header is the only reliable marker (the resident-browser
    // transport forwards it).
    const challenge = () =>
      new Response('<html><head><style>body{font-family:Arial}</style></head></html>', {
        status: 403,
        headers: { 'content-type': 'text/html; charset=UTF-8', 'cf-mitigated': 'challenge' }
      });
    const { fetchMock } = createFetchRouter({ session: [challenge(), challenge()] });
    const provider = new ChatgptWebProvider({ fetch: fetchMock as unknown as typeof fetch });

    await expect(
      provider.chatCompletion({
        model: 'auto',
        providerModel: 'auto',
        credential: chatgptCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(ChatgptWebBlockedError);
    await expect(
      provider.chatCompletion({
        model: 'auto',
        providerModel: 'auto',
        credential: chatgptCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(/Cloudflare challenge \(cf-mitigated: challenge\)/);
  });

  it('maps mid-stream usage-limit errors to the rate-limit class', async () => {
    const capped = [
      `data: ${JSON.stringify({
        detail: { message: "You've reached the usage limit for this model." }
      })}`,
      '',
      ''
    ].join('\n');
    const { fetchMock } = createFetchRouter({
      session: [createSessionResponse()],
      requirements: [createRequirementsResponse()],
      conversation: [createSseResponse(capped), createSseResponse(capped)]
    });
    const provider = new ChatgptWebProvider({
      fetch: fetchMock as unknown as typeof fetch,
      random: () => 0
    });

    await expect(
      provider.chatCompletion({
        model: 'auto',
        providerModel: 'auto',
        credential: chatgptCredential,
        messages: [{ role: 'user', content: 'hi' }]
      })
    ).rejects.toThrow(ChatgptWebRateLimitError);
  });
});
