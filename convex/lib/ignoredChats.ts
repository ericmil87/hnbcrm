/**
 * Contatos fora do CRM (módulo opcional `privateContacts`) — regras PURAS (sem `ctx`).
 *
 * Um par (número conectado, telefone) marcado é descartado na entrada: nada dele é gravado. As
 * leituras ao banco ficam em `ignoredChatsDb.ts`; aqui só política, candidatos de telefone e máscara.
 *
 * Política da org em `settings.privateContacts` (ausente = `owner` + `countAndLast4`).
 */
import type { Doc, Id } from "../_generated/dataModel";
import { modulesOf } from "./orgModules";
import { normalizePhone, phoneLookupCandidates } from "./phone";

export type PrivateContactsPolicy = {
  whoCan: "owner" | "anyAgent" | "managers";
  adminSees: "countAndLast4" | "countOnly";
};

export const DEFAULT_PRIVATE_CONTACTS_POLICY: PrivateContactsPolicy = {
  whoCan: "owner",
  adminSees: "countAndLast4",
};

/** Recusa de envio para um telefone fora do CRM naquele WhatsApp (texto do `ConvexError`). */
export const IGNORED_CHAT_SEND_ERROR = "Este número está fora do CRM neste WhatsApp.";
/** Recusa de envio para uma identidade (Instagram/Messenger) fora do CRM naquele canal. */
export const IGNORED_IDENTITY_SEND_ERROR = "Este contato está fora do CRM neste canal.";

/** Tipo da linha na lista: pelo canal do número conectado. */
export type IgnoredKind = "whatsapp" | "instagram" | "messenger";
export function ignoredKindOf(channel: Doc<"channelConfigs">["channel"] | string): IgnoredKind | null {
  return channel === "whatsapp" || channel === "instagram" || channel === "messenger" ? channel : null;
}
/** Canal da Meta (identidade, não telefone). */
export function isMetaIgnoredKind(kind: IgnoredKind | null): kind is "instagram" | "messenger" {
  return kind === "instagram" || kind === "messenger";
}

/** Política efetiva da org, com os padrões aplicados. Aceita o doc da org ou só `settings`. */
export function policyOf(
  org: { settings?: Pick<Doc<"organizations">["settings"], "privateContacts"> | null } | null | undefined,
): PrivateContactsPolicy {
  const p = org?.settings?.privateContacts;
  return {
    whoCan: p?.whoCan ?? DEFAULT_PRIVATE_CONTACTS_POLICY.whoCan,
    adminSees: p?.adminSees ?? DEFAULT_PRIVATE_CONTACTS_POLICY.adminSees,
  };
}

/** O módulo está ligado nesta org? (desligado por padrão) */
export function privateContactsEnabled(org: Pick<Doc<"organizations">, "settings"> | null | undefined): boolean {
  return modulesOf(org).privateContacts;
}

/**
 * Quem pode tirar um contato do CRM, naquele número.
 *
 * O CHAMADOR passa o `teamMembers` do ator HUMANO autenticado (`requireAuth`/`requirePermission`):
 *  - IA nunca marca: membro com `role: "ai"` ou `type: "ai"` (inclui chave de API de IA, que age como o
 *    `teamMembers` da chave: `apiKeys.teamMemberId`). Chamada de sistema/ops não tem membro: não chame
 *    isto, use a porta interna.
 *  - Membro removido nunca marca: passe `status`/`removedAt` do doc (ausentes = ativo).
 *  - `anyAgent` = "qualquer atendente que vê a conversa": esta função NÃO checa visibilidade da
 *    conversa (Carteira); quem chama usa `assertConversationAccess` antes.
 *
 * Regras: admin/gerente sempre (exceto IA/removido); `managers` → só eles; `owner` → atendente só se
 * for responsável pelo número (`ownerMemberIds`); número sem responsável = número da empresa → só
 * admin/gerente; `anyAgent` → qualquer atendente humano. Papel desconhecido: não (fail-closed).
 */
export function canIgnore(
  member: { _id: Id<"teamMembers">; role: string; type?: string; status?: string; removedAt?: number },
  policy: PrivateContactsPolicy,
  channel: { ownerMemberIds?: ReadonlyArray<Id<"teamMembers">> | null },
): boolean {
  if (member.role === "ai" || (member.type !== undefined && member.type !== "human")) return false;
  if (member.removedAt !== undefined || member.status === "inactive") return false;
  if (member.role === "admin" || member.role === "manager") return true;
  if (member.role !== "agent") return false;
  switch (policy.whoCan) {
    case "managers":
      return false;
    case "anyAgent":
      return true;
    case "owner":
      return !!channel.ownerMemberIds && channel.ownerMemberIds.includes(member._id);
    default:
      return false;
  }
}

/**
 * Grafias sob as quais o MESMO telefone pode estar gravado (só dígitos; a forma recebida primeiro e, para
 * celular BR, a outra grafia do 9º dígito). Usa `normalizePhone` e `phoneLookupCandidates` de `lib/phone.ts`
 * (a mesma lista do `findOrCreateContactByPhone`). Quem grava usa `[0]`.
 */
export function ignoredPhoneCandidates(phone: string): string[] {
  const digits = normalizePhone(phone);
  if (!digits) return [];
  return phoneLookupCandidates(digits);
}

/** Só os 4 últimos dígitos, nunca mais: "••• 4321". Menos de 4 dígitos: "•••". */
export function maskPhoneLast4(phone: string): string {
  const digits = normalizePhone(phone);
  return digits.length >= 4 ? `••• ${digits.slice(-4)}` : "•••";
}

/** Rótulo do número conectado: o apelido, ou "WhatsApp ····1234". Nunca o telefone inteiro. */
export function channelLabel(
  c: Pick<Doc<"channelConfigs">, "displayName" | "displayPhoneNumber" | "bridgePhone"> & { channel?: string },
): string {
  const name = c.displayName?.trim();
  if (name) return name;
  if (c.channel === "instagram") return "Instagram";
  if (c.channel === "messenger") return "Messenger";
  const digits = (c.displayPhoneNumber ?? c.bridgePhone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `WhatsApp ····${digits.slice(-4)}` : "WhatsApp";
}
