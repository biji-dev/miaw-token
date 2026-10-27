import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidRequestError, ProviderCredentialMissingError } from './errors.js';
import { MimoProvider, MIMO_DEFAULT_BASE_URL } from './mimo-provider.js';

// Innocuous fixture value on purpose: the commit-checker flags key-shaped
// literals (real prefixes) in test files.
const fixtureCredential = {
  provider: 'mimo',
  type: 'api-key' as const,
  value: 'mimo-env-key-fixture'
};

function createChatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_mimo_123',
      model: 'mimo-v2.6-flash',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hello from MiMo' },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 11, completion_tokens: 7 }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function collectStream(
  provider: MimoProvider,
  request: Parameters<MimoProvider['streamChatCompletion']>[0]
) {
  const events = [];
  for await (const event of provider.streamChatCompletion(request)) {
    events.push(event);
  }
  return events;
}

describe('MimoProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts chat completions to the default base URL with bearer auth', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MimoProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'mimo/mimo-v2.6-flash',
      providerModel: 'mimo-v2.6-flash',
      credential: fixtureCredential,
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      maxTokens: 256
    });

    expect(response).toEqual({
      id: 'chatcmpl_mimo_123',
      model: 'mimo-v2.6-flash',
      content: 'Hello from MiMo',
      usage: { inputTokens: 11, outputTokens: 7 }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${MIMO_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: `Bearer ${fixtureCredential.value}`,
          'content-type': 'application/json'
        }
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'mimo-v2.6-flash',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0.2,
      max_tokens: 256,
      stream: false
    });
  });

  it('lets an explicit base URL override the default', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MimoProvider({
      fetch: fetchMock,
      baseUrl: 'https://mimo.test/v1/'
    });

    await provider.chatCompletion({
      model: 'mimo/mimo-v2.6-flash',
      providerModel: 'mimo-v2.6-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://mimo.test/v1/chat/completions');
  });

  it('throws a helpful error when the API key is missing', async () => {
    const provider = new MimoProvider({ fetch: vi.fn() });

    await expect(
      provider.chatCompletion({
        model: 'mimo/mimo-v2.6-flash',
        providerModel: 'mimo-v2.6-flash',
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('MIMO_API_KEY');
  });

  it('surfaces upstream failures with status and body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Insufficient Balance' } }), { status: 402 })
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    await expect(
      provider.chatCompletion({
        model: 'mimo/mimo-v2.6-flash',
        providerModel: 'mimo-v2.6-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('MiMo request failed (402)');
  });

  it('streams SSE chunks with reasoning and content deltas, usage on stop', async () => {
    // Mirrors the live wire: finish chunk carries usage: null; the real usage
    // rides a trailing choices-empty chunk before [DONE].
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_mimo_s","model":"mimo-v2.6-flash","choices":[{"index":0,"delta":{"content":"","role":"assistant","reasoning_content":null},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mimo_s","choices":[{"index":0,"delta":{"content":null,"reasoning_content":"thinking"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mimo_s","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mimo_s","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl_mimo_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\n\n',
        'data: {"id":"chatcmpl_mimo_s","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mimo/mimo-v2.6-flash',
      providerModel: 'mimo-v2.6-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as Record<string, unknown>);
    expect(chunks).toHaveLength(5);

    expect(chunks[0].choices).toEqual([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]);
    expect(chunks[1].choices).toEqual([{ index: 0, delta: { reasoning_content: 'thinking' }, finish_reason: null }]);
    expect(chunks[2].choices).toEqual([{ index: 0, delta: { content: 'Hello' }, finish_reason: null }]);
    expect(chunks[3].choices).toEqual([{ index: 0, delta: { content: ' world' }, finish_reason: null }]);
    expect(chunks[4].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    expect(chunks[4].usage).toEqual({ prompt_tokens: 9, completion_tokens: 4 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('closes a stream that ends without a finish_reason', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl_mimo_s","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
      ])
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    const events = await collectStream(provider, {
      model: 'mimo/mimo-v2.6-flash',
      providerModel: 'mimo-v2.6-flash',
      credential: fixtureCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });

    const chunks = events.map((event) => event.data as { choices?: Array<{ finish_reason?: string | null }> });
    expect(chunks.at(-1)?.choices?.[0]?.finish_reason).toBe('stop');
  });

  it('rejects a 200 response that is not an event stream', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    await expect(
      collectStream(provider, {
        model: 'mimo/mimo-v2.6-flash',
        providerModel: 'mimo-v2.6-flash',
        credential: fixtureCredential,
        messages: [{ role: 'user', content: 'hello' }]
      })
    ).rejects.toThrow('MiMo stream failed (200)');
  });

  it('lists models from the OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mimo-v2.6-flash', object: 'model' },
            { id: 'mimo-v2.6-pro', object: 'model' },
            { id: '', object: 'model' }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    const models = await provider.listModels({ credential: fixtureCredential });

    expect(models).toEqual(['mimo-v2.6-flash', 'mimo-v2.6-pro']);
    expect(fetchMock.mock.calls[0][0]).toBe(`${MIMO_DEFAULT_BASE_URL}/models`);
  });

  it('returns an empty model list without a credential', async () => {
    const fetchMock = vi.fn();
    const provider = new MimoProvider({ fetch: fetchMock });

    expect(await provider.listModels({})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('MimoProvider speechGeneration (audio Phase 2, spec #7)', () => {
  // A real RIFF header on the fixture payload so the b64 unwrap is exercised.
  const WAV_B64 = Buffer.from(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00])).toString(
    'base64'
  );

  const ttsResponse = () =>
    new Response(
      JSON.stringify({
        id: 'chatcmpl_mimo_tts',
        model: 'mimo-v2.5-tts',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '', audio: { data: WAV_B64 } },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 166, completion_tokens: 14 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the chat dialect (assistant-role text + audio request) and unwraps message.audio.data', async () => {
    const fetchMock = vi.fn(async () => ttsResponse());
    const provider = new MimoProvider({ fetch: fetchMock });

    const response = await provider.speechGeneration({
      model: 'mimo/mimo-v2.5-tts',
      providerModel: 'mimo-v2.5-tts',
      credential: fixtureCredential,
      input: 'Hello from the MiMo audio lane.',
      voice: 'Mia',
      responseFormat: 'wav'
    });

    expect(response.contentType).toBe('audio/wav');
    expect(Array.from(response.audio)).toEqual([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${MIMO_DEFAULT_BASE_URL}/chat/completions`);
    // THE TRAP: synthesis text rides an ASSISTANT-role message.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'mimo-v2.5-tts',
      messages: [{ role: 'assistant', content: 'Hello from the MiMo audio lane.' }],
      audio: { voice: 'Mia', format: 'wav' }
    });
  });

  it('maps the gateway default voice "alloy" to mimo_default and folds instructions into the style user message', async () => {
    const fetchMock = vi.fn(async () => ttsResponse());
    const provider = new MimoProvider({ fetch: fetchMock });

    await provider.speechGeneration({
      model: 'mimo/mimo-v2.5-tts',
      providerModel: 'mimo-v2.5-tts',
      credential: fixtureCredential,
      input: 'hello',
      voice: 'alloy',
      instructions: 'Speak with a cheerful tone.',
      responseFormat: 'wav'
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      // Style instruction FIRST (user role), synthesis text LAST (assistant).
      messages: [
        { role: 'user', content: 'Speak with a cheerful tone.' },
        { role: 'assistant', content: 'hello' }
      ],
      audio: { voice: 'mimo_default', format: 'wav' }
    });
  });

  it('honest-400s non-wav response_format (incl. the injected mp3 default) and speed', async () => {
    const fetchMock = vi.fn();
    const provider = new MimoProvider({ fetch: fetchMock });

    for (const extra of [{ responseFormat: 'mp3' }, { responseFormat: 'pcm16' }, { speed: 1.2 }]) {
      const error = await provider
        .speechGeneration({
          model: 'mimo/mimo-v2.5-tts',
          providerModel: 'mimo-v2.5-tts',
          credential: fixtureCredential,
          input: 'hi',
          voice: 'Mia',
          ...extra
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidRequestError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces upstream failures verbatim', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: '400', message: 'voice not found' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' }
        })
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'mimo/mimo-v2.5-tts',
        providerModel: 'mimo-v2.5-tts',
        credential: fixtureCredential,
        input: 'hi',
        voice: 'NotAVoice',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toContain('MiMo TTS failed (400)');
    expect((error as Error).message).toContain('voice not found');
  });

  it('throws the missing-credential error before any fetch for TTS', async () => {
    const fetchMock = vi.fn();
    const provider = new MimoProvider({ fetch: fetchMock });

    const error = await provider
      .speechGeneration({
        model: 'mimo/mimo-v2.5-tts',
        providerModel: 'mimo-v2.5-tts',
        input: 'hi',
        voice: 'Mia',
        responseFormat: 'wav'
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('MimoProvider speechTranscription (audio Phase 2, spec #7)', () => {
  const asrResponse = () =>
    new Response(
      JSON.stringify({
        id: 'chatcmpl_mimo_asr',
        model: 'mimo-v2.5-asr',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'The quick brown fox jumps over the lazy dog.' },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 43, completion_tokens: 15, seconds: 4, prompt_tokens_details: { audio_tokens: 22 } }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the BARE input_audio part (no text part) and passes usage through on json', async () => {
    const fetchMock = vi.fn(async () => asrResponse());
    const provider = new MimoProvider({ fetch: fetchMock });
    const payload = new Uint8Array([0x49, 0x44, 0x33, 0x04]);

    const response = await provider.speechTranscription({
      model: 'mimo/mimo-v2.5-asr',
      providerModel: 'mimo-v2.5-asr',
      credential: fixtureCredential,
      file: { data: payload, filename: 'clip.mp3', contentType: 'audio/mpeg' },
      responseFormat: 'json'
    });

    expect(response.text).toBe('The quick brown fox jumps over the lazy dog.');
    expect(response.usage).toMatchObject({ seconds: 4 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${MIMO_DEFAULT_BASE_URL}/chat/completions`);
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'mimo-v2.5-asr',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'input_audio',
              input_audio: { data: Buffer.from(payload).toString('base64'), format: 'mp3' }
            }
          ]
        }
      ]
    });
  });

  it('serves text as {text} alone and derives wav from the content-type', async () => {
    const fetchMock = vi.fn(async () => asrResponse());
    const provider = new MimoProvider({ fetch: fetchMock });

    const response = await provider.speechTranscription({
      model: 'mimo/mimo-v2.5-asr',
      providerModel: 'mimo-v2.5-asr',
      credential: fixtureCredential,
      file: { data: new Uint8Array([0x52, 0x49]), filename: 'clip.wav', contentType: 'audio/wav' },
      responseFormat: 'text'
    });

    expect(response).toEqual({ text: 'The quick brown fox jumps over the lazy dog.' });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      messages: [{ content: [{ input_audio: { format: 'wav' } }] }]
    });
  });

  it('honest-400s srt/vtt, unsupported upload formats, and the prompt/language/temperature knobs', async () => {
    const fetchMock = vi.fn();
    const provider = new MimoProvider({ fetch: fetchMock });

    const cases: Array<Parameters<MimoProvider['speechTranscription']>[0]> = [
      {
        model: 'mimo/mimo-v2.5-asr',
        providerModel: 'mimo-v2.5-asr',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.flac', contentType: 'audio/flac' },
        responseFormat: 'srt'
      },
      {
        model: 'mimo/mimo-v2.5-asr',
        providerModel: 'mimo-v2.5-asr',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.flac', contentType: 'audio/flac' }
      },
      {
        model: 'mimo/mimo-v2.5-asr',
        providerModel: 'mimo-v2.5-asr',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        prompt: 'bias the transcript'
      },
      {
        model: 'mimo/mimo-v2.5-asr',
        providerModel: 'mimo-v2.5-asr',
        credential: fixtureCredential,
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' },
        temperature: 0.5
      }
    ];
    for (const request of cases) {
      const error = await provider.speechTranscription(request).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvalidRequestError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws the missing-credential error before any fetch for ASR', async () => {
    const fetchMock = vi.fn();
    const provider = new MimoProvider({ fetch: fetchMock });

    const error = await provider
      .speechTranscription({
        model: 'mimo/mimo-v2.5-asr',
        providerModel: 'mimo-v2.5-asr',
        file: { data: new Uint8Array([1]), filename: 'clip.mp3', contentType: 'audio/mpeg' }
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderCredentialMissingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// --- Audio input on the chat lane (audio roadmap Part C, C-2) ---------------
// The mimo dialect: verbatim OpenAI input_audio b64+format — V2.6 landed
// natively for chat (the no-text-part rule is the V2.5 ASR lane's, not chat's).
describe('MimoProvider audio-input chat (Part C)', () => {
  const fixtureRequest = (content: unknown, providerModel = 'mimo-v2.6-flash') => ({
    model: `mimo/${providerModel}`,
    providerModel,
    credential: fixtureCredential,
    messages: [{ role: 'user' as const, content: content as never }]
  });

  it('declares supportsAudioInput and forwards the verbatim input_audio dialect (sync)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_omni_1',
          model: 'mimo-v2.6-flash',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'The secret phrase is marigold 72.' },
              finish_reason: 'stop'
            }
          ],
          usage: {
            prompt_tokens: 34,
            completion_tokens: 12,
            prompt_tokens_details: { audio_tokens: 22 }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const provider = new MimoProvider({ fetch: fetchMock });
    expect(provider.supportsAudioInput).toBe(true);

    const result = await provider.chatCompletion(
      fixtureRequest([
        { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
        { type: 'audio', data: 'AAEC', format: 'wav' }
      ])
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    // Verbatim b64+format — no data-URL, no re-typing.
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
      { type: 'input_audio', input_audio: { data: 'AAEC', format: 'wav' } }
    ]);

    // PC-10: the upstream audio-token meter maps into the hub usage.
    expect(result.usage).toEqual({
      inputTokens: 34,
      outputTokens: 12,
      audioInputTokens: 22
    });
  });

  it('forwards the same dialect on the stream lane and carries the audio-token detail block (PC-8/PC-10)', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"mimo-v2.6-flash","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"mimo-v2.6-flash","choices":[{"index":0,"delta":{"content":"marigold 72"},"finish_reason":"stop"}]}\n\n',
        'data: {"id":"v1","object":"chat.completion.chunk","created":1,"model":"mimo-v2.6-flash","choices":[{"index":0,"delta":{},"finish_reason":null}],"usage":{"prompt_tokens":9,"completion_tokens":2,"prompt_tokens_details":{"audio_tokens":22}}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    const provider = new MimoProvider({ fetch: fetchMock });

    const events = await collectStream(
      provider,
      fixtureRequest([{ type: 'audio', data: 'AAEC', format: 'mp3' }], 'mimo-v2.6-pro')
    );

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages[0].content).toEqual([
      { type: 'input_audio', input_audio: { data: 'AAEC', format: 'mp3' } }
    ]);
    // MiMo's usage rides a trailing choices-empty chunk — the closing chunk
    // must still carry the audio detail block.
    const closing = events.at(-1)?.data as { usage?: Record<string, unknown> };
    expect(closing.usage).toEqual({
      prompt_tokens: 9,
      completion_tokens: 2,
      prompt_tokens_details: { audio_tokens: 22 }
    });
  });

  it('leaves plain-string message traffic byte-identical (back-compat)', async () => {
    const fetchMock = vi.fn(async () => createChatCompletionResponse());
    const provider = new MimoProvider({ fetch: fetchMock });

    await provider.chatCompletion(fixtureRequest('hello'));

    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });
});
