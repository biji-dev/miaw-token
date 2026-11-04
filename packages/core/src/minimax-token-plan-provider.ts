import {
  assertMinimaxCredential,
  createMinimaxHeaders,
  MinimaxProvider,
  type MinimaxProviderOptions
} from './minimax-provider.js';
import type { ProviderKeyStatus, ProviderModelListRequest } from './types.js';

export const MINIMAX_TOKEN_PLAN_PROVIDER_ID = 'minimax-token-plan';
// The flash id this twin carries beside the PAYG pair. History: curated as
// the Token-Plan-ONLY `MiniMax-M3.1-Flash-Preview` (live 2026-10-06 — 200
// under the Subscription Key, 400 unknown-model under the PAYG key, never on
// /models, so listModels() appended it); upstream renamed it and 2026-11-04
// (M4 sweep) it lists as `MiniMax-M3.1-Flash` on BOTH plans' /models
// (probed under both keys) — the token-plan-only invariant and the append
// are retired, the curated allowlist keeps carrying it, and chat pins green
// on the PAYG key (the Subscription-Key pin sits behind the plan's 402 2067
// window that day). Case-insensitive only with the full MiniMax- prefix
// (bare M3.1-Flash → 400 2013).
export const MINIMAX_TOKEN_PLAN_FLASH_MODEL = 'MiniMax-M3.1-Flash';
// The PAYG curated pair plus the flash id — the subscription covers the full
// non-video lineup, so the M2.7 partner stays routable here for subscribers
// who do not keep PAYG credits.
export const MINIMAX_TOKEN_PLAN_CURATED_MODELS = [
  'MiniMax-M3',
  'MiniMax-M2.7',
  MINIMAX_TOKEN_PLAN_FLASH_MODEL
];
// Quota-window snapshot endpoint (M Plan FAQ "Method 3"; live 2026-10-06).
// NOTE: it lives on www.minimax.io, NOT the api.minimax.io chat host, and is
// the only surface that reports the 5-hour rolling + weekly window state.
export const MINIMAX_TOKEN_PLAN_REMAINS_URL = 'https://www.minimax.io/v1/token_plan/remains';

const MINIMAX_TOKEN_PLAN_CREDENTIAL_HINT =
  'MiniMax Token Plan credentials are missing. Set MINIMAX_TOKEN_PLAN_API_KEY to the ' +
  'Subscription Key from platform.minimax.io (Account → Billing → Token Plan — not the ' +
  'pay-as-you-go API Key) before using this provider (see docs/MINIMAX-GUIDE.md).';

export interface MinimaxTokenPlanProviderOptions extends MinimaxProviderOptions {
  /** Quota-remains endpoint override (defaults to https://www.minimax.io/v1/token_plan/remains). */
  remainsUrl?: string;
}

interface TokenPlanRemains {
  end_time?: number;
  weekly_end_time?: number;
  current_interval_remaining_percent?: number;
  current_weekly_remaining_percent?: number;
}

type FetchLike = typeof fetch;

/**
 * MiniMax Token Plan (Subscription Key) twin of {@link MinimaxProvider} — the
 * zai-subscription/zai-web precedent applied to MiniMax's key-type split.
 * Same base URLs, same protocol, same SSE shapes (verified live 2026-10-06,
 * docs/MINIMAX-TOKEN-PLAN-RESEARCH.md); only the id, the credential hint,
 * the curated catalog (carries MiniMax-M3.1-Flash beside the PAYG pair),
 * and the quota keyStatus surface differ. Errors — including window
 * exhaustion (documented code 2056) — surface verbatim like the PAYG twin.
 * Tool wiring (bodies, parser passthrough, `supportsTools`) is inherited
 * unchanged from {@link MinimaxProvider}.
 */
export class MinimaxTokenPlanProvider extends MinimaxProvider {
  readonly id = MINIMAX_TOKEN_PLAN_PROVIDER_ID;
  private readonly remainsUrl: string;
  private readonly tokenPlanFetch: FetchLike;

  constructor(options: MinimaxTokenPlanProviderOptions = {}) {
    super({ ...options, credentialHint: MINIMAX_TOKEN_PLAN_CREDENTIAL_HINT });
    this.remainsUrl = (options.remainsUrl ?? MINIMAX_TOKEN_PLAN_REMAINS_URL).replace(/\/+$/, '');
    this.tokenPlanFetch = options.fetch ?? fetch;
  }

  /**
   * Plain /models passthrough — no override. (2026-10-06 → 2026-11-04: an
   * override here used to append the then-Token-Plan-only
   * MiniMax-M3.1-Flash-Preview because /models never listed it; upstream
   * renamed the id and both plans' /models now list MiniMax-M3.1-Flash
   * natively, so the inherited parent listing is already correct — see
   * MINIMAX_TOKEN_PLAN_FLASH_MODEL.)
   */

  /**
   * Live 200 shape: model_remains[0] holds the shared "general" pool with the
   * 5-hour rolling window (end_time epoch ms, remaining percent) and the
   * weekly window side by side; base_resp mirrors the chat envelope.
   */
  async keyStatus(request: ProviderModelListRequest): Promise<ProviderKeyStatus> {
    const credential = assertMinimaxCredential(
      request.credential,
      MINIMAX_TOKEN_PLAN_CREDENTIAL_HINT
    );
    const response = await this.tokenPlanFetch(this.remainsUrl, {
      headers: createMinimaxHeaders(credential)
    });

    if (!response.ok) {
      throw new Error(
        `Minimax token plan key status failed (${response.status}): ${await response.text()}`
      );
    }

    const data = (await response.json()) as { model_remains?: TokenPlanRemains[] };
    const remains = data.model_remains?.[0] ?? {};

    return {
      usage: percentUsed(remains.current_interval_remaining_percent),
      limit: 100,
      detail: formatWindowDetail(remains)
    };
  }
}

function percentUsed(remainingPercent: number | undefined): number {
  if (typeof remainingPercent !== 'number') {
    return 0;
  }
  return Math.max(0, Math.min(100, 100 - remainingPercent));
}

/** "5h window 99% left (resets …) · weekly 99% left (resets …)". */
function formatWindowDetail(remains: TokenPlanRemains): string | undefined {
  const interval = remains.current_interval_remaining_percent;
  const weekly = remains.current_weekly_remaining_percent;
  if (interval === undefined && weekly === undefined) {
    return undefined;
  }

  const parts: string[] = [];
  if (interval !== undefined) {
    parts.push(`5h window ${interval}% left${resetSuffix(remains.end_time)}`);
  }
  if (weekly !== undefined) {
    parts.push(`weekly ${weekly}% left${resetSuffix(remains.weekly_end_time)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function resetSuffix(endTime: number | undefined): string {
  if (typeof endTime !== 'number' || endTime <= 0) {
    return '';
  }
  const reset = new Date(endTime);
  return ` (resets ${reset.toISOString().replace('T', ' ').slice(0, 16)} UTC)`;
}
