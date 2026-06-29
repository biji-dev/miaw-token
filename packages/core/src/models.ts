import type { ModelDefinition, ModelRegistry } from './types.js';

export class StaticModelRegistry implements ModelRegistry {
  private readonly models: ModelDefinition[];

  constructor(models: ModelDefinition[]) {
    this.models = models;
  }

  list(): ModelDefinition[] {
    return [...this.models];
  }

  resolve(model: string): ModelDefinition | undefined {
    return this.models.find((definition) => definition.id === model || definition.target === model);
  }
}

export function createDefaultModelRegistry(): ModelRegistry {
  return new StaticModelRegistry([
    {
      id: 'coding-fast',
      provider: 'openai',
      providerModel: 'gpt-5.5',
      target: 'openai/gpt-5.5',
      displayName: 'Coding Fast'
    },
    {
      id: 'openai/gpt-5.5',
      provider: 'openai',
      providerModel: 'gpt-5.5',
      displayName: 'GPT 5.5'
    },
    {
      id: 'anthropic/claude-sonnet-4-5',
      provider: 'anthropic',
      providerModel: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5'
    },
    {
      id: 'anthropic/claude-opus-4-8',
      provider: 'anthropic',
      providerModel: 'claude-opus-4-8',
      displayName: 'Claude Opus 4.8'
    }
  ]);
}
