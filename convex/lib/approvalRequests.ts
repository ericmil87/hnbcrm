/**
 * Pedido de aprovação humana pela REST/MCP (frente N, P1-9), versão enxuta: um agente que ouviu "isto é ato de
 * pessoa" (lançar campanha, ativar publicação em grupo, remover opt-out) avisa quem pode decidir. Não há fluxo
 * de decisão novo: o humano abre o link e decide no app, como já faz. Puro (sem ctx).
 */
import type { PermissionCategory } from "./permissions";

export const APPROVAL_KINDS = ["campaign_launch", "group_post_activate", "opt_out_remove", "custom"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export function isApprovalKind(raw: unknown): raw is ApprovalKind {
  return typeof raw === "string" && (APPROVAL_KINDS as readonly string[]).includes(raw);
}

/** Nível que o HUMANO precisa ter para o ato (quem recebe o aviso). */
export const APPROVER_LEVEL: Record<ApprovalKind, { category: PermissionCategory; level: string }> = {
  campaign_launch: { category: "campaigns", level: "full" }, // campaigns.launchCampaign
  group_post_activate: { category: "campaigns", level: "full" }, // groupPosts.activate
  opt_out_remove: { category: "campaigns", level: "full" }, // optOuts.removeOptOut
  custom: { category: "inbox", level: "reply" }, // quem atende (mesmo público de um repasse sem destinatário)
};

/** Teto do texto do pedido (vai para o sino cortado; inteiro só na auditoria). */
export const APPROVAL_NOTE_MAX_CHARS = 1000;
/** Anti-spam: um pedido por (ator, tipo, entidade) por janela. Sem entidade, até `APPROVAL_NO_ENTITY_MAX` por janela. */
export const APPROVAL_WINDOW_MS = 60 * 60 * 1000;
export const APPROVAL_NO_ENTITY_MAX = 3;
/** Teto GLOBAL por ator (todas as entidades e tipos) na mesma janela. */
export const APPROVAL_ACTOR_MAX_PER_WINDOW = 10;
/** Destinatários por pedido (protege a transação em org grande). */
export const APPROVAL_MAX_RECIPIENTS = 25;

export type ApprovalEntity =
  | { table: "campaigns"; id: string }
  | { table: "groupPosts"; id: string }
  | { table: "contacts"; id: string }
  | { table: "leads"; id: string }
  | { table: "conversations"; id: string }
  | { table: "tasks"; id: string };

/** Link no app para a entidade (só caminhos `/app/...` montados aqui; o sino e o push leem `data.path`). */
export function approvalPath(kind: ApprovalKind, entity: ApprovalEntity | null): string {
  if (entity) {
    switch (entity.table) {
      case "campaigns":
        return `/app/campanhas?campanha=${entity.id}`;
      case "groupPosts":
        return `/app/grupos?aba=posts&post=${entity.id}`;
      case "contacts":
        return `/app/contatos?contact=${entity.id}`;
      case "leads":
        return `/app/pipeline?lead=${entity.id}`;
      case "conversations":
        return `/app/entrada?conversation=${entity.id}`;
      case "tasks":
        return `/app/tarefas?task=${entity.id}`;
    }
  }
  if (kind === "campaign_launch" || kind === "opt_out_remove") return "/app/campanhas";
  if (kind === "group_post_activate") return "/app/grupos?aba=posts";
  return "/app/painel";
}

/** Tira URLs do texto livre do pedido (o link certo é o `data.path` montado no servidor). */
export function stripUrls(text: string): string {
  return text
    .replace(/\b(?:https?|ftp):\/\/\S+/gi, "[link removido]")
    .replace(/\bwww\.\S+/gi, "[link removido]")
    .replace(/[ \t]{2,}/g, " ");
}

/** Tabelas aceitas como `entityId` por tipo (a primeira que reconhece o id vence). */
export const ENTITY_TABLES: Record<ApprovalKind, readonly ApprovalEntity["table"][]> = {
  campaign_launch: ["campaigns"],
  group_post_activate: ["groupPosts"],
  opt_out_remove: ["contacts"],
  custom: ["leads", "conversations", "contacts", "tasks", "campaigns", "groupPosts"],
};

/** Chave da trava anti-spam (vai em `auditLogs.entityId` com `entityType: "approval_request"`). */
export function approvalThrottleKey(organizationId: string, kind: ApprovalKind, entityId: string | null): string {
  return entityId ? `${kind}:${entityId}` : `${kind}:org:${organizationId}`;
}
