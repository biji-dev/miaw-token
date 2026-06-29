import { Aggregator, type AggregatorOptions, type OpenAIChatCompletionRequest } from '@miaw-token/core';

export interface MiawTokenClientOptions extends AggregatorOptions {
  gatewayApiKey: string;
}

export class MiawTokenClient {
  private readonly aggregator: Aggregator;
  private readonly gatewayApiKey: string;

  readonly chatCompletions = {
    create: (body: OpenAIChatCompletionRequest) =>
      this.aggregator.createChatCompletion({
        authToken: this.gatewayApiKey,
        body
      })
  };

  constructor(options: MiawTokenClientOptions) {
    this.gatewayApiKey = options.gatewayApiKey;
    this.aggregator = new Aggregator(options);
  }
}
