// Endpoint-chain resolution + cross-route fallback.
//
// Two entry points build a ResolvedRoute[]:
//   - resolvePlatformChain: the platform's own keys (OpenCode Go -> OpenRouter),
//     with the ZDR double-lock always applied on the OpenRouter hop.
//   - resolveByoRoute: a single route from an org's own provider/key (no fallback
//     to platform keys — the org pays its own bill).
//
// chatWithFallback then walks a chain, advancing to the next route on quota /
// availability failures and propagating everything else.

import {
  LlmEndpoint,
  LlmHttpError,
  NormalizedRequest,
  NormalizedResponse,
} from "./types";
import {
  OPENROUTER_ONLY_MODELS,
  OPENROUTER_USAGE_BODY,
  OPENROUTER_ZDR_PROVIDER_BODY,
  ProviderId,
  resolveModelId,
  routeInfo,
} from "./registry";
import { chatWithRetry, isUpstreamMislabeled400 } from "./openaiCompatible";
import { platformLlmFailureTag } from "../platformSentinel";
import { assertOutboundUrl } from "../outboundUrl";

const BASE_URLS: Partial<Record<ProviderId, string>> = {
  "opencode-go": "https://opencode.ai/zen/go/v1",
  openrouter: "https://openrouter.ai/api/v1",
  openai: "https://api.openai.com/v1",
};

export interface ResolvedRoute {
  endpoint: LlmEndpoint;
  providerId: string;
  model: string; // resolved (provider-specific) id
  canonicalModel: string;
  zdr: ReturnType<typeof routeInfo>;
  extraBody?: Record<string, unknown>;
  /** Rota com a chave da PLATAFORMA (resolvePlatformChain); BYO nunca tem. */
  platform?: true;
}

function makeRoute(
  providerId: ProviderId,
  baseUrl: string,
  apiKey: string,
  canonicalModel: string,
  extra?: { extraBody?: Record<string, unknown>; extraHeaders?: Record<string, string> }
): ResolvedRoute {
  return {
    endpoint: { providerId, baseUrl, apiKey, extraHeaders: extra?.extraHeaders },
    providerId,
    model: resolveModelId(canonicalModel, providerId),
    canonicalModel,
    zdr: routeInfo(providerId, canonicalModel),
    extraBody: extra?.extraBody,
  };
}

// Platform chain: OpenCode Go first (if its key is present), then OpenRouter
// (only if OPENROUTER_API_KEY exists) with the ZDR double-lock always on. Absent
// the OpenRouter key, the chain is OpenCode Go only — the fallback path is
// implemented but inactive.
export function resolvePlatformChain(
  canonicalModel: string,
  env: { opencodeGoKey?: string; openrouterKey?: string }
): ResolvedRoute[] {
  const chain: ResolvedRoute[] = [];
  if (env.opencodeGoKey && !OPENROUTER_ONLY_MODELS.includes(canonicalModel)) {
    chain.push({ ...makeRoute("opencode-go", BASE_URLS["opencode-go"]!, env.opencodeGoKey, canonicalModel), platform: true });
  }
  if (env.openrouterKey) {
    chain.push({
      ...makeRoute("openrouter", BASE_URLS.openrouter!, env.openrouterKey, canonicalModel, {
        extraBody: { ...OPENROUTER_ZDR_PROVIDER_BODY, ...OPENROUTER_USAGE_BODY },
      }),
      platform: true,
    });
  }
  return chain;
}

/**
 * Alerta de plataforma (convex/platformSentinel.ts): se alguma rota da
 * OpenRouter com a chave da PLATAFORMA recusou por chave (401) ou crédito
 * (402), prefixa o erro final com o marcador lido em `agentRuns.internalFinishRun`
 * (`parsePlatformLlmFailure`). Não muda tipo nem status do erro; BYO nunca entra.
 * O OpenCode Go fica de fora: ele usa 402/403 para cota esgotada do plano. O
 * 403 da OpenRouter também fica de fora: ela o usa para entrada barrada pela
 * moderação ou modelo restrito (o texto do cliente decide) — chave revogada é
 * coberta pela sonda periódica de `/key`.
 */
export function tagPlatformLlmFailure(err: unknown, failures: { route: ResolvedRoute; error: unknown }[]): unknown {
  const hit = failures.find(
    (f) =>
      f.route.platform === true &&
      f.route.providerId === "openrouter" &&
      f.error instanceof LlmHttpError &&
      (f.error.status === 401 || f.error.status === 402)
  );
  if (!hit || !(err instanceof Error)) return err;
  const tag = platformLlmFailureTag((hit.error as LlmHttpError).status);
  if (!err.message.startsWith(tag)) err.message = tag + err.message;
  return err;
}

/**
 * Esforço de raciocínio, só nas rotas OpenRouter (`reasoning.effort` é parâmetro
 * deles; os outros providers ignorariam ou recusariam). Os modelos de raciocínio
 * gastam o `max_tokens` PENSANDO: medido em 19/09/2026, o turno de follow-up do
 * atendente consumiu 3000/3000 tokens e a mensagem saiu cortada no meio.
 */
export function withReasoningEffort(
  routes: ResolvedRoute[],
  effort: "low" | "medium" | "high"
): ResolvedRoute[] {
  return routes.map((route) =>
    route.providerId === "openrouter"
      ? { ...route, extraBody: { ...route.extraBody, reasoning: { effort } } }
      : route
  );
}

/**
 * Raciocínio DESLIGADO (`reasoning.enabled:false`), só nas rotas OpenRouter.
 * Para tarefas mecânicas (tradução) em que pensar só gasta o `max_tokens`:
 * medido em 06/11/2026 no `deepseek-flash-latest`, uma mensagem de ~260
 * caracteres gastou 609 tokens pensando com `effort:"low"` (teto da tradução
 * era ~238, a resposta saía cortada) e 0 com `enabled:false` (73 no total).
 */
export function withoutReasoning(routes: ResolvedRoute[]): ResolvedRoute[] {
  return routes.map((route) =>
    route.providerId === "openrouter"
      ? { ...route, extraBody: { ...route.extraBody, reasoning: { enabled: false } } }
      : route
  );
}

// BYO: a single route from the org's own credentials. No platform fallback.
export function resolveByoRoute(
  byo: { provider: string; baseUrl?: string; apiKey: string },
  canonicalModel: string
): ResolvedRoute {
  const provider = byo.provider as ProviderId;
  if (provider === "anthropic") {
    throw new Error("Adapter Anthropic ainda não disponível");
  }
  if (provider === "custom") {
    if (!byo.baseUrl) throw new Error("baseUrl é obrigatória para provider 'custom'");
    // Valor salvo antes da validação no `aiSettings` também passa pela regra.
    assertOutboundUrl(byo.baseUrl, "Base URL do provider custom");
    return makeRoute("custom", byo.baseUrl, byo.apiKey, canonicalModel);
  }
  const baseUrl = BASE_URLS[provider];
  if (!baseUrl) {
    throw new Error(`Provider BYO desconhecido: ${byo.provider}`);
  }
  const extraBody =
    provider === "openrouter"
      ? { ...OPENROUTER_ZDR_PROVIDER_BODY, ...OPENROUTER_USAGE_BODY }
      : undefined;
  return makeRoute(provider, baseUrl, byo.apiKey, canonicalModel, { extraBody });
}

// O OpenCode Go devolve 400 "Request is missing x-opencode-session" (desde 09/2026,
// a doc do Go restringe o uso a agente de código): é erro DO ELO, não do pedido,
// então avança ao próximo. Só esta frase; os demais 400 seguem propagando.
function isOpencodeSessionRejection(err: unknown): boolean {
  return err instanceof LlmHttpError && err.status === 400 && /x-opencode-session/i.test(err.message);
}

// Advance to the next route on quota/availability failures: OpenCode Go signals
// tier exhaustion with 4xx quota codes (429/402/403), plus any 5xx / timeout,
// plus o 400 "Upstream request failed" mal-rotulado (transitório — E2E provou).
// Other 4xx (400 bad request genuíno, 401 auth) propagate immediately.
function shouldFallover(err: unknown): boolean {
  if (err instanceof LlmHttpError) {
    return (
      err.status === 429 ||
      err.status === 402 ||
      err.status === 403 ||
      err.status >= 500 ||
      isUpstreamMislabeled400(err) ||
      isOpencodeSessionRejection(err)
    );
  }
  // Network / timeout wrapped as a plain Error -> try the next route.
  return err instanceof Error;
}

export async function chatWithFallback(
  routes: ResolvedRoute[],
  req: Omit<NormalizedRequest, "model">,
  opts?: { timeoutMs?: number; maxAttempts?: number; signal?: AbortSignal }
): Promise<NormalizedResponse & { usedRoute: ResolvedRoute }> {
  if (routes.length === 0) throw new Error("Nenhuma rota LLM disponível");
  let lastErr: unknown;
  const failures: { route: ResolvedRoute; error: unknown }[] = [];
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    const fullReq: NormalizedRequest = {
      ...req,
      model: route.model,
      extraBody: { ...(req.extraBody ?? {}), ...(route.extraBody ?? {}) },
    };
    try {
      const res = await chatWithRetry(route.endpoint, fullReq, {
        timeoutMs: opts?.timeoutMs,
        maxAttempts: opts?.maxAttempts ?? 2,
        signal: opts?.signal,
      });
      return { ...res, usedRoute: route };
    } catch (e) {
      lastErr = e;
      failures.push({ route, error: e });
      const isLast = i === routes.length - 1;
      if (!shouldFallover(e) || opts?.signal?.aborted) throw tagPlatformLlmFailure(e, failures);
      // Cadeia esgotada: o erro que sobe é o do PRIMEIRO elo (o motivo real, ex.:
      // 429 do modelo principal); o do último costuma ser ruído de elo
      // secundário (foi o que escondeu o 429 em 19/09/2026).
      if (isLast) throw tagPlatformLlmFailure(failures[0].error, failures);
      // else: try the next route in the chain
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Todas as rotas LLM falharam");
}
