import { useCallback, useEffect, useRef, useState } from 'react';
import type { CredentialInfo, ProviderInfo } from '@miaw-token/ai';
import { GatewayUnauthorizedError, type CredentialsPersistence, type GatewayClient } from '../api/client';

const GATEWAY_KEY_STORAGE = 'miaw.playground.gatewayKey';

export interface GatewayState {
  providers: ProviderInfo[];
  credentials: CredentialInfo[];
  persistence: CredentialsPersistence;
  loading: boolean;
  /** Set when the gateway rejected requests with 401 (keys configured). */
  unauthorized: boolean;
  loadError: string | undefined;
  gatewayKey: string;
  setGatewayKey: (key: string) => void;
  refresh: () => Promise<void>;
}

/**
 * Loads the provider catalog and credential status from the gateway. The
 * gateway key is optional — only needed when AGGREGATOR_API_KEYS is configured
 * on the server — and is remembered in localStorage.
 */
export function useGateway(client: GatewayClient): GatewayState {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [credentials, setCredentials] = useState<CredentialInfo[]>([]);
  const [persistence, setPersistence] = useState<CredentialsPersistence>({ persistent: false });
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [gatewayKey, setKey] = useState(() => localStorage.getItem(GATEWAY_KEY_STORAGE) ?? '');
  const clientRef = useRef(client);
  clientRef.current = client;

  // Synced eagerly (not in an effect) so a refresh triggered in the same
  // handler as a key change already sees the new key.
  clientRef.current.apiKey = gatewayKey || undefined;

  const setGatewayKey = useCallback((key: string) => {
    clientRef.current.apiKey = key || undefined;
    setKey(key);
    if (key) {
      localStorage.setItem(GATEWAY_KEY_STORAGE, key);
    } else {
      localStorage.removeItem(GATEWAY_KEY_STORAGE);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [nextProviders, report] = await Promise.all([
        clientRef.current.listProviders(),
        clientRef.current.listCredentials()
      ]);
      setProviders(nextProviders);
      setCredentials(report.credentials);
      setPersistence(report.persistence);
      setUnauthorized(false);
      setLoadError(undefined);
    } catch (error) {
      if (error instanceof GatewayUnauthorizedError) {
        setUnauthorized(true);
      } else {
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    providers,
    credentials,
    persistence,
    loading,
    unauthorized,
    loadError,
    gatewayKey,
    setGatewayKey,
    refresh
  };
}
