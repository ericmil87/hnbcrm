/**
 * "Gerar perfil com IA" (módulo `catalog`): sugere, para até 20 produtos por
 * clique, valores do vocabulário de perfil a partir do nome, descrição,
 * categoria, etiquetas e atributos. NÃO grava: a pessoa revisa e aceita pela
 * `catalog.applyProfiles`. Gates antes do modelo: `catalog: manage` + conta com
 * e-mail, módulo ligado, IA ativa (com LGPD), vocabulário e `aiSpend.internalSpendGate`
 * (modo leitura do plano e teto de gastos, o mesmo das demais IAs sob demanda).
 * Custo em `agentRuns` (`catalog_profile`), sem texto de produto.
 */
import { ConvexError, v } from "convex/values";
import { action, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAccountWithEmail, requireAuth } from "./lib/auth";
import { assertCanManageCatalog, canEditItem, getVisibleItem, loadCatalogViewer } from "./lib/catalogAccess";
import { orgAiActive } from "./lib/agentSecurity";
import { addUsage, finishRunCostFields, monthKeyUtc, newUsageTotals, READ_ONLY_AI_MESSAGE, SPEND_CAP_BLOCKED_MESSAGE } from "./lib/aiSpend";
import { resolveOrgRoutes, type OrgProviderConfig } from "./lib/agentRoutes";
import { DEFAULT_MODELS } from "./lib/llm/registry";
import { chatWithFallback, withoutReasoning } from "./lib/llm";
import { sanitizeLlmError } from "./lib/llm/sanitize";
import { getModules } from "./lib/orgModules";
import { asTrait, loadTraits } from "./lib/catalogProfileStore";
import { assertShopExtension } from "./lib/catalogSettings";
import { validateProfileReply, type Trait } from "./lib/catalogProfile";
import { buildProfilePrompt, PROFILE_AI_BATCH, PROFILE_AI_MAX, type ProfileAiProduct } from "./lib/catalogProfileAi";

// Recusas que a pessoa lê na tela: sempre `ConvexError` (um `Error` comum vira "Server Error" em produção).
const AI_OFF = "Ative a IA da empresa em Configurações → IA (com o aceite LGPD) para gerar o perfil.";
const NO_TRAITS = "Crie as características na aba Perfil antes de gerar o perfil.";

const TIMEOUT_MS = 40_000;
const MAX_TOKENS = 3_000;

const traitShape = v.object({
  name: v.string(),
  key: v.string(),
  values: v.array(v.object({ value: v.string(), synonyms: v.array(v.string()) })),
  multi: v.boolean(),
});

export const internalGetProfileSetup = internalQuery({
  args: { organizationId: v.id("organizations"), productIds: v.array(v.id("catalogItems")) },
  returns: v.object({
    memberId: v.id("teamMembers"),
    providerConfig: v.any(),
    traits: v.array(traitShape),
    products: v.array(
      v.object({
        productId: v.id("catalogItems"),
        code: v.string(),
        name: v.string(),
        brand: v.optional(v.string()),
        category: v.optional(v.string()),
        description: v.optional(v.string()),
        tags: v.array(v.string()),
        attributes: v.array(v.object({ name: v.string(), value: v.string() })),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const viewer = await loadCatalogViewer(ctx, member);
    assertCanManageCatalog(viewer);
    await requireAccountWithEmail(ctx);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    if (!(await getModules(ctx, args.organizationId)).catalog) throw new ConvexError("O catálogo está desligado");
    assertShopExtension(viewer.settings);
    if (!orgAiActive(org)) throw new ConvexError(AI_OFF);
    const traits = (await loadTraits(ctx, args.organizationId)).map(asTrait);
    if (traits.length === 0) throw new ConvexError(NO_TRAITS);
    const products = [];
    for (const id of [...new Set(args.productIds)].slice(0, PROFILE_AI_MAX)) {
      const p = await getVisibleItem(ctx, viewer, id);
      if (!p || !canEditItem(viewer, p)) continue;
      products.push({
        productId: p._id,
        code: p.code,
        name: p.name,
        ...(p.brand ? { brand: p.brand } : {}),
        ...(p.category ? { category: p.category } : {}),
        ...(p.description ? { description: p.description } : {}),
        tags: p.tags,
        attributes: p.attributes,
      });
    }
    return { memberId: member._id, providerConfig: org.settings.aiConfig?.providerConfig ?? null, traits, products };
  },
});

/** Anotado à mão: a ação chama uma query do próprio arquivo (circularidade de tipos do Convex). */
type ProfileSetup = {
  memberId: Id<"teamMembers">;
  providerConfig: unknown;
  traits: Trait[];
  products: (ProfileAiProduct & { productId: Id<"catalogItems"> })[];
};

const suggestionValidator = v.object({
  productId: v.id("catalogItems"),
  name: v.string(),
  profile: v.array(v.object({ key: v.string(), values: v.array(v.string()) })),
});

export const suggestProfiles = action({
  args: { organizationId: v.id("organizations"), productIds: v.array(v.id("catalogItems")) },
  returns: v.object({ suggestions: v.array(suggestionValidator), failed: v.number(), warning: v.optional(v.string()) }),
  handler: async (ctx, args): Promise<{ suggestions: { productId: Id<"catalogItems">; name: string; profile: { key: string; values: string[] }[] }[]; failed: number; warning?: string }> => {
    const setup: ProfileSetup = await ctx.runQuery(internal.catalogProfileAi.internalGetProfileSetup, {
      organizationId: args.organizationId,
      productIds: args.productIds.slice(0, PROFILE_AI_MAX),
    });
    // Depois do setup (que autentica): plano em modo leitura e teto de gastos, antes do modelo.
    const now = Date.now();
    const gate: { blocked: boolean; readOnly: boolean } = await ctx.runQuery(internal.aiSpend.internalSpendGate, {
      organizationId: args.organizationId,
      month: monthKeyUtc(now),
      now,
    });
    if (gate.blocked) throw new ConvexError(gate.readOnly ? READ_ONLY_AI_MESSAGE : SPEND_CAP_BLOCKED_MESSAGE);
    if (setup.products.length === 0) return { suggestions: [], failed: 0 };
    const providerConfig = (setup.providerConfig ?? null) as OrgProviderConfig | null;
    const model = (providerConfig?.models as { classify?: string } | undefined)?.classify ?? DEFAULT_MODELS.classify;
    let routes;
    try {
      routes = withoutReasoning(await resolveOrgRoutes(ctx, args.organizationId, providerConfig, model));
    } catch (e) {
      return { suggestions: [], failed: setup.products.length, warning: `Não foi possível usar a IA agora (${sanitizeLlmError(e instanceof Error ? e.message : "erro")}).` };
    }
    if (routes.length === 0) return { suggestions: [], failed: setup.products.length, warning: "Nenhum provedor de IA disponível." };

    const traits: Trait[] = setup.traits;
    const suggestions: { productId: (typeof setup.products)[number]["productId"]; name: string; profile: { key: string; values: string[] }[] }[] = [];
    let failed = 0;
    let warning: string | undefined;
    for (let i = 0; i < setup.products.length; i += PROFILE_AI_BATCH) {
      const batch = setup.products.slice(i, i + PROFILE_AI_BATCH);
      const runId = await ctx.runMutation(internal.agentRuns.internalStartRun, {
        organizationId: args.organizationId,
        memberId: setup.memberId,
        kind: "catalog_profile",
        model,
      });
      const usage = newUsageTotals();
      try {
        const prompt = buildProfilePrompt(traits, batch as ProfileAiProduct[]);
        const res = await chatWithFallback(
          routes,
          {
            messages: [
              { role: "system", content: prompt.system },
              { role: "user", content: prompt.user },
            ],
            temperature: 0,
            maxTokens: MAX_TOKENS,
            responseFormat: { type: "json_object" },
          },
          { timeoutMs: TIMEOUT_MS },
        );
        addUsage(usage, res.usage, res.usedRoute, model, {
          inputChars: prompt.system.length + prompt.user.length,
          outputChars: JSON.stringify(res.message).length,
        });
        // Resposta cortada não é aceita (o JSON pode ter fechado no meio).
        const parsed =
          res.finishReason === "length"
            ? new Map()
            : validateProfileReply(typeof res.message.content === "string" ? res.message.content : "", traits, batch.map((p) => p.code));
        for (const product of batch) {
          const profile = parsed.get(product.code);
          if (!profile) {
            failed++;
            continue;
          }
          suggestions.push({
            productId: product.productId,
            name: product.name,
            profile: Object.entries(profile as Record<string, string[]>).map(([key, values]) => ({ key, values })),
          });
        }
        await ctx.runMutation(internal.agentRuns.internalFinishRun, {
          runId,
          status: "done",
          provider: res.usedRoute.providerId,
          model: res.usedRoute.canonicalModel,
          requestCount: 1,
          ...finishRunCostFields(usage),
        });
      } catch (e) {
        failed += batch.length;
        const timedOut = e instanceof Error && (e.name === "AbortError" || /timed out/i.test(e.message));
        warning = timedOut ? "A IA não respondeu a tempo. Tente de novo." : `A IA falhou: ${sanitizeLlmError(e instanceof Error ? e.message : "erro")}`;
        try {
          await ctx.runMutation(internal.agentRuns.internalFinishRun, {
            runId,
            status: "error",
            requestCount: 1,
            ...finishRunCostFields(usage),
            error: warning,
          });
        } catch {
          // Registrar a run não derruba as sugestões que já vieram.
        }
      }
    }
    return { suggestions, failed, ...(warning ? { warning } : {}) };
  },
});
