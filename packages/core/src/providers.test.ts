import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from './providers.js';

describe('OpenAIProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
});
