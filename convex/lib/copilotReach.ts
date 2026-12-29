/**
 * Quantas pessoas UM pedido ao Copiloto alcança. Mensagem para muita gente é campanha (lista de quem não quer receber,
 * ritmo, janela, variantes e aceites de quem lança), então aqui só há o teto e o caminho: nenhuma proteção de campanha é
 * copiada. Ferramenta nova que fala com cliente entra em `CUSTOMER_TOOLS`.
 *
 * A contagem é do servidor e tem duas fontes:
 *  - proposta: as linhas de `pendingActions` criadas desde o início do turno, em qualquer estado (cancelar ou confirmar
 *    no meio não devolve vaga). Gravadas na mesma transação que as cria, não dependem de texto;
 *  - instrução ou rascunho que executa direto, sem cartão: o resultado que o loop (`copilotTurn.ts`) grava na thread
 *    antes de executar a ferramenta seguinte, inclusive dentro do mesmo passo do modelo.
 * Sem `threadId`/`turnStartedAt` não há turno (chamada de teste), então não há teto.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { turnToolResults } from "./copilotDateReview";
import { memberPermissions } from "./apiKeyModel";
import { getLeadRef } from "./leadRef";
import { hasPermission } from "./permissions";

export const MAX_CUSTOMERS_PER_TURN = 3;
export const REACH_LIMIT_STATUS = "limite_por_pedido";
/** O caminho acima do teto. `draft` = como montar o rascunho; quem não pode criar campanha recebe outra saída. */
function wayOut(member: Doc<"teamMembers">, opts: { draft: string; done: string }): string {
  // A mesma permissão de `createCampaignDraft`: os papéis comuns só têm `view`.
  if (!hasPermission(memberPermissions(member), "campaigns", "manage")) {
    return `Diga à pessoa ${opts.done}. Para os demais, ela pede a um gerente ou administrador que lance uma campanha, ou continua num novo pedido.`;
  }
  return `${opts.draft} e diga à pessoa para revisar e lançar na tela de Campanhas. Se o cliente não tiver WhatsApp, diga isso a ela em vez de tentar.`;
}

/** Fazem a equipe ou a IA escrever a um cliente: somam no mesmo teto. */
const CUSTOMER_TOOLS = ["sendCustomerReply", "instructAttendant", "regenerateAiReply"] as const;
const DIRECT_TOOLS = ["instructAttendant", "regenerateAiReply"] as const;
const PROPOSAL_STATUSES = ["pending", "executed", "canceled", "expired"] as const;

export const isCustomerReachTool = (name: string): boolean => (CUSTOMER_TOOLS as readonly string[]).includes(name);

type Db = QueryCtx["db"];
type TurnScope = {
  organizationId: Id<"organizations">;
  member: Doc<"teamMembers">;
  threadId?: Id<"copilotThreads">;
  turnStartedAt?: number;
};

/** O cliente é o contato; sem contato, o lead; sem lead, a conversa. Dois leads da mesma pessoa contam um. */
async function customerOfLead(db: Db, leadId: Id<"leads">): Promise<string> {
  return (await getLeadRef(db, leadId))?.contactId ?? leadId;
}
async function customerOf(db: Db, conversation: Doc<"conversations">): Promise<string> {
  return conversation.leadId ? await customerOfLead(db, conversation.leadId) : conversation._id;
}

async function proposalsThisTurn(ctx: MutationCtx, scope: TurnScope, tools: readonly string[]): Promise<Doc<"pendingActions">[]> {
  const { organizationId, member, threadId, turnStartedAt } = scope;
  if (!threadId || turnStartedAt === undefined) return [];
  const rows = [];
  for (const status of PROPOSAL_STATUSES) {
    rows.push(
      ...(await ctx.db
        .query("pendingActions")
        .withIndex("by_organization_and_status_and_requestedBy", (q) =>
          q.eq("organizationId", organizationId).eq("status", status).eq("requestedBy", member._id).gte("_creationTime", turnStartedAt)
        )
        .collect())
    );
  }
  return rows.filter((p) => p.threadId === threadId && tools.includes(p.tool));
}

async function customersThisTurn(ctx: MutationCtx, scope: TurnScope): Promise<Set<string>> {
  const customers = new Set<string>();
  for (const p of await proposalsThisTurn(ctx, scope, CUSTOMER_TOOLS)) {
    const id = typeof p.args.conversationId === "string" ? ctx.db.normalizeId("conversations", p.args.conversationId) : null;
    const conversation = id ? await ctx.db.get(id) : null;
    // Conversa apagada no meio do turno: a proposta continua valendo uma vaga.
    customers.add(conversation ? await customerOf(ctx.db, conversation) : p._id);
  }
  const { threadId, turnStartedAt } = scope;
  if (!threadId || turnStartedAt === undefined) return customers;
  for (const result of await turnToolResults(ctx, { threadId, turnStartedAt, tools: DIRECT_TOOLS })) {
    if (result?.status !== "ok" || typeof result.leadId !== "string") continue;
    const leadId = ctx.db.normalizeId("leads", result.leadId);
    if (leadId) customers.add(await customerOfLead(ctx.db, leadId));
  }
  return customers;
}

/**
 * Resultado a devolver ao modelo quando este cliente passaria do teto (ou, no modo automático, quando a conversa não é a do
 * evento), ou null para seguir. Sem `error`: não é falha, e o modelo não deve contar como uma.
 */
export async function customerReachLimit(ctx: MutationCtx, scope: TurnScope & AutoScope, conversation: Doc<"conversations">) {
  const outside = outsideAutoConversation(scope, conversation);
  if (outside) return outside;
  const customers = await customersThisTurn(ctx, scope);
  if (customers.size < MAX_CUSTOMERS_PER_TURN || customers.has(await customerOf(ctx.db, conversation))) return null;
  return {
    status: REACH_LIMIT_STATUS,
    message:
      `Nada foi criado para este cliente: um pedido fala com até ${MAX_CUSTOMERS_PER_TURN} clientes diferentes, e o que já foi proposto ou feito neste pedido continua valendo. ` +
      wayOut(scope.member, {
        draft: "Para mais gente, crie um rascunho de campanha (createCampaignDraft, público manual com os telefones dos leads ou segment), sem repetir quem já foi atendido neste pedido,",
        done: "quais clientes já foram",
      }) +
      " Não é uma falha: explique o caminho em uma frase.",
  };
}

/** Uma publicação OU uma ativação de publicação programada por pedido, seja qual for o grupo. */
export async function groupReachLimit(ctx: MutationCtx, scope: TurnScope, tool: "sendGroupMessage" | "activateGroupPost") {
  if ((await proposalsThisTurn(ctx, scope, ["sendGroupMessage", "activateGroupPost"])).length === 0) return null;
  if (tool === "activateGroupPost") {
    return {
      status: REACH_LIMIT_STATUS,
      message:
        "Esta publicação não foi proposta para ativação: cada pedido aceita uma ativação ou uma publicação em grupo, e a que já foi proposta continua valendo. " +
        "As outras a pessoa ativa na tela de Grupos ou pede em seguida, em outra mensagem. Não é uma falha: explique em uma frase.",
    };
  }
  return {
    status: REACH_LIMIT_STATUS,
    message:
      "Nada foi criado para este grupo: cada pedido aceita uma publicação ou ativação em grupo, e a que já foi proposta continua valendo. " +
      wayOut(scope.member, {
        draft: "Para vários grupos, crie um rascunho de campanha (createCampaignDraft, público groups com groupNames), sem repetir o grupo já proposto,",
        done: "qual grupo já foi",
      }) +
      " Não é uma falha: explique o caminho em uma frase.",
  };
}

type AutoScope = { via?: string; focusConversationId?: Id<"conversations"> };
const outsideEvent = (hint: string) => ({
  status: "fora_do_evento",
  message: `No modo automático você só age no cliente deste evento. Nada foi feito. ${hint}`,
});

/**
 * Modo automático do Telegram: toda escrita que recebe `leadId` só age no lead EXATO do evento (o da conversa em foco,
 * injetada pelo servidor). O turno nasce da mensagem de um cliente, sem clique de ninguém: sem isto, o texto dele moveria
 * leads de outras pessoas. Outro lead do mesmo contato também é recusado: o contato pode ser uma empresa, com um lead por
 * pessoa. Sem `leadId`, tarefa e ferramentas de cliente usam o foco (`moveLead` exige `leadId`). Id inexistente, de outra tabela ou de outra empresa responde igual.
 * As ferramentas que falam com o cliente ainda passam por `outsideAutoConversation`.
 */
export async function leadOutsideAutoEvent(ctx: MutationCtx, scope: AutoScope, leadIdRaw: unknown) {
  if (scope.via !== "telegram_auto" || typeof leadIdRaw !== "string" || !leadIdRaw.trim()) return null;
  const leadId = ctx.db.normalizeId("leads", leadIdRaw.trim());
  const focus = scope.focusConversationId ? await ctx.db.get(scope.focusConversationId) : null;
  if (leadId && focus?.leadId === leadId) return null;
  return outsideEvent("Se for o caso de mexer em outro lead, sugira à pessoa.");
}

/** O lead do evento pode ter outra conversa (outro canal ou número), e a ferramenta escolhe a mais recente do lead. */
function outsideAutoConversation(scope: AutoScope, conversation: Doc<"conversations">) {
  if (scope.via !== "telegram_auto" || conversation._id === scope.focusConversationId) return null;
  return outsideEvent("O lead tem outra conversa mais recente que a do evento: chame de novo sem leadId para agir na conversa do evento.");
}

/** "184 pessoas no grupo" (o contador pode incluir o nosso número). Sala ainda sem a lista de participantes conta 0. */
export function readersLabel(members: number): string {
  if (members <= 0) return "total de pessoas desconhecido";
  return members === 1 ? "1 pessoa no grupo" : `${members} pessoas no grupo`;
}
