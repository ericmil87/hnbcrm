import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import { AlertTriangle, KeyRound, Loader2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { SEO } from "@/components/SEO";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { EmailEntryCard } from "@/components/auth/EmailEntryCard";
import { cn } from "@/lib/utils";
import {
  ACCESS_LEVEL_COPY,
  consentErrorMessage,
  defaultLevel,
  parseConsentParams,
  type OAuthAccessLevel,
} from "@/lib/oauthConsent";

export type OAuthConsentInfo = {
  clientName: string;
  redirectHost: string;
  loopback: boolean;
  levels: OAuthAccessLevel[];
  organizations: { organizationId: string; name: string }[];
};

export interface OAuthConsentPageViewProps {
  /** `loading` = auth or request still loading; `invalid` = bad or expired request; `signin` = needs to sign in. */
  status: "loading" | "invalid" | "signin" | "ready";
  info?: OAuthConsentInfo;
  organizationId: string;
  level: OAuthAccessLevel;
  busy: boolean;
  error: string | null;
  onOrganizationChange: (organizationId: string) => void;
  onLevelChange: (level: OAuthAccessLevel) => void;
  onApprove: () => void;
  onDeny: () => void;
  /** Rendered when `status` is `signin` (the e-mail entry card in the real page). */
  signIn?: React.ReactNode;
}

export function OAuthConsentPageView({
  status,
  info,
  organizationId,
  level,
  busy,
  error,
  onOrganizationChange,
  onLevelChange,
  onApprove,
  onDeny,
  signIn,
}: OAuthConsentPageViewProps) {
  let body: React.ReactNode;
  if (status === "loading") {
    body = (
      <div className="flex justify-center py-4 text-text-muted" role="status" aria-label="Carregando">
        <Loader2 size={24} className="animate-spin" aria-hidden="true" />
      </div>
    );
  } else if (status === "invalid" || !info) {
    body = (
      <p className="text-center text-text-primary">
        Este pedido de conexão não vale mais. Volte ao aplicativo que você estava usando e tente conectar de novo.
      </p>
    );
  } else if (status === "signin") {
    body = (
      <>
        <p className="mb-4 text-center text-text-primary">
          Entre na sua conta para conectar <strong>{info.clientName}</strong> ao HNBCRM.
        </p>
        {signIn}
      </>
    );
  } else if (info.organizations.length === 0) {
    body = (
      <p className="text-center text-text-primary">
        Para conectar um agente, você precisa poder gerenciar chaves de integração em alguma organização. Peça a um
        administrador.
      </p>
    );
  } else {
    body = (
      <div className="flex flex-col gap-5">
        <div className="text-center">
          <KeyRound size={28} className="mx-auto mb-3 text-brand-500" aria-hidden="true" />
          <h2 className="text-lg font-semibold text-text-primary">
            {info.clientName} quer acessar o seu HNBCRM
          </h2>
          <p className="mt-1 text-sm text-text-secondary">
            Depois de permitir, você volta para <strong>{info.redirectHost}</strong>.
          </p>
        </div>

        {info.loopback && (
          <p className="flex gap-2 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden="true" />
            <span>O retorno vai para um programa no seu computador. Só continue se foi você que pediu esta conexão agora.</span>
          </p>
        )}

        {info.organizations.length > 1 ? (
          <Select
            label="Organização"
            value={organizationId}
            onValueChange={onOrganizationChange}
            options={info.organizations.map((o) => ({ value: o.organizationId, label: o.name }))}
          />
        ) : (
          <p className="text-sm text-text-secondary">
            Organização: <strong className="text-text-primary">{info.organizations[0].name}</strong>
          </p>
        )}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-text-primary">O que o agente pode fazer</legend>
          {info.levels.map((l) => (
            <label
              key={l}
              className={cn(
                "flex cursor-pointer gap-3 rounded-field border p-3",
                l === level ? "border-brand-500 bg-brand-500/10" : "border-border-subtle",
              )}
            >
              <input
                type="radio"
                name="oauth-level"
                value={l}
                checked={l === level}
                onChange={() => onLevelChange(l)}
                className="mt-1"
              />
              <span>
                <span className="block text-sm font-medium text-text-primary">{ACCESS_LEVEL_COPY[l].label}</span>
                <span className="block text-sm text-text-secondary">{ACCESS_LEVEL_COPY[l].description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <p className="text-xs text-text-muted">
          O agente age em seu nome, como um agente, e aparece em Configurações › Chaves de integração, onde você pode
          revogar o acesso a qualquer momento.
        </p>

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button size="lg" className="w-full sm:flex-1" loading={busy} disabled={busy || !organizationId} onClick={onApprove}>
            Permitir
          </Button>
          <Button variant="secondary" size="lg" className="w-full sm:flex-1" disabled={busy} onClick={onDeny}>
            Cancelar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen supports-[height:100dvh]:min-h-[100dvh] items-center justify-center overflow-y-auto bg-gradient-to-b from-surface-overlay to-surface-base px-4 py-8">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <BrandLogo size="xl" decorative className="mx-auto mb-3" />
          <h1 className="font-display text-2xl font-bold text-text-primary">Conectar agente</h1>
        </div>
        <div className="rounded-card border border-border-subtle bg-surface-raised p-5 shadow-card sm:p-6">
          <div aria-live="polite">
            {body}
            {error && (
              <p role="alert" className="mt-3 text-center text-sm text-semantic-error">
                {error}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * `/oauth/consentir`: the person approves (or not) an AI agent asking for access through OAuth (`convex/oauth.ts`).
 * `/oauth/authorize` sends the browser here with the request in the query string. Nothing is granted on load: only
 * "Permitir" creates the code, and the backend re-checks the whole request and the person's right to connect.
 */
export function OAuthConsentPage() {
  const [searchParams] = useSearchParams();
  const params = useMemo(() => parseConsentParams(searchParams), [searchParams]);
  const { isAuthenticated, isLoading } = useConvexAuth();
  const info = useQuery(api.oauth.describeAuthorization, params ? params : "skip");
  const approve = useAction(api.oauth.approveAuthorization);
  const deny = useAction(api.oauth.denyAuthorization);
  const [organizationId, setOrganizationId] = useState("");
  const [level, setLevel] = useState<OAuthAccessLevel>("readOnly");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The request (state, code challenge) stays out of the Referer of the next navigation.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    if (!info) return;
    setLevel((current) => (info.levels.includes(current) ? current : defaultLevel(info.levels)));
    setOrganizationId((current) =>
      info.organizations.some((o) => o.organizationId === current) ? current : (info.organizations[0]?.organizationId ?? ""),
    );
  }, [info]);

  const run = (call: () => Promise<{ redirectUrl: string }>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    call()
      .then(({ redirectUrl }) => window.location.assign(redirectUrl))
      .catch((e: unknown) => {
        setError(consentErrorMessage(e));
        setBusy(false);
      });
  };

  let status: OAuthConsentPageViewProps["status"];
  if (!params || info === null) status = "invalid";
  else if (isLoading || info === undefined) status = "loading";
  else if (!isAuthenticated) status = "signin";
  else status = "ready";

  return (
    <>
      <SEO title="Conectar agente" description="Autorize um agente de IA a acessar o seu HNBCRM." noindex />
      <OAuthConsentPageView
        status={status}
        info={info ?? undefined}
        organizationId={organizationId}
        level={level}
        busy={busy}
        error={error}
        onOrganizationChange={setOrganizationId}
        onLevelChange={setLevel}
        onApprove={() =>
          params &&
          run(() =>
            approve({ ...params, organizationId: organizationId as Id<"organizations">, level }),
          )
        }
        onDeny={() => params && run(() => deny(params))}
        signIn={<EmailEntryCard compact />}
      />
    </>
  );
}
