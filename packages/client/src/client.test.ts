import { describe, expect, it } from 'vitest';
import { MiawTokenClient } from './index.js';

describe('MiawTokenClient', () => {
  it('embeds the aggregator without running HTTP', async () => {
    const client = new MiawTokenClient({
      gatewayApiKey: 'local-key',
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_test',
              model: request.model,
              content: 'embedded response'
            };
          }
        }
      }
    });

    const response = await client.chatCompletions.create({
      model: 'coding-fast',
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.choices[0]?.message.content).toBe('embedded response');
  });
});
