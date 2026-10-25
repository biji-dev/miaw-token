import type { CredentialInfo, ProviderId, ProviderInfo } from '@miaw-token/ai';
import { CompanyIcon } from '../ui/brand-icons';
import type { Company } from '../ui/providers';
import { SurfaceCard, type TestState } from './SurfaceCard';

export type { TestState } from './SurfaceCard';

export interface CompanyDetailProps {
  company: Company;
  platforms: ProviderInfo[];
  credentialFor: (id: ProviderId) => CredentialInfo | undefined;
  busy: Set<string>;
  toggling: Set<string>;
  tests: Record<string, TestState>;
  errors: Record<string, string>;
  manualLogin: { provider: string; url: string } | undefined;
  onBack: () => void;
  onStartOAuth: (provider: ProviderInfo) => Promise<void>;
  onSaveKey: (provider: ProviderInfo, value: string) => Promise<void>;
  onRemoveKey: (provider: ProviderInfo) => Promise<void>;
  onTest: (provider: ProviderInfo) => Promise<void>;
  onSetEnabled: (provider: ProviderInfo, enabled: boolean) => Promise<void>;
  onResetEnabled: (provider: ProviderInfo) => Promise<void>;
}

/**
 * The right pane of the Connect screen: every connection surface one
 * provider offers — API key, subscription/OAuth plan, CLI or web bridge —
 * as a stack of config cards (see SurfaceCard).
 */
export function CompanyDetail({
  company,
  platforms,
  credentialFor,
  busy,
  toggling,
  tests,
  errors,
  manualLogin,
  onBack,
  ...surfaceHandlers
}: CompanyDetailProps) {
  const enabled = platforms.filter((platform) => platform.enabled);
  const connected = enabled.filter((platform) => platform.credentialConfigured).length;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="connector-detail">
      <div className="flex items-center gap-3 border-b border-edge px-4 py-3 lg:px-6">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to provider list"
          className="rounded-md p-1.5 text-ink-mute transition hover:bg-ink/5 hover:text-ink lg:hidden"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        <CompanyIcon company={company.id} className="h-8 w-8 shrink-0 text-ink-soft" />
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold tracking-tight text-ink">
            {company.displayName}
          </h2>
          <p className="text-2xs text-ink-faint">
            {connected} of {enabled.length} surface{enabled.length === 1 ? '' : 's'} connected
          </p>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-3 px-4 py-4 lg:px-6">
          {platforms.map((platform) => (
            <SurfaceCard
              key={platform.id}
              provider={platform}
              credential={credentialFor(platform.id)}
              busy={busy.has(platform.id)}
              toggling={toggling.has(platform.id)}
              test={tests[platform.id]}
              error={errors[platform.id]}
              manualLogin={manualLogin?.provider === platform.id ? manualLogin.url : undefined}
              {...surfaceHandlers}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
