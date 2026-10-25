export class AggregatorError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, options: { code: string; statusCode: number }) {
    super(message);
    this.name = new.target.name;
    this.code = options.code;
    this.statusCode = options.statusCode;
  }
}

export class AuthError extends AggregatorError {
  constructor(message = 'Missing or invalid gateway API key') {
    super(message, { code: 'invalid_api_key', statusCode: 401 });
  }
}

export class ProviderCredentialMissingError extends AggregatorError {
  constructor(message: string) {
    super(message, { code: 'missing_provider_credentials', statusCode: 401 });
  }
}

export class ModelNotFoundError extends AggregatorError {
  constructor(model: string) {
    super(`Model not found: ${model}`, { code: 'model_not_found', statusCode: 404 });
  }
}

export class ProviderUnavailableError extends AggregatorError {
  constructor(provider: string) {
    super(`Provider unavailable: ${provider}`, {
      code: 'provider_unavailable',
      statusCode: 503
    });
  }
}

export class ProviderDisabledError extends AggregatorError {
  constructor(provider: string) {
    super(
      `Provider disabled: ${provider} is switched off at runtime — ` +
        `re-enable it via PUT /v1/ai/providers/${provider}/enabled`,
      { code: 'provider_disabled', statusCode: 409 }
    );
  }
}

export class UnsupportedOperationError extends AggregatorError {
  constructor(operation: string) {
    super(`Unsupported operation: ${operation}`, {
      code: 'unsupported_operation',
      statusCode: 400
    });
  }
}

export class InvalidRequestError extends AggregatorError {
  constructor(message: string) {
    super(message, { code: 'invalid_request', statusCode: 400 });
  }
}
