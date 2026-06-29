import { jwtVerify } from 'jose';
import type { GatewayAuthenticator } from './types.js';

export class LocalApiKeyAuthenticator implements GatewayAuthenticator {
  private readonly apiKeys: Set<string>;

  constructor(apiKeys: string[] = []) {
    this.apiKeys = new Set(apiKeys);
  }

  authenticate(authToken: string | undefined): boolean {
    if (this.apiKeys.size === 0) {
      return true;
    }

    return Boolean(authToken && this.apiKeys.has(authToken));
  }
}

export interface JwtGatewayAuthenticatorOptions {
  sharedSecret: string;
  issuer?: string;
  audience?: string;
}

export class JwtGatewayAuthenticator implements GatewayAuthenticator {
  private readonly secret: Uint8Array;
  private readonly issuer?: string;
  private readonly audience?: string;

  constructor(options: JwtGatewayAuthenticatorOptions) {
    this.secret = new TextEncoder().encode(options.sharedSecret);
    this.issuer = options.issuer;
    this.audience = options.audience;
  }

  async authenticate(authToken: string | undefined): Promise<boolean> {
    if (!authToken) {
      return false;
    }

    try {
      await jwtVerify(authToken, this.secret, {
        issuer: this.issuer,
        audience: this.audience
      });
      return true;
    } catch {
      return false;
    }
  }
}
