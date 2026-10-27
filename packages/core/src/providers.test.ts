import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  OpenAIProvider,
  createDefaultProviders,
  isChatOrImageModelId
} from './providers.js';

describe('OpenAIProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves OpenAI API-key bearer headers', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_test',
          model: 'gpt-5.5',
          choices: [{ message: { content: 'hello from api key' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    await provider.chatCompletion({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: {
        provider: 'openai',
        type: 'api-key',
        value: 'sk-openai-test'
      },
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-openai-test',
        'content-type': 'application/json'
      })
    );
  });

  it('forwards tools and tool_choice on chatCompletion and maps tool_calls back to toolCalls', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_tools',
          model: 'gpt-5.5',
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'get_time', arguments: '{"tz":"UTC"}' }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.chatCompletion({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: { provider: 'openai', type: 'api-key', value: 'sk-openai-test' },
      messages: [{ role: 'user', content: 'what time is it' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_time',
            description: 'Reads the clock',
            parameters: { type: 'object', properties: {} }
          }
        }
      ],
      toolChoice: { type: 'function', function: { name: 'get_time' } }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_time',
          description: 'Reads the clock',
          parameters: { type: 'object', properties: {} }
        }
      }
    ]);
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'get_time' } });

    expect(response.toolCalls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '{"tz":"UTC"}' } }
    ]);
    expect(response.finishReason).toBe('tool_calls');
  });

  it('extracts Responses API text from nested output content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            id: 'resp_test',
            model: 'gpt-5.5-2026-04-23',
            output: [
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: 'Hello from nested output.'
                  }
                ]
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );

    const provider = new OpenAIProvider();
    const response = await provider.responses({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      input: 'hello'
    });

    expect(response.content).toBe('Hello from nested output.');
  });

  it('forwards flat Responses tools, tool_choice, and reasoning on responses()', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'resp_tools',
          model: 'gpt-5.5-2026-04-23',
          output_text: 'Checking Tokyo.',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Checking Tokyo.' }] }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.responses({
      model: 'openai/gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: { provider: 'openai', type: 'api-key', value: 'sk-openai-test' },
      input: 'weather in Tokyo?',
      maxOutputTokens: 512,
      tools: [
        {
          type: 'function',
          name: 'get_weather',
          description: 'Current weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      ],
      toolChoice: { type: 'function', name: 'get_weather' },
      reasoningEffort: 'low'
    });

    expect(response.content).toBe('Checking Tokyo.');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    // Flat Responses defs ride VERBATIM (OpenAI's native shape) — no nesting.
    expect(body.tools).toEqual([
      {
        type: 'function',
        name: 'get_weather',
        description: 'Current weather',
        parameters: { type: 'object', properties: { city: { type: 'string' } } }
      }
    ]);
    expect(body.tool_choice).toEqual({ type: 'function', name: 'get_weather' });
    expect(body.reasoning).toEqual({ effort: 'low' });
  });

  it('maps function_call output and usage onto toolCalls, usage, and finishReason on responses()', async () => {
    // Recorded non-stream shape: the function_call item rides WHOLE inside
    // output[] with usage alongside.
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'resp_fc',
          model: 'gpt-5.5-2026-04-23',
          output: [
            {
              id: 'fc_1',
              type: 'function_call',
              call_id: 'call_1',
              name: 'get_weather',
              arguments: '{"city":"Tokyo"}',
              status: 'completed'
            }
          ],
          usage: { input_tokens: 93, output_tokens: 20 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.responses({
      model: 'openai/gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: { provider: 'openai', type: 'api-key', value: 'sk-openai-test' },
      input: 'weather in Tokyo?'
    });

    expect(response.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' }
      }
    ]);
    expect(response.usage).toEqual({ inputTokens: 93, outputTokens: 20 });
    expect(response.finishReason).toBe('tool_calls');
  });

  it('posts image generation requests to the OpenAI Images API and extracts base64 results', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          created: 1_700_000_000,
          data: [{ b64_json: 'generated-image-b64', revised_prompt: 'a refined cat prompt' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.imageGeneration({
      model: 'gpt-image-1-mini',
      providerModel: 'gpt-image-1-mini',
      credential: {
        provider: 'openai',
        type: 'api-key',
        value: 'sk-openai-test'
      },
      prompt: 'draw a cat',
      size: '1024x1024',
      quality: 'low',
      n: 1,
      responseFormat: 'b64_json'
    });

    expect(response).toEqual({
      created: 1_700_000_000,
      data: [{ b64_json: 'generated-image-b64', revised_prompt: 'a refined cat prompt' }]
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/images/generations',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer sk-openai-test',
          'content-type': 'application/json'
        })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-image-1-mini',
      prompt: 'draw a cat',
      size: '1024x1024',
      quality: 'low',
      n: 1
    });
  });

  it('posts image edit requests to the OpenAI Images API and extracts base64 results', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          created: 1_700_000_001,
          data: [{ b64_json: 'edited-image-b64' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.imageEdit({
      model: 'gpt-image-1-mini',
      providerModel: 'gpt-image-1-mini',
      credential: {
        provider: 'openai',
        type: 'api-key',
        value: 'sk-openai-test'
      },
      prompt: 'add a small hat',
      image: 'data:image/png;base64,input-image-b64',
      mask: 'data:image/png;base64,mask-b64',
      size: '1024x1024',
      quality: 'medium',
      n: 1,
      responseFormat: 'b64_json'
    });

    expect(response).toEqual({
      created: 1_700_000_001,
      data: [{ b64_json: 'edited-image-b64' }]
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/images/edits',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer sk-openai-test',
          'content-type': 'application/json'
        })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-image-1-mini',
      prompt: 'add a small hat',
      image: 'data:image/png;base64,input-image-b64',
      mask: 'data:image/png;base64,mask-b64',
      size: '1024x1024',
      quality: 'medium',
      n: 1
    });
  });

  it('posts speech requests to the OpenAI Audio API and returns raw bytes with the upstream content-type', async () => {
    // Audio Phase 0 (2026-10-26): TTS currency is bytes, never JSON/b64 —
    // the provider hands back the arrayBuffer + upstream content-type.
    const audioBytes = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    const fetchMock = vi.fn(async () => {
      return new Response(audioBytes as unknown as BodyInit, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.speechGeneration({
      model: 'gpt-4o-mini-tts',
      providerModel: 'gpt-4o-mini-tts',
      credential: { provider: 'openai', type: 'api-key', value: 'sk-openai-test' },
      input: 'hello there',
      voice: 'nova',
      responseFormat: 'mp3',
      speed: 1.2,
      instructions: 'speak like a pirate'
    });

    expect(response).toEqual({ audio: audioBytes, contentType: 'audio/mpeg' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/speech',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer sk-openai-test',
          'content-type': 'application/json'
        })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-4o-mini-tts',
      input: 'hello there',
      voice: 'nova',
      response_format: 'mp3',
      speed: 1.2,
      instructions: 'speak like a pirate'
    });
  });

  it('honest-400s instructions on tts models that lack the knob', async () => {
    const provider = new OpenAIProvider();

    await expect(
      provider.speechGeneration({
        model: 'tts-1',
        providerModel: 'tts-1',
        input: 'hello',
        voice: 'alloy',
        responseFormat: 'mp3',
        instructions: 'pirate'
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      statusCode: 400,
      message: expect.stringContaining('gpt-4o-mini-tts')
    });
  });

  it('re-wraps transcriptions as multipart and passes the JSON envelope through', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ text: 'hello world' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.speechTranscription({
      model: 'whisper-1',
      providerModel: 'whisper-1',
      credential: { provider: 'openai', type: 'api-key', value: 'sk-openai-test' },
      file: {
        data: new Uint8Array([1, 2, 3, 4]),
        filename: 'clip.mp3',
        contentType: 'audio/mpeg'
      },
      language: 'en',
      prompt: 'greeting words',
      responseFormat: 'json',
      temperature: 0
    });

    expect(response).toEqual({ text: 'hello world' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(init.headers).toEqual({ authorization: 'Bearer sk-openai-test' });
    // No JSON content-type: the FormData body sets its own multipart boundary.
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const entries = [...(form as FormData).entries()];
    expect(entries.map(([name]) => name)).toEqual(['model', 'file', 'language', 'prompt', 'response_format', 'temperature']);
    expect(form.get('model')).toBe('whisper-1');
    const blob = form.get('file') as File;
    expect(blob.name).toBe('clip.mp3');
    expect(blob.type).toBe('audio/mpeg');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('wraps plain-text transcription formats as {text}', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response('1\n00:00:00,000 --> 00:00:01,000\nhello\n', {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.speechTranscription({
      model: 'whisper-1',
      providerModel: 'whisper-1',
      file: { data: new Uint8Array([9]) },
      responseFormat: 'srt'
    });

    expect(response.text).toContain('00:00:00,000 --> 00:00:01,000');
  });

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
    provider: OpenAIProvider,
    request: Parameters<OpenAIProvider['streamChatCompletion']>[0]
  ) {
    const events = [];
    for await (const event of provider.streamChatCompletion(request)) {
      events.push(event);
    }
    return events;
  }

  function deltas(events: unknown[]) {
    return events.map((event) => {
      const data = (event as { data: { choices: Array<{ delta: Record<string, unknown> }> } }).data;
      return data.choices[0]?.delta;
    });
  }

  const streamRequest = {
    model: 'openai/gpt-5.5',
    providerModel: 'gpt-5.5',
    credential: { provider: 'openai', type: 'api-key' as const, value: 'sk-openai-test' },
    temperature: 0.7,
    maxTokens: 512,
    messages: [{ role: 'user' as const, content: 'count to three' }]
  };

  it('streams the api.openai.com lifecycle incrementally with stream_options include_usage', async () => {
    // Recorded api.openai.com gpt-5.5 SSE shape: role chunk → content deltas →
    // finish chunk (usage null) → trailing choices:[] usage chunk → [DONE].
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","service_tier":"default","system_fingerprint":null,"choices":[{"index":0,"delta":{"role":"assistant","content":"","refusal":null},"finish_reason":null}],"usage":null,"obfuscation":"PZhrRQjI"}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{"content":"1"},"finish_reason":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{"content":","},"finish_reason":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{"content":"2"},"finish_reason":null}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\n\n',
        'data: {"id":"chatcmpl-EWc","object":"chat.completion.chunk","created":1791442587,"model":"gpt-5.5-2026-04-23","choices":[],"usage":{"prompt_tokens":18,"completion_tokens":39,"total_tokens":57}}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const events = await collectStream(provider, streamRequest);

    for (const event of events) {
      expect((event as { type: string }).type).toBe('chat.completion.chunk');
    }
    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { content: '1' },
      { content: ',' },
      { content: '2' },
      {}
    ]);
    expect(events).toHaveLength(5);
    const closing = (events.at(-1) as { data: { choices: Array<{ finish_reason: string | null }>; usage?: unknown } })
      .data;
    expect(closing.choices[0].finish_reason).toBe('stop');
    expect(closing.usage).toEqual({ prompt_tokens: 18, completion_tokens: 39 });

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      model: 'gpt-5.5',
      messages: [{ role: 'user', content: 'count to three' }],
      temperature: 0.7,
      max_completion_tokens: 512,
      stream: true,
      stream_options: { include_usage: true }
    });
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body).toHaveProperty('max_completion_tokens');
    expect(body).not.toHaveProperty('max_tokens');
  });

  it('omits stream_options when streamIncludeUsage is false', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl-x","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ streamIncludeUsage: false });
    const events = await collectStream(provider, streamRequest);

    expect(deltas(events)).toEqual([{ role: 'assistant', content: '' }, { content: 'ok' }, {}]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).not.toHaveProperty('stream_options');
    expect(body.stream).toBe(true);
  });

  it('forwards service_tier on chatCompletion when set and omits the key otherwise', async () => {
    // Phase-0 live-probed 2026-10-09: api.openai.com accepts service_tier
    // 'flex' on gpt-6.1-sol and echoes it — forwarded verbatim, no
    // client-side validation.
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_tier',
          model: 'gpt-6.1-sol',
          choices: [{ message: { content: 'ok' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const baseRequest = {
      model: 'gpt-6.1-sol',
      providerModel: 'gpt-6.1-sol',
      credential: { provider: 'openai' as const, type: 'api-key' as const, value: 'sk-openai-test' },
      messages: [{ role: 'user' as const, content: 'hi' }]
    };

    await provider.chatCompletion({ ...baseRequest, serviceTier: 'flex' });
    const [, withTierInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(withTierInit.body)).service_tier).toBe('flex');

    await provider.chatCompletion(baseRequest);
    const [, withoutTierInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(withoutTierInit.body))).not.toHaveProperty('service_tier');
  });

  it('forwards service_tier on streamChatCompletion when set and omits the key otherwise', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl-tier","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    await collectStream(provider, { ...streamRequest, serviceTier: 'flex' });
    const [, withTierInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(withTierInit.body)).service_tier).toBe('flex');

    await collectStream(provider, streamRequest);
    const [, withoutTierInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(withoutTierInit.body))).not.toHaveProperty('service_tier');
  });

  it('streams the zai-web sidecar lifecycle (no role field, reasoning burst, no usage ever)', async () => {
    // Recorded zai-web GLM sidecar shape: first delta has NO role field, a
    // reasoning_content burst, a content burst, a finish chunk, [DONE] — and
    // usage never arrives.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":""},"finish_reason":null,"index":0}],"created":1791442906,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"Counting: one"},"finish_reason":null,"index":0}],"created":1791442906,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"content":"1, 2, 3"},"finish_reason":null,"index":0}],"created":1791442909,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: {"choices":[{"delta":{"content":""},"finish_reason":"stop","index":0}],"created":1791442909,"id":"chatcmpl-2500","model":"glm-5.3","object":"chat.completion.chunk"}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider({ baseUrl: 'http://127.0.0.1:3001/v1' });
    const events = await collectStream(provider, streamRequest);

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      { reasoning_content: 'Counting: one' },
      { content: '1, 2, 3' },
      {}
    ]);
    const closing = (events.at(-1) as { data: { choices: Array<{ finish_reason: string | null }> } }).data;
    expect(closing.choices[0].finish_reason).toBe('stop');
    expect(closing).not.toHaveProperty('usage');
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:3001/v1/chat/completions');
  });

  it('passes fragmented delta.tool_calls and finish_reason tool_calls through the stream', async () => {
    // Recorded OpenAI tool-call stream shape: the call arrives in fragments —
    // first delta carries id+name, the next carries only the arguments chunk —
    // and the finish chunk names finish_reason 'tool_calls'.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"id":"chatcmpl-t1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_9","type":"function","function":{"name":"get_time","arguments":""}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl-t1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]},"finish_reason":null}]}\n\n',
        'data: {"id":"chatcmpl-t1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n'
      ])
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const events = await collectStream(provider, {
      ...streamRequest,
      tools: [{ type: 'function', function: { name: 'get_time' } }],
      toolChoice: 'auto'
    });

    expect(deltas(events)).toEqual([
      { role: 'assistant', content: '' },
      {
        tool_calls: [
          { index: 0, id: 'call_9', type: 'function', function: { name: 'get_time', arguments: '' } }
        ]
      },
      { tool_calls: [{ index: 0, function: { arguments: '{}' } }] },
      {}
    ]);
    const closing = (events.at(-1) as { data: { choices: Array<{ finish_reason: string | null }> } })
      .data;
    expect(closing.choices[0].finish_reason).toBe('tool_calls');

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([{ type: 'function', function: { name: 'get_time' } }]);
    expect(body.tool_choice).toBe('auto');
  });

  it('rejects a non-OK stream response with the provider error shape', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Invalid model name' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' }
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const events: unknown[] = [];
    await expect(async () => {
      for await (const event of new OpenAIProvider().streamChatCompletion(streamRequest)) {
        events.push(event);
      }
    }).rejects.toThrow(
      'Provider request failed (400): {"error":{"message":"Invalid model name"}}'
    );
    expect(events).toEqual([]);
  });

  it('rejects a stream response that is a 200 JSON body instead of SSE', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'model not found' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(collectStream(new OpenAIProvider(), streamRequest)).rejects.toThrow(
      'OpenAI stream failed (200)'
    );
  });

  // Recorded api.openai.com Responses SSE lifecycle (2026-10-09 wire shape),
  // frame by frame ([event, data] pairs): created → in_progress → lazy
  // message item/part lifecycle → text deltas → close per part/item →
  // completed-with-usage. No [DONE] — the Responses protocol has no sentinel.
  const RESPONSES_STREAM_FRAMES: Array<[string, string]> = [
    [
      'response.created',
      '{"type":"response.created","response":{"id":"resp_0a","object":"response","created_at":1791645300,"status":"in_progress","model":"gpt-5.5","output":[],"usage":null}}'
    ],
    [
      'response.in_progress',
      '{"type":"response.in_progress","response":{"id":"resp_0a","object":"response","created_at":1791645300,"status":"in_progress","model":"gpt-5.5","output":[],"usage":null}}'
    ],
    [
      'response.output_item.added',
      '{"type":"response.output_item.added","output_index":0,"item":{"id":"msg_0a","type":"message","status":"in_progress","content":[],"role":"assistant"}}'
    ],
    [
      'response.content_part.added',
      '{"type":"response.content_part.added","item_id":"msg_0a","output_index":0,"content_index":0,"part":{"type":"output_text","annotations":[],"text":""}}'
    ],
    [
      'response.output_text.delta',
      '{"type":"response.output_text.delta","item_id":"msg_0a","output_index":0,"content_index":0,"delta":"1"}'
    ],
    [
      'response.output_text.delta',
      '{"type":"response.output_text.delta","item_id":"msg_0a","output_index":0,"content_index":0,"delta":", 2"}'
    ],
    [
      'response.output_text.done',
      '{"type":"response.output_text.done","item_id":"msg_0a","output_index":0,"content_index":0,"text":"1, 2"}'
    ],
    [
      'response.content_part.done',
      '{"type":"response.content_part.done","item_id":"msg_0a","output_index":0,"content_index":0,"part":{"type":"output_text","annotations":[],"text":"1, 2"}}'
    ],
    [
      'response.output_item.done',
      '{"type":"response.output_item.done","output_index":0,"item":{"id":"msg_0a","type":"message","status":"completed","content":[{"type":"output_text","annotations":[],"text":"1, 2"}],"role":"assistant"}}'
    ],
    [
      'response.completed',
      '{"type":"response.completed","response":{"id":"resp_0a","object":"response","created_at":1791645300,"status":"completed","model":"gpt-5.5","output":[{"id":"msg_0a","type":"message","status":"completed","content":[{"type":"output_text","annotations":[],"text":"1, 2"}],"role":"assistant"}],"usage":{"input_tokens":93,"output_tokens":5,"total_tokens":98}}}'
    ]
  ];

  function responsesSseFixture(frames: Array<[string, string]>): string {
    return `${frames.map(([name, data]) => `event: ${name}\ndata: ${data}`).join('\n\n')}\n\n`;
  }

  async function collectResponsesStream(
    provider: OpenAIProvider,
    request: Parameters<OpenAIProvider['streamResponses']>[0]
  ) {
    const events = [];
    for await (const event of provider.streamResponses(request)) {
      events.push(event);
    }
    return events;
  }

  const responsesStreamRequest = {
    model: 'openai/gpt-5.5',
    providerModel: 'gpt-5.5',
    credential: { provider: 'openai', type: 'api-key' as const, value: 'sk-openai-test' },
    input: 'count to two',
    maxOutputTokens: 512
  };

  it('streams the native Responses SSE lifecycle verbatim and ends after response.completed', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(responsesSseFixture(RESPONSES_STREAM_FRAMES), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const events = await collectResponsesStream(provider, responsesStreamRequest);

    // One-for-one, in order, {type, data} exactly as OpenAI sends them — no
    // reshaping, no synthesis, and the stream simply ENDS after
    // response.completed (no [DONE] frame in the Responses protocol).
    expect(events).toEqual(
      RESPONSES_STREAM_FRAMES.map(([type, data]) => ({ type, data: JSON.parse(data) }))
    );

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-5.5',
      input: 'count to two',
      max_output_tokens: 512,
      stream: true
    });
  });

  it('streams function_call lifecycle frames verbatim on streamResponses', async () => {
    // Recorded tool-call stream shape: the function_call item opens with
    // output_item.added, arguments arrive as deltas, and done/item.done close
    // it before response.completed.
    const toolFrames: Array<[string, string]> = [
      RESPONSES_STREAM_FRAMES[0],
      [
        'response.output_item.added',
        '{"type":"response.output_item.added","output_index":0,"item":{"id":"fc_0a","type":"function_call","status":"in_progress","arguments":"","call_id":"call_0a","name":"get_weather"}}'
      ],
      [
        'response.function_call_arguments.delta',
        '{"type":"response.function_call_arguments.delta","item_id":"fc_0a","output_index":0,"delta":"{\\"city\\":"}'
      ],
      [
        'response.function_call_arguments.delta',
        '{"type":"response.function_call_arguments.delta","item_id":"fc_0a","output_index":0,"delta":"\\"Tokyo\\"}"}'
      ],
      [
        'response.function_call_arguments.done',
        '{"type":"response.function_call_arguments.done","item_id":"fc_0a","output_index":0,"arguments":"{\\"city\\":\\"Tokyo\\"}"}'
      ],
      [
        'response.output_item.done',
        '{"type":"response.output_item.done","output_index":0,"item":{"id":"fc_0a","type":"function_call","status":"completed","arguments":"{\\"city\\":\\"Tokyo\\"}","call_id":"call_0a","name":"get_weather"}}'
      ],
      [
        'response.completed',
        '{"type":"response.completed","response":{"id":"resp_0a","object":"response","created_at":1791645300,"status":"completed","model":"gpt-5.5","output":[{"id":"fc_0a","type":"function_call","status":"completed","arguments":"{\\"city\\":\\"Tokyo\\"}","call_id":"call_0a","name":"get_weather"}],"usage":{"input_tokens":93,"output_tokens":20,"total_tokens":113}}}'
      ]
    ];
    const fetchMock = vi.fn(
      async () =>
        new Response(responsesSseFixture(toolFrames), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const events = await collectResponsesStream(provider, {
      ...responsesStreamRequest,
      tools: [{ type: 'function', name: 'get_weather' }]
    });

    expect(events).toEqual(toolFrames.map(([type, data]) => ({ type, data: JSON.parse(data) })));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).tools).toEqual([{ type: 'function', name: 'get_weather' }]);
  });

  it('rejects a non-OK streamResponses response with the provider error shape', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'The model `gpt-nope` does not exist or you do not have access to it.',
              type: 'invalid_request_error',
              param: 'model',
              code: 'model_not_found'
            }
          }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const events: unknown[] = [];
    await expect(async () => {
      for await (const event of new OpenAIProvider().streamResponses(responsesStreamRequest)) {
        events.push(event);
      }
    }).rejects.toThrow(
      'Provider request failed (404): {"error":{"message":"The model `gpt-nope` does not exist or you do not have access to it.","type":"invalid_request_error","param":"model","code":"model_not_found"}}'
    );
    expect(events).toEqual([]);
  });

  it('exposes streamChatCompletion on the wired zai-web provider with responses still hidden', () => {
    const providers = createDefaultProviders({ enableZaiWebProvider: true });
    const provider = providers['zai-web'];
    expect(provider).toBeDefined();
    expect(typeof provider!.streamChatCompletion).toBe('function');
    // The sidecar has no /v1/responses; the capability stays hidden so the
    // aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
  });

  it('reports supportsTools true for the platform provider but false for the zai-web sidecar', () => {
    expect(new OpenAIProvider().supportsTools).toBe(true);

    const providers = createDefaultProviders({ enableZaiWebProvider: true });
    // Sidecar tool support is unknown — the class default must not leak onto it.
    expect(providers['zai-web']!.supportsTools).toBe(false);
  });
});

describe('createDefaultProviders zai-web registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the zai-web provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('zai-web');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty('zai-web');
  });

  it('registers zai-web against the default sidecar base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_sidecar',
          model: 'glm-5.2',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableZaiWebProvider: true });
    const provider = providers['zai-web'];
    expect(provider).toBeDefined();
    // The sidecar has no /v1/responses; the capability stays hidden so the
    // aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'zai-web/glm-5.2',
      providerModel: 'glm-5.2',
      credential: { provider: 'zai-web', type: 'api-key', value: 'sidecar-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer sidecar-key',
          'content-type': 'application/json'
        })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual(
      expect.objectContaining({ model: 'glm-5.2', stream: false })
    );
  });

  it('honors a custom zaiWebBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_sidecar',
          model: 'glm-5.2',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableZaiWebProvider: true,
      zaiWebBaseUrl: 'http://127.0.0.1:9099/v1'
    });

    await providers['zai-web']!.chatCompletion!({
      model: 'zai-web/glm-5.2',
      providerModel: 'glm-5.2',
      credential: { provider: 'zai-web', type: 'api-key', value: 'sidecar-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9099/v1/chat/completions',
      expect.anything()
    );
  });

  it('wires the direct image.z.ai imageGeneration onto the enabled zai-web provider', () => {
    const providers = createDefaultProviders({ enableZaiWebProvider: true });
    const provider = providers['zai-web'];
    expect(typeof provider!.imageGeneration).toBe('function');
    // The bridge must REPLACE the inherited OpenAIProvider method (which would
    // POST image traffic at the chat sidecar), not decorate it.
    expect(provider!.imageGeneration).not.toBe(OpenAIProvider.prototype.imageGeneration);
    // Edits stay a follow-up round — the capability stays unset.
    expect(provider!.imageEdit).toBeUndefined();
    // Audio (2026-10-26 audio round): the sidecar serves chat only — the
    // inherited OpenAI audio methods stay hidden so the aggregator's gate
    // honest-400s /v1/audio/* for zai-web ids.
    expect(provider!.speechGeneration).toBeUndefined();
    expect(provider!.speechTranscription).toBeUndefined();
  });

  it('answers image requests honestly without a chat token source: zero fetches, not-configured error naming ZAI_TOKEN', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableZaiWebProvider: true });
    await expect(
      providers['zai-web']!.imageGeneration!({
        model: 'zai-web/z-image',
        providerModel: 'z-image',
        prompt: 'a watercolor cat astronaut'
      })
    ).rejects.toThrow(/not configured/);
    await expect(
      providers['zai-web']!.imageGeneration!({
        model: 'zai-web/z-image',
        providerModel: 'z-image',
        prompt: 'a watercolor cat astronaut'
      })
    ).rejects.toThrow(/ZAI_TOKEN/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts zaiWebChatTokenSource and keeps the sidecar chat patches intact', () => {
    // Bridge call behavior with a token source is task 141's subject — here
    // only the option acceptance (typecheck) and the unchanged chat patches.
    const providers = createDefaultProviders({
      enableZaiWebProvider: true,
      zaiWebChatTokenSource: async () => 'tok'
    });
    const provider = providers['zai-web'];
    expect(provider).toBeDefined();
    expect(provider!.responses).toBeUndefined();
    expect(provider!.supportsTools).toBe(false);
  });
});

describe('createDefaultProviders deepseek registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the deepseek provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('deepseek');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty('deepseek');
  });

  it('registers deepseek against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_ds',
          model: 'deepseek-flash',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableDeepseekProvider: true });
    const provider = providers['deepseek'];
    expect(provider).toBeDefined();
    // The official API has no Responses surface wired; the aggregator
    // emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'deepseek/deepseek-flash',
      providerModel: 'deepseek-flash',
      credential: { provider: 'deepseek', type: 'api-key', value: 'ds-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.deepseek.com/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer ds-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom deepseekBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_ds',
          model: 'deepseek-flash',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableDeepseekProvider: true,
      deepseekBaseUrl: 'https://deepseek.test/api'
    });

    await providers['deepseek']!.chatCompletion!({
      model: 'deepseek/deepseek-flash',
      providerModel: 'deepseek-flash',
      credential: { provider: 'deepseek', type: 'api-key', value: 'ds-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith('https://deepseek.test/api/chat/completions', expect.anything());
  });
});

describe('createDefaultProviders mimo registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the mimo provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('mimo');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty('mimo');
  });

  it('registers mimo against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_mimo',
          model: 'mimo-v2.6-flash',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableMimoProvider: true });
    const provider = providers['mimo'];
    expect(provider).toBeDefined();
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'mimo/mimo-v2.6-flash',
      providerModel: 'mimo-v2.6-flash',
      credential: { provider: 'mimo', type: 'api-key', value: 'mimo-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.xiaomimimo.com/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer mimo-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom mimoBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_mimo',
          model: 'mimo-v2.6-flash',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableMimoProvider: true,
      mimoBaseUrl: 'https://mimo.test/v1'
    });

    await providers['mimo']!.chatCompletion!({
      model: 'mimo/mimo-v2.6-flash',
      providerModel: 'mimo-v2.6-flash',
      credential: { provider: 'mimo', type: 'api-key', value: 'mimo-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith('https://mimo.test/v1/chat/completions', expect.anything());
  });
});

describe('createDefaultProviders openrouter registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the openrouter provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('openrouter');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'openrouter'
    );
  });

  it('registers openrouter against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_or',
          model: 'deepseek/deepseek-v4.1-flash',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableOpenrouterProvider: true });
    const provider = providers['openrouter'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: { provider: 'openrouter', type: 'api-key', value: 'or-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).provider).toEqual({ data_collection: 'deny' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer or-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom openrouterBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_or',
          model: 'deepseek/deepseek-v4.1-flash',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableOpenrouterProvider: true,
      openrouterBaseUrl: 'https://openrouter.test/api/v1'
    });

    await providers['openrouter']!.chatCompletion!({
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      providerModel: 'deepseek/deepseek-v4.1-flash',
      credential: { provider: 'openrouter', type: 'api-key', value: 'or-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('createDefaultProviders grok registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the grok provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('grok');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'grok'
    );
  });

  it('registers grok against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_xai',
          model: 'grok-4.7',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableGrokProvider: true });
    const provider = providers['grok'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
      credential: { provider: 'grok', type: 'api-key', value: 'grok-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.x.ai/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer grok-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom grokBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_xai',
          model: 'grok-4.7',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableGrokProvider: true,
      grokBaseUrl: 'https://xai.test/api/v1'
    });

    await providers['grok']!.chatCompletion!({
      model: 'grok/grok-4.7',
      providerModel: 'grok-4.7',
      credential: { provider: 'grok', type: 'api-key', value: 'grok-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://xai.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('createDefaultProviders kimi registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the kimi provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('kimi');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'kimi'
    );
  });

  it('registers kimi against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_moonshot',
          model: 'kimi-k2.7-code',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableKimiProvider: true });
    const provider = providers['kimi'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
      credential: { provider: 'kimi', type: 'api-key', value: 'kimi-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.moonshot.ai/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer kimi-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom kimiBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_moonshot',
          model: 'kimi-k2.7-code',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableKimiProvider: true,
      kimiBaseUrl: 'https://moonshot.test/api/v1'
    });

    await providers['kimi']!.chatCompletion!({
      model: 'kimi/kimi-k2.7-code',
      providerModel: 'kimi-k2.7-code',
      credential: { provider: 'kimi', type: 'api-key', value: 'kimi-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://moonshot.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('createDefaultProviders hunyuan registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the hunyuan provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('hunyuan');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'hunyuan'
    );
  });

  it('registers hunyuan against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_hunyuan',
          model: 'hy4-preview',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableHunyuanProvider: true });
    const provider = providers['hunyuan'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: { provider: 'hunyuan', type: 'api-key', value: 'hunyuan-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://tokenhub-intl.tencentcloudmaas.com/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer hunyuan-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom hunyuanBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_hunyuan',
          model: 'hy4-preview',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableHunyuanProvider: true,
      hunyuanBaseUrl: 'https://tokenhub.tencentmaas.test/api/v1'
    });

    await providers['hunyuan']!.chatCompletion!({
      model: 'hunyuan/hy4-preview',
      providerModel: 'hy4-preview',
      credential: { provider: 'hunyuan', type: 'api-key', value: 'hunyuan-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://tokenhub.tencentmaas.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('createDefaultProviders minimax registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the minimax provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('minimax');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'minimax'
    );
  });

  it('registers minimax against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_minimax',
          model: 'MiniMax-M3',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableMinimaxProvider: true });
    const provider = providers['minimax'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: { provider: 'minimax', type: 'api-key', value: 'minimax-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.minimax.io/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer minimax-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom minimaxBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_minimax',
          model: 'MiniMax-M3',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableMinimaxProvider: true,
      minimaxBaseUrl: 'https://minimax.test/api/v1'
    });

    await providers['minimax']!.chatCompletion!({
      model: 'minimax/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: { provider: 'minimax', type: 'api-key', value: 'minimax-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://minimax.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('createDefaultProviders minimax-token-plan registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the minimax-token-plan provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('minimax-token-plan');
    expect(createDefaultProviders({ enableMinimaxProvider: true })).not.toHaveProperty(
      'minimax-token-plan'
    );
  });

  it('registers minimax-token-plan against the shared MiniMax base when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_tokenplan',
          model: 'MiniMax-M3.1-Flash-Preview',
          choices: [{ message: { role: 'assistant', content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableMinimaxTokenPlanProvider: true });
    const provider = providers['minimax-token-plan'];
    expect(provider).toBeDefined();
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();
    expect(provider!.keyStatus).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'minimax-token-plan/MiniMax-M3.1-Flash-Preview',
      providerModel: 'MiniMax-M3.1-Flash-Preview',
      credential: {
        provider: 'minimax-token-plan',
        type: 'api-key',
        value: 'token-plan-fixture-key'
      },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.minimax.io/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer token-plan-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors custom minimax-token-plan base and remains URLs', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_tokenplan',
          model: 'MiniMax-M3',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableMinimaxTokenPlanProvider: true,
      minimaxTokenPlanBaseUrl: 'https://token-plan.test/api/v1',
      minimaxTokenPlanRemainsUrl: 'https://token-plan.test/v1/token_plan/remains'
    });

    await providers['minimax-token-plan']!.chatCompletion!({
      model: 'minimax-token-plan/MiniMax-M3',
      providerModel: 'MiniMax-M3',
      credential: {
        provider: 'minimax-token-plan',
        type: 'api-key',
        value: 'token-plan-fixture-key'
      },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://token-plan.test/api/v1/chat/completions',
      expect.anything()
    );

    await providers['minimax-token-plan']!.keyStatus!({
      credential: {
        provider: 'minimax-token-plan',
        type: 'api-key',
        value: 'token-plan-fixture-key'
      }
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://token-plan.test/v1/token_plan/remains',
      expect.anything()
    );
  });
});

describe('createDefaultProviders mistral registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the mistral provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('mistral');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'mistral'
    );
  });

  it('registers mistral against the official API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_mistral',
          model: 'mistral-large-4',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableMistralProvider: true });
    const provider = providers['mistral'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: { provider: 'mistral', type: 'api-key', value: 'mistral-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.mistral.ai/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer mistral-fixture-key',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom mistralBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_mistral',
          model: 'mistral-large-4',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableMistralProvider: true,
      mistralBaseUrl: 'https://mistral.test/api/v1'
    });

    await providers['mistral']!.chatCompletion!({
      model: 'mistral/mistral-large-4',
      providerModel: 'mistral-large-4',
      credential: { provider: 'mistral', type: 'api-key', value: 'mistral-fixture-key' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://mistral.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('createDefaultProviders perplexity registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the perplexity provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('perplexity');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'perplexity'
    );
  });

  it('registers the perplexity provider with end-to-end tool support when enabled', () => {
    const providers = createDefaultProviders({ enablePerplexityProvider: true });
    const provider = providers['perplexity'];
    expect(provider).toBeDefined();
    // The Responses-native upstream carries tools through chatCompletion, so
    // the aggregator's tools gate stays open (chat + /v1/messages emulation).
    expect(provider!.supportsTools).toBe(true);
    expect(provider!.chatCompletion).toBeDefined();
  });
});

describe('createDefaultProviders nim registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the nim provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('nim');
    expect(createDefaultProviders({ enableZaiSubscriptionProvider: true })).not.toHaveProperty(
      'nim'
    );
  });

  it('registers nim against the official NIM base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_nim',
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableNvidiaProvider: true });
    const provider = providers['nim'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: { provider: 'nim', type: 'api-key', value: 'nvidia-env-key-fixture' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://integrate.api.nvidia.com/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer nvidia-env-key-fixture',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom nvidiaBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_nim',
          model: 'nvidia/nemotron-3-ultra-550b-a55b',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableNvidiaProvider: true,
      nvidiaBaseUrl: 'https://nim.test/api/v1'
    });

    await providers['nim']!.chatCompletion!({
      model: 'nim/nvidia/nemotron-3-ultra-550b-a55b',
      providerModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      credential: { provider: 'nim', type: 'api-key', value: 'nvidia-env-key-fixture' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://nim.test/api/v1/chat/completions',
      expect.anything()
    );
  });
});

describe('AnthropicProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports supportsTools at the class level', () => {
    expect(new AnthropicProvider().supportsTools).toBe(true);
  });

  it('uses OAuth bearer headers and prefixes string system prompts for OAuth credentials', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'hello from oauth' }],
          usage: { input_tokens: 12, output_tokens: 4 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const response = await provider.messages({
      model: 'claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: {
        provider: 'anthropic',
        type: 'oauth',
        value: 'sk-ant-oat01-test'
      },
      maxTokens: 256,
      system: 'Reply briefly.',
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('hello from oauth');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-ant-oat01-test',
        'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
        'user-agent': 'claude-cli/2.1.75',
        'x-app': 'cli'
      })
    );
    expect(init.headers).not.toHaveProperty('x-api-key');
    expect(JSON.parse(String(init.body))).toEqual(
      expect.objectContaining({
        system: [
          {
            type: 'text',
            text: "You are Claude Code, Anthropic's official CLI for Claude."
          },
          { type: 'text', text: 'Reply briefly.' }
        ]
      })
    );
  });

  it('preserves Anthropic API-key request headers', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'hello from api key' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await provider.messages({
      model: 'claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: {
        provider: 'anthropic',
        type: 'api-key',
        value: 'sk-ant-api03-test'
      },
      maxTokens: 256,
      system: 'Reply briefly.',
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        'x-api-key': 'sk-ant-api03-test',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      })
    );
    expect(init.headers).not.toHaveProperty('authorization');
    expect(init.headers).not.toHaveProperty('anthropic-beta');
  });

  // Recorded Anthropic Messages SSE lifecycle, frame by frame ([event, data]
  // pairs). The second content_block_delta carries the trailing-space padding
  // the live API emits inside its JSON payloads.
  const STREAM_FRAMES: Array<[string, string]> = [
    [
      'message_start',
      '{"type":"message_start","message":{"id":"msg_stream_01","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":12,"output_tokens":1}}}'
    ],
    ['content_block_start', '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}'],
    ['ping', '{"type":"ping"}'],
    ['content_block_delta', '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}'],
    ['content_block_delta', '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo" }  }'],
    ['content_block_stop', '{"type":"content_block_stop","index":0}'],
    [
      'message_delta',
      '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":12,"output_tokens":7}}'
    ],
    ['message_stop', '{"type":"message_stop"}']
  ];

  function streamSseFixture(frames: Array<[string, string]> = STREAM_FRAMES): string {
    return `${frames.map(([name, data]) => `event: ${name}\ndata: ${data}`).join('\n\n')}\n\n`;
  }

  function streamSseResponse(fixture: string): Response {
    return new Response(fixture, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });
  }

  async function collectMessagesStream(
    provider: AnthropicProvider,
    request: Parameters<AnthropicProvider['streamMessages']>[0]
  ) {
    const events = [];
    for await (const event of provider.streamMessages(request)) {
      events.push(event);
    }
    return events;
  }

  const apiKeyStreamRequest = {
    model: 'claude-sonnet-5-5',
    providerModel: 'claude-sonnet-5-5',
    credential: { provider: 'anthropic', type: 'api-key' as const, value: 'sk-ant-api03-test' },
    maxTokens: 256,
    temperature: 0.4,
    system: 'Reply briefly.',
    messages: [{ role: 'user' as const, content: 'hello' }]
  };

  it('streams the Anthropic SSE lifecycle verbatim with API-key headers', async () => {
    const fetchMock = vi.fn(async () => streamSseResponse(streamSseFixture()));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const events = await collectMessagesStream(provider, apiKeyStreamRequest);

    // Types + payloads match the fixture exactly (the padded data payload
    // still parses to the same object).
    expect(events).toEqual(STREAM_FRAMES.map(([type, data]) => ({ type, data: JSON.parse(data) })));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        'x-api-key': 'sk-ant-api03-test',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      })
    );
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 256,
      temperature: 0.4,
      system: 'Reply briefly.',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true
    });
  });

  it('uses OAuth headers and the wrapped system prompt on streamMessages, passing thinking through', async () => {
    const fetchMock = vi.fn(async () =>
      streamSseResponse(
        streamSseFixture([
          [
            'message_start',
            '{"type":"message_start","message":{"id":"msg_stream_02","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":9,"output_tokens":1}}}'
          ],
          ['content_block_start', '{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}'],
          ['content_block_delta', '{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"pondering "}}'],
          ['content_block_delta', '{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"out loud"}}'],
          ['content_block_stop', '{"type":"content_block_stop","index":0}'],
          ['content_block_start', '{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}'],
          ['content_block_delta', '{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hi"}}'],
          ['content_block_stop', '{"type":"content_block_stop","index":1}'],
          [
            'message_delta',
            '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":9,"output_tokens":6}}'
          ],
          ['message_stop', '{"type":"message_stop"}']
        ])
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const events = await collectMessagesStream(provider, {
      ...apiKeyStreamRequest,
      credential: { provider: 'anthropic', type: 'oauth', value: 'sk-ant-oat01-test' },
      thinking: { type: 'enabled', budget_tokens: 2048 }
    });

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop'
    ]);
    expect((events[0].data as { message: { model: string } }).message.model).toBe('claude-sonnet-5-5');
    expect((events[2].data as { delta: { thinking: string } }).delta.thinking).toBe('pondering ');
    expect((events.at(-1)?.data as { type: string }).type).toBe('message_stop');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-ant-oat01-test',
        'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
        'user-agent': 'claude-cli/2.1.75',
        'x-app': 'cli'
      })
    );
    expect(init.headers).not.toHaveProperty('x-api-key');
    const body = JSON.parse(String(init.body));
    expect(body.system).toEqual([
      { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." },
      { type: 'text', text: 'Reply briefly.' }
    ]);
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });
    expect(body.stream).toBe(true);
  });

  it('rejects a non-OK stream response with the status and body text', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'max_tokens: Field required' }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const events: unknown[] = [];
    await expect(async () => {
      for await (const event of new AnthropicProvider().streamMessages(apiKeyStreamRequest)) {
        events.push(event);
      }
    }).rejects.toThrow(
      'Provider request failed (400): {"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: Field required"}}'
    );
    expect(events).toEqual([]);
  });

  it('rejects a stream response that is a 200 JSON body', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { type: 'not_found_error', message: 'model not found' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await expect(collectMessagesStream(provider, apiKeyStreamRequest)).rejects.toThrow(
      'Anthropic message stream failed (200)'
    );
  });

  it('keeps the non-streaming messages() body free of a stream field', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'hello from messages' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await provider.messages(apiKeyStreamRequest);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 256,
      temperature: 0.4,
      system: 'Reply briefly.',
      messages: [{ role: 'user', content: 'hello' }]
    });
  });

  it('sends tools and tool_choice on messages and maps tool_use blocks back to toolCalls', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_tools',
          model: 'claude-sonnet-5-5',
          content: [
            { type: 'text', text: 'Checking the clock.' },
            { type: 'tool_use', id: 'toolu_1', name: 'get_time', input: { tz: 'UTC' } }
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 10, output_tokens: 5 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const response = await provider.messages({
      ...apiKeyStreamRequest,
      tools: [
        {
          name: 'get_time',
          description: 'Reads the clock',
          input_schema: { type: 'object', properties: {} }
        }
      ],
      toolChoice: { type: 'any' }
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.tools).toEqual([
      {
        name: 'get_time',
        description: 'Reads the clock',
        input_schema: { type: 'object', properties: {} }
      }
    ]);
    expect(body.tool_choice).toEqual({ type: 'any' });

    expect(response.content).toBe('Checking the clock.');
    expect(response.toolCalls).toEqual([
      { id: 'toolu_1', type: 'function', function: { name: 'get_time', arguments: '{"tz":"UTC"}' } }
    ]);
    expect(response.finishReason).toBe('tool_calls');
    expect(response.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });
});

describe('AnthropicProvider chat bridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const bridgeCredential = {
    provider: 'anthropic',
    type: 'api-key' as const,
    value: 'sk-ant-api03-test'
  };

  const bridgeChatRequest = {
    model: 'anthropic/claude-sonnet-5-5',
    providerModel: 'claude-sonnet-5-5',
    credential: bridgeCredential,
    messages: [{ role: 'user' as const, content: 'hello' }]
  };

  // Recorded Messages SSE lifecycle, frame by frame (spec fixture, verbatim).
  const BRIDGE_SSE_FRAMES = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_bridge_01","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":12,"output_tokens":1,"cache_creation_input_tokens":3,"cache_read_input_tokens":5}}}',
    'event: ping\ndata: {"type":"ping"}',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":7}}',
    'event: message_stop\ndata: {"type":"message_stop"}'
  ];

  function bridgeSseFixture(frames: string[] = BRIDGE_SSE_FRAMES): string {
    return `${frames.join('\n\n')}\n`;
  }

  function sseResponse(fixture: string): Response {
    return new Response(fixture, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });
  }

  function messageResponse(): Response {
    return new Response(
      JSON.stringify({
        id: 'msg_bridge',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'hello from messages' }],
        usage: { input_tokens: 12, output_tokens: 4 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  type BridgeChunk = {
    id: string;
    object: string;
    model: string;
    choices: Array<{ index: number; delta: Record<string, unknown>; finish_reason: string | null }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  function sentBody(
    fetchMock: { mock: { calls: unknown[][] } },
    callIndex = 0
  ): Record<string, unknown> {
    const [, init] = fetchMock.mock.calls[callIndex] as [string, RequestInit];
    return JSON.parse(String(init.body)) as Record<string, unknown>;
  }

  function countClosingChunks(events: unknown[]): number {
    return events.filter(
      (event) => (event as { data: BridgeChunk }).data.choices[0].finish_reason !== null
    ).length;
  }

  async function collectStream(request: Parameters<AnthropicProvider['streamChatCompletion']>[0]) {
    const provider = new AnthropicProvider();
    const events = [];
    for await (const event of provider.streamChatCompletion(request)) {
      events.push(event);
    }
    return events;
  }

  it('translates chat completions onto the Messages API and maps the result', async () => {
    const fetchMock = vi.fn(async () => messageResponse());
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const response = await provider.chatCompletion({
      model: 'anthropic/claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: bridgeCredential,
      messages: [
        { role: 'system', content: 'A' },
        { role: 'user', content: 'hello' }
      ],
      temperature: 1.7
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(expect.objectContaining({ 'x-api-key': 'sk-ant-api03-test' }));
    // Exact body: temperature clamped to 1, no thinking key, no stream key.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      temperature: 1,
      system: 'A',
      messages: [{ role: 'user', content: 'hello' }]
    });
    expect(response.content).toBe('hello from messages');
    expect(response.usage).toEqual({ inputTokens: 12, outputTokens: 4 });
  });

  it('translates OpenAI tools onto the Messages body and returns hub toolCalls', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_bridge_tools',
          model: 'claude-sonnet-5-5',
          content: [
            { type: 'tool_use', id: 'toolu_9', name: 'get_weather', input: { city: 'Denpasar' } }
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 8, output_tokens: 3 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const response = await provider.chatCompletion({
      ...bridgeChatRequest,
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Current weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } }
          }
        }
      ],
      toolChoice: 'required'
    });

    // OpenAI tool defs ride upstream Anthropic-shaped: name + input_schema,
    // and 'required' maps onto { type: 'any' }.
    const body = sentBody(fetchMock);
    expect(body.tools).toEqual([
      {
        name: 'get_weather',
        description: 'Current weather',
        input_schema: { type: 'object', properties: { city: { type: 'string' } } }
      }
    ]);
    expect(body.tool_choice).toEqual({ type: 'any' });

    expect(response.toolCalls).toEqual([
      {
        id: 'toolu_9',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Denpasar"}' }
      }
    ]);
    expect(response.finishReason).toBe('tool_calls');
    expect(response.content).toBe('');
  });

  it('drops both tools fields when toolChoice is none on the bridge path', async () => {
    const fetchMock = vi.fn(async () => messageResponse());
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await provider.chatCompletion({
      ...bridgeChatRequest,
      tools: [{ type: 'function', function: { name: 'get_weather' } }],
      toolChoice: 'none'
    });

    const body = sentBody(fetchMock);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('forwards translated tools and tool_choice on the streaming bridge body', async () => {
    const fetchMock = vi.fn(async () => sseResponse(bridgeSseFixture()));
    vi.stubGlobal('fetch', fetchMock);

    const events = await collectStream({
      ...bridgeChatRequest,
      tools: [{ type: 'function', function: { name: 'get_weather' } }],
      toolChoice: 'auto'
    });

    // The stream itself is unchanged; the translated tool fields ride the body.
    const final = (events.at(-1) as { data: BridgeChunk }).data;
    expect(final.choices[0].finish_reason).toBe('stop');

    const body = sentBody(fetchMock);
    // Missing `parameters` becomes an empty input_schema (Anthropic requires it).
    expect(body.tools).toEqual([{ name: 'get_weather', input_schema: {} }]);
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.stream).toBe(true);
  });

  it('joins system messages with blank lines and omits the system key when none exist', async () => {
    const fetchMock = vi.fn(async () => messageResponse());
    vi.stubGlobal('fetch', fetchMock);
    const provider = new AnthropicProvider();

    await provider.chatCompletion({
      model: 'anthropic/claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: bridgeCredential,
      messages: [
        { role: 'system', content: 'A' },
        { role: 'system', content: 'B' },
        { role: 'user', content: 'hello' }
      ]
    });
    expect(sentBody(fetchMock).system).toBe('A\n\nB');

    await provider.chatCompletion({
      model: 'anthropic/claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: bridgeCredential,
      messages: [{ role: 'user', content: 'hello' }]
    });
    expect(sentBody(fetchMock, 1)).not.toHaveProperty('system');
  });

  it('omits temperature when absent and passes an explicit maxTokens verbatim', async () => {
    const fetchMock = vi.fn(async () => messageResponse());
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await provider.chatCompletion({
      model: 'anthropic/claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: bridgeCredential,
      messages: [{ role: 'user', content: 'hello' }],
      maxTokens: 512
    });

    const body = sentBody(fetchMock);
    expect(body).not.toHaveProperty('temperature');
    expect(body.max_tokens).toBe(512);
  });

  it('maps the reasoning-effort ladder onto adaptive thinking + output_config.effort', async () => {
    const fetchMock = vi.fn(async () => messageResponse());
    vi.stubGlobal('fetch', fetchMock);
    const provider = new AnthropicProvider();
    const base = {
      model: 'anthropic/claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: bridgeCredential,
      messages: [{ role: 'user', content: 'hello' }]
    };

    // thinking.type.enabled + budget_tokens retired fleet-wide (live
    // 2026-10-25); every model demands adaptive + output_config.effort.
    await provider.chatCompletion({ ...base, reasoningEffort: 'high' });
    expect(sentBody(fetchMock).thinking).toEqual({ type: 'adaptive' });
    expect(sentBody(fetchMock).output_config).toEqual({ effort: 'high' });
    expect(sentBody(fetchMock).max_tokens).toBe(4096);

    await provider.chatCompletion({ ...base, reasoningEffort: 'medium' });
    expect(sentBody(fetchMock, 1).thinking).toEqual({ type: 'adaptive' });
    expect(sentBody(fetchMock, 1).output_config).toEqual({ effort: 'medium' });
    expect(sentBody(fetchMock, 1).max_tokens).toBe(4096);

    await provider.chatCompletion({ ...base, reasoningEffort: 'max', maxTokens: 100 });
    expect(sentBody(fetchMock, 2).output_config).toEqual({ effort: 'max' });
    // Adaptive thinking spends inside max_tokens — trivial caps get floored.
    expect(sentBody(fetchMock, 2).max_tokens).toBe(2048);

    await provider.chatCompletion({ ...base, reasoningEffort: 'low' });
    expect(sentBody(fetchMock, 3)).not.toHaveProperty('thinking');
    expect(sentBody(fetchMock, 3)).not.toHaveProperty('output_config');
    expect(sentBody(fetchMock, 3).max_tokens).toBe(4096);

    await provider.chatCompletion({ ...base, reasoningEffort: 'minimal', maxTokens: 512 });
    expect(sentBody(fetchMock, 4)).not.toHaveProperty('thinking');
    expect(sentBody(fetchMock, 4).max_tokens).toBe(512);
  });

  it('uses OAuth headers and wraps the system prompt on the chat bridge', async () => {
    const fetchMock = vi.fn(async () => messageResponse());
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await provider.chatCompletion({
      model: 'anthropic/claude-sonnet-5-5',
      providerModel: 'claude-sonnet-5-5',
      credential: { provider: 'anthropic', type: 'oauth', value: 'sk-ant-oat01-test' },
      messages: [
        { role: 'system', content: 'A' },
        { role: 'user', content: 'hello' }
      ]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-ant-oat01-test',
        'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20'
      })
    );
    expect(JSON.parse(String(init.body)).system).toEqual([
      { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." },
      { type: 'text', text: 'A' }
    ]);
  });

  it('translates the Messages SSE lifecycle into chat.completion.chunk events', async () => {
    const fetchMock = vi.fn(async () => sseResponse(bridgeSseFixture()));
    vi.stubGlobal('fetch', fetchMock);

    const events = await collectStream(bridgeChatRequest);
    const chunks = events.map((event) => (event as { data: BridgeChunk }).data);

    expect(chunks.map((chunk) => chunk.object)).toEqual([
      'chat.completion.chunk',
      'chat.completion.chunk',
      'chat.completion.chunk',
      'chat.completion.chunk'
    ]);
    expect(chunks[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }
    ]);
    expect(chunks[1].choices[0].delta).toEqual({ content: 'Hel' });
    expect(chunks[2].choices[0].delta).toEqual({ content: 'lo' });
    expect(chunks[3].choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    // Prompt tokens = input 12 + cache_read 5 + cache_creation 3.
    expect(chunks[3].usage).toEqual({ prompt_tokens: 20, completion_tokens: 7 });

    for (const chunk of chunks) {
      expect(chunk.id).toBe('msg_bridge_01');
      expect(chunk.model).toBe('claude-sonnet-5-5');
    }

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });

  it('maps thinking deltas onto reasoning_content chunks before the text', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        bridgeSseFixture([
          BRIDGE_SSE_FRAMES[0],
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"pondering"}}',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}',
          'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hel"}}',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"lo"}}',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}',
          BRIDGE_SSE_FRAMES[6],
          BRIDGE_SSE_FRAMES[7]
        ])
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const events = await collectStream(bridgeChatRequest);
    const deltas = events.map((event) => (event as { data: BridgeChunk }).data.choices[0].delta);

    expect(deltas).toEqual([
      { role: 'assistant', content: '' },
      { reasoning_content: 'pondering' },
      { content: 'Hel' },
      { content: 'lo' },
      {}
    ]);
  });

  it.each([
    ['max_tokens', 'length'],
    ['refusal', 'content_filter'],
    ['stop_sequence', 'stop']
  ] as const)('maps stream stop_reason %s to finish_reason %s', async (stopReason, finishReason) => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        bridgeSseFixture([
          ...BRIDGE_SSE_FRAMES.slice(0, 6),
          `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"${stopReason}","stop_sequence":null},"usage":{"output_tokens":7}}`,
          BRIDGE_SSE_FRAMES[7]
        ])
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const events = await collectStream(bridgeChatRequest);
    const final = (events.at(-1) as { data: BridgeChunk }).data;
    expect(final.choices[0].finish_reason).toBe(finishReason);
  });

  it('rejects with an Anthropic stream error when the SSE carries an error event', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        bridgeSseFixture([
          BRIDGE_SSE_FRAMES[0],
          'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
        ])
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(async () => {
      for await (const _event of new AnthropicProvider().streamChatCompletion(bridgeChatRequest)) {
        void _event;
      }
    }).rejects.toThrow('Anthropic stream error');
  });

  it('closes the stream politely when the SSE ends without message_stop', async () => {
    const fetchMock = vi.fn(async () => sseResponse(bridgeSseFixture(BRIDGE_SSE_FRAMES.slice(0, 6))));
    vi.stubGlobal('fetch', fetchMock);

    const truncated = await collectStream(bridgeChatRequest);
    const truncatedFinal = (truncated.at(-1) as { data: BridgeChunk }).data;
    expect(truncatedFinal.choices[0].finish_reason).toBe('stop');
    expect(countClosingChunks(truncated)).toBe(1);

    // The complete lifecycle closes exactly once too — no duplicate final.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(bridgeSseFixture()))
    );
    const complete = await collectStream(bridgeChatRequest);
    expect(countClosingChunks(complete)).toBe(1);
  });

  it('rejects a non-OK stream response without yielding chunks', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'bad model' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const events: unknown[] = [];
    await expect(async () => {
      for await (const event of new AnthropicProvider().streamChatCompletion(bridgeChatRequest)) {
        events.push(event);
      }
    }).rejects.toThrow('400');
    expect(events).toEqual([]);
  });
});

describe('listModels', () => {
  it('returns nothing from the OpenAI provider without a credential', async () => {
    const provider = new OpenAIProvider();
    await expect(provider.listModels({ credential: undefined })).resolves.toEqual([]);
  });

  it('maps the OpenAI models payload', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ id: 'gpt-5.6' }, { id: 'gpt-image-2' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const models = await provider.listModels({
      credential: { provider: 'openai', type: 'api-key', value: 'sk-test' }
    });

    expect(models).toEqual(['gpt-5.6', 'gpt-image-2']);
  });

  it('filters the OpenAI catalog to chat and image families', () => {
    expect(isChatOrImageModelId('gpt-5.6')).toBe(true);
    expect(isChatOrImageModelId('gpt-image-2')).toBe(true);
    expect(isChatOrImageModelId('chatgpt-4o-latest')).toBe(true);
    expect(isChatOrImageModelId('o4-mini')).toBe(true);

    expect(isChatOrImageModelId('text-embedding-3-large')).toBe(false);
    expect(isChatOrImageModelId('whisper-1')).toBe(false);
    expect(isChatOrImageModelId('tts-1-hd')).toBe(false);
    expect(isChatOrImageModelId('omni-moderation-latest')).toBe(false);
    expect(isChatOrImageModelId('dall-e-2')).toBe(false);
    expect(isChatOrImageModelId('gpt-3.5-turbo')).toBe(false);
    expect(isChatOrImageModelId('gpt-4.1-mini-2025-04-14')).toBe(false);
  });

  it('returns nothing from the Anthropic provider without a credential', async () => {
    const provider = new AnthropicProvider();
    await expect(provider.listModels({ credential: undefined })).resolves.toEqual([]);
  });

  it('maps the Anthropic models payload with OAuth headers', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ id: 'claude-opus-5' }, { id: 'claude-sonnet-4-7' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const models = await provider.listModels({
      credential: { provider: 'anthropic', type: 'oauth', value: 'sk-ant-oat01-test' }
    });

    expect(models).toEqual(['claude-opus-5', 'claude-sonnet-4-7']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-ant-oat01-test',
        'anthropic-version': '2023-06-01'
      })
    );
  });
});

describe('createDefaultProviders native Anthropic wiring', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function anthropicMessageResponse(model: string): Response {
    return new Response(
      JSON.stringify({
        id: `msg_${model}`,
        type: 'message',
        model,
        content: [{ type: 'text', text: 'ok' }],
        usage: { input_tokens: 5, output_tokens: 2 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }

  function messageRequest(providerModel: string, provider: string) {
    return {
      model: `${provider}/${providerModel}`,
      providerModel,
      credential: { provider, type: 'api-key' as const, value: `${provider}-fixture-key` },
      maxTokens: 64,
      messages: [{ role: 'user', content: 'hello' }]
    };
  }

  it('exposes native messages() on deepseek, kimi, and minimax when enabled', () => {
    const providers = createDefaultProviders({
      enableDeepseekProvider: true,
      enableKimiProvider: true,
      enableMinimaxProvider: true
    });

    for (const id of ['deepseek', 'kimi', 'minimax']) {
      expect(providers[id]?.messages, `${id} messages()`).toBeDefined();
      expect(providers[id]?.streamMessages, `${id} streamMessages()`).toBeDefined();
    }
  });

  it('honors deepseekAnthropicBaseUrl for the native messages endpoint', async () => {
    const fetchMock = vi.fn(async () => anthropicMessageResponse('deepseek-flash'));
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableDeepseekProvider: true,
      deepseekAnthropicBaseUrl: 'https://deepseek-anthropic.test/anthropic'
    });

    await providers['deepseek']!.messages!(messageRequest('deepseek-flash', 'deepseek'));

    expect(fetchMock).toHaveBeenCalledWith(
      'https://deepseek-anthropic.test/anthropic/v1/messages',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('derives the kimi CN anthropic twin from kimiBaseUrl through the real wiring', async () => {
    const fetchMock = vi.fn(async () => anthropicMessageResponse('kimi-k2.7-code'));
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableKimiProvider: true,
      kimiBaseUrl: 'https://api.moonshot.cn/v1'
    });

    await providers['kimi']!.messages!(messageRequest('kimi-k2.7-code', 'kimi'));

    // Trailing /v1 is stripped and /anthropic appended — the CN twin moves
    // with KIMI_BASE_URL without a separate override.
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.moonshot.cn/anthropic/v1/messages',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('honors minimaxAnthropicBaseUrl with the capitalized model id intact', async () => {
    const fetchMock = vi.fn(async () => anthropicMessageResponse('MiniMax-M3'));
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableMinimaxProvider: true,
      minimaxAnthropicBaseUrl: 'https://minimax-anthropic.test/anthropic'
    });

    await providers['minimax']!.messages!(messageRequest('MiniMax-M3', 'minimax'));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://minimax-anthropic.test/anthropic/v1/messages');
    expect(JSON.parse(String(init.body)).model).toBe('MiniMax-M3');
  });
});

describe('createDefaultProviders openai-compatible registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('registers nothing when enabled but unconfigured', () => {
    expect(createDefaultProviders({ enableOpenaiCompatibleProvider: true })).not.toHaveProperty(
      'openai-compatible'
    );
    expect(createDefaultProviders()).not.toHaveProperty('openai-compatible');
  });

  it('registers the bare provider for the env single endpoint', () => {
    const providers = createDefaultProviders({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1'
    });

    const provider = providers['openai-compatible'];
    expect(provider).toBeDefined();
    expect(provider!.id).toBe('openai-compatible');
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();
  });

  it('registers one namespaced provider per config-file endpoint', () => {
    const providers = createDefaultProviders({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [
        { name: 'groq' },
        { name: 'work-vllm', baseUrl: 'http://10.0.0.5:8000/v1', keyEnv: 'WORK_VLLM_API_KEY' }
      ]
    });

    expect(providers['openai-compatible:groq']!.id).toBe('openai-compatible:groq');
    expect(providers['openai-compatible:work-vllm']!.id).toBe('openai-compatible:work-vllm');
    expect(providers).not.toHaveProperty('openai-compatible');
  });

  it('routes the preset entry at the preset base URL', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_compat',
          model: 'openai/gpt-oss-120b',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [{ name: 'groq' }]
    });

    await providers['openai-compatible:groq']!.chatCompletion!({
      model: 'openai-compatible:groq/openai/gpt-oss-120b',
      providerModel: 'openai/gpt-oss-120b',
      credential: { provider: 'openai-compatible:groq', type: 'api-key', value: 'groq-key-fixture' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.groq.com/openai/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ authorization: 'Bearer groq-key-fixture' })
      })
    );
  });
});

describe('createDefaultProviders qoder registration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('omits the qoder provider unless enabled', () => {
    expect(createDefaultProviders()).not.toHaveProperty('qoder');
    expect(createDefaultProviders({ enableKimiProvider: true })).not.toHaveProperty('qoder');
  });

  it('registers qoder against the Forward API base URL when enabled', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_qoder',
          model: 'ultimate',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({ enableQoderProvider: true });
    const provider = providers['qoder'];
    expect(provider).toBeDefined();
    // The aggregator emulates Responses requests through chat completions.
    expect(provider!.responses).toBeUndefined();
    expect(provider!.chatCompletion).toBeDefined();
    expect(provider!.streamChatCompletion).toBeDefined();

    const response = await provider!.chatCompletion!({
      model: 'qoder/ultimate',
      providerModel: 'ultimate',
      credential: { provider: 'qoder', type: 'api-key', value: 'pt-fixture-pat' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('pong');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.qoder.com/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer pt-fixture-pat',
          'content-type': 'application/json'
        })
      })
    );
  });

  it('honors a custom qoderBaseUrl', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_qoder',
          model: 'ultimate',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const providers = createDefaultProviders({
      enableQoderProvider: true,
      qoderBaseUrl: 'https://qoder.example/api/'
    });

    await providers['qoder']!.chatCompletion!({
      model: 'qoder/ultimate',
      providerModel: 'ultimate',
      credential: { provider: 'qoder', type: 'api-key', value: 'pt-fixture-pat' },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(fetchMock.mock.calls[0][0]).toBe('https://qoder.example/api/chat/completions');
  });
});

// --- Audio input on the chat lane (audio roadmap Part C, C-1) ---------------
// openai is the reference dialect: verbatim input_audio b64+format, and the
// upstream audio-token meter surfaces through the hub usage.
describe('OpenAIProvider audio-input chat (Part C)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fixtureRequest = (content: unknown) => ({
    model: 'openai/gpt-audio-1.5',
    providerModel: 'gpt-audio-1.5',
    credential: {
      provider: 'openai',
      type: 'api-key' as const,
      value: 'sk-openai-test'
    },
    messages: [{ role: 'user' as const, content: content as never }]
  });

  it('declares supportsAudioInput and forwards the verbatim input_audio dialect (sync)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_audio_ref',
          model: 'gpt-audio-1.5',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'I heard the secret phrase.' },
              finish_reason: 'stop'
            }
          ],
          usage: {
            prompt_tokens: 55,
            completion_tokens: 9,
            prompt_tokens_details: { audio_tokens: 35 }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenAIProvider();
    expect(provider.supportsAudioInput).toBe(true);

    const result = await provider.chatCompletion(
      fixtureRequest([
        { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
        { type: 'audio', data: 'AAEC', format: 'wav' }
      ])
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'Describe everything you can hear in this audio clip.' },
      { type: 'input_audio', input_audio: { data: 'AAEC', format: 'wav' } }
    ]);
    expect(result.usage).toEqual({
      inputTokens: 55,
      outputTokens: 9,
      audioInputTokens: 35
    });
  });

  it('leaves plain-string message traffic byte-identical (back-compat)', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_plain',
          model: 'gpt-5.5',
          choices: [{ message: { content: 'ok' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenAIProvider();

    await provider.chatCompletion(fixtureRequest('hello'));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });
});
