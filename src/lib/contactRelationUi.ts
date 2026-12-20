import {
  CONTACT_RELATIONS,
  NEEDS_RELATION_CODE,
  isOffBusiness,
  type ContactRelation,
  type ContactRelationSource,
} from "../../convex/lib/contactRelation";
import { formatDate } from "./format";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

// Lógica pura do "Não é cliente / Virar lead" (sem React): rótulo do botão da
// IA, modelo dos menus (botão da IA e ⋮), textos dos toasts, linha "Marcado
// por" e leitura do pedido de tipo (`needs_relation`) que o servidor devolve
// ao tentar acionar a IA num contato que não é cliente. Testada em
// `contactRelationUi.test.ts`.

export { CONTACT_RELATIONS, isOffBusiness, type ContactRelation };

// Display labels by language. The server keeps its own Portuguese map
// (`convex/lib/contactRelation.ts`) for export/import files; do not use this one to match data.
export const CONTACT_RELATION_LABEL: Record<ContactRelation, string> = defineCopy(() => ({
  customer: t`Lead`,
  personal: t`Pessoal`,
  team: t`Equipe`,
  supplier: t`Fornecedor`,
  partner: t`Parceiro`,
  automated: t`Robô`,
}));

/** Valor desconhecido (servidor mais novo, dado solto) vira `undefined`. */
export function asContactRelation(value: unknown): ContactRelation | undefined {
  return typeof value === "string" && (CONTACT_RELATIONS as readonly string[]).includes(value)
    ? (value as ContactRelation)
    : undefined;
}

/**
 * Tipo do contato da conversa: `contact.relation` quando veio no doc (o contato
 * manda, `effectiveRelation`), senão o espelho `contactRelation` da conversa.
 */
export function conversationContactRelation(
  conversation: { contactRelation?: unknown; contact?: { relation?: unknown } | null } | null | undefined
): ContactRelation | undefined {
  return asContactRelation(conversation?.contact?.relation) ?? asContactRelation(conversation?.contactRelation);
}

/** Tipo que tira o contato do atendimento (tudo menos Lead e sem tipo). */
export function offBusinessRelation(relation: ContactRelation | null | undefined): ContactRelation | null {
  return relation && isOffBusiness(relation) ? relation : null;
}

/** "Lead", "Pessoal"…; sem tipo = "Sem tipo". */
export function relationLabel(relation: ContactRelation | null | undefined): string {
  return relation ? CONTACT_RELATION_LABEL[relation] : t`Sem tipo`;
}

export type RelationTone = "default" | "brand" | "success" | "warning" | "info";

/** Cor do selo (variante do `Badge`, tokens do tema). */
export const RELATION_TONE: Record<ContactRelation, RelationTone> = {
  customer: "brand",
  personal: "info",
  team: "brand",
  supplier: "warning",
  partner: "success",
  automated: "default",
};

// ---------------------------------------------------------------------------
// Botão e menu da IA
// ---------------------------------------------------------------------------

export interface AiControlState {
  paused: boolean;
  /** `aiMode` "off" sem pausa. */
  off: boolean;
  /** IA esperando (chip "em espera"); só muda o rótulo do botão. */
  waiting?: boolean;
  /** `aiMode` "classify" ("Só classificar"): a IA classifica e nunca responde. */
  classify?: boolean;
  relation?: ContactRelation | null;
}

/** Texto do botão da IA no cabeçalho (celular e computador). */
export function aiTriggerLabel(s: AiControlState): string {
  const off = offBusinessRelation(s.relation);
  if (off) {
    const tipo = CONTACT_RELATION_LABEL[off];
    return t`IA desligada · ${tipo}`;
  }
  if (s.classify) return t`IA só classificando`;
  if (s.paused) return t`IA pausada`;
  if (s.off) return t`IA desligada`;
  if (s.waiting) return t`IA em espera`;
  return t`IA ativa`;
}

/** Linha de estado no topo do menu da IA. */
export function aiStateLine(s: AiControlState): string {
  const off = offBusinessRelation(s.relation);
  if (off) {
    const tipo = CONTACT_RELATION_LABEL[off];
    return t`IA desligada · contato ${tipo}`;
  }
  if (s.classify) return t`IA só classificando nesta conversa`;
  if (s.paused) return t`IA pausada nesta conversa`;
  if (s.off) return t`IA desligada nesta conversa`;
  return t`IA ativa nesta conversa`;
}

/** IA silenciosa (cor apagada no botão). */
export function aiQuiet(s: AiControlState): boolean {
  return s.paused || s.off || !!offBusinessRelation(s.relation);
}

export type AiMenuItem = "assume" | "return" | "ask" | "turnLead" | "changeType" | "notCustomer";

export interface AiMenuInput extends AiControlState {
  hasPendingDraft: boolean;
  /** `inbox:reply`: assumir, devolver, pedir sugestão. */
  canReply: boolean;
  /** `contacts:edit`: trocar o tipo e "Virar lead". */
  canEditContact: boolean;
}

export interface AiMenuModel {
  /** Ações da IA (assumir, devolver, pedir) ou "Virar lead"/"Trocar tipo…" num marcado. */
  primary: AiMenuItem[];
  /** Depois do separador ("Não é cliente…"). */
  secondary: AiMenuItem[];
}

/**
 * Itens do menu da IA. Contato marcado (Pessoal, Equipe…): só "Virar lead" e
 * "Trocar tipo…" (a IA não atende, assumir ou pedir sugestão não faz sentido).
 * Os demais: as ações de hoje e, depois do separador, "Não é cliente…".
 */
export function aiMenuModel(input: AiMenuInput): AiMenuModel {
  if (offBusinessRelation(input.relation)) {
    return { primary: input.canEditContact ? ["turnLead", "changeType"] : [], secondary: [] };
  }
  const primary: AiMenuItem[] = [];
  if (input.canReply && input.classify) {
    // "Só classificar": assumir/devolver não mudam nada na classificação; pedir rascunho segue valendo.
    if (!input.hasPendingDraft) primary.push("ask");
  } else if (input.canReply) {
    if (input.paused) primary.push("return");
    else {
      primary.push("assume");
      if (!input.hasPendingDraft) primary.push("ask");
    }
  }
  return { primary, secondary: input.canEditContact ? ["notCustomer"] : [] };
}

/**
 * Seção "Atendimento por IA" do menu ⋮: as mesmas ações do botão da IA (sem o
 * "Não é cliente…", que fica na seção "Contato"); num marcado, "Virar lead".
 */
export function actionsMenuAiItems(input: AiMenuInput & { showAiControls: boolean }): AiMenuItem[] {
  if (offBusinessRelation(input.relation)) return input.canEditContact ? ["turnLead"] : [];
  if (!input.showAiControls) return [];
  return aiMenuModel(input).primary;
}

// ---------------------------------------------------------------------------
// Toasts e textos
// ---------------------------------------------------------------------------

/** Primeiro nome para os toasts ("Davi agora está como Pessoal"); sem nome, "Contato". */
export function shortName(name: string | null | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first || t`Contato`;
}

/** Toast depois de trocar o tipo. */
export function relationChangedText(name: string | null | undefined, relation: ContactRelation | null): string {
  const who = shortName(name);
  if (relation === "customer") return t`${who} agora é lead`;
  if (relation === null) return t`${who} agora está sem tipo`;
  const tipo = CONTACT_RELATION_LABEL[relation];
  return t`${who} agora está como ${tipo}`;
}

/** Título da folha de tipos ("Trocar tipo…"). */
export function relationSheetTitle(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  return n ? t`Quem é ${n}?` : t`Quem é este contato?`;
}

// ---------------------------------------------------------------------------
// Folha "Quem é …?" (ContactRelationSheet)
// ---------------------------------------------------------------------------

/**
 * Como a folha foi aberta: `notCustomer` = "Não é cliente…" (quem chega já é
 * atendido como cliente); `change` = "Trocar tipo…", ⋮, ficha do contato e
 * lote em Contatos.
 */
export type RelationSheetMode = "notCustomer" | "change";

/** Tipos listados na folha: tudo menos Lead (que é ação à parte). */
export type RelationSheetType = Exclude<ContactRelation, "customer">;

export const RELATION_SHEET_TYPES: readonly RelationSheetType[] = [
  "personal",
  "team",
  "supplier",
  "partner",
  "automated",
];

/** Frase curta de cada tipo, embaixo do nome na folha. */
export const RELATION_PHRASE: Record<RelationSheetType, string> = defineCopy(() => ({
  personal: t`Família e amigos`,
  team: t`Quem trabalha com você`,
  supplier: t`De quem você compra`,
  partner: t`Indica ou trabalha junto`,
  automated: t`Mensagens automáticas`,
}));

/** Linha "Cliente ou lead" (Trocar tipo… sem tipo e lote). */
export const RELATION_CUSTOMER_ROW = defineCopy(() => ({
  label: t`Cliente ou lead`,
  phrase: t`A IA atende e o contato fica no funil`,
} as const));

/** Botão "Virar lead" no topo da folha de um contato já marcado. */
export const RELATION_TURN_LEAD = defineCopy(() => ({
  label: t`Virar lead`,
  phrase: t`A IA volta a atender e o contato volta ao funil.`,
  divider: t`ou trocar o tipo`,
} as const));

export const relationCurrentBadge = () => t`atual`;

/** "Não é cliente…": o que acontece ao escolher um tipo. */
export const relationNotCustomerSubtitle = () => t`A IA para de responder e o contato sai do funil. Dá para desfazer.`;
/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const RELATION_NOT_CUSTOMER_SUBTITLE_BULK =
  "A IA para de responder e os contatos saem do funil. Dá para desfazer.";
/* eslint-enable lingui/no-unlocalized-strings */

export interface RelationSheetModelInput {
  mode: RelationSheetMode;
  current: ContactRelation | null | undefined;
  /** Vários contatos (lote): nunca há botão "Virar lead", só a linha "Cliente ou lead". */
  bulk?: boolean;
}

export interface RelationSheetModel {
  /**
   * `none`: sem Lead; `button`: "Virar lead" no topo (contato já marcado);
   * `row`: primeira linha "Cliente ou lead".
   */
  lead: "none" | "button" | "row";
  /** `lead === "row"` e o contato já é lead: a linha vem marcada "atual" e inerte. */
  leadCurrent: boolean;
  types: { relation: RelationSheetType; current: boolean }[];
}

/**
 * Linhas da folha. "Não é cliente…" nunca mostra Lead para quem é lead ou não
 * tem tipo (lote também não); contato já marcado ganha "Virar lead" no topo;
 * "Trocar tipo…" e lote mostram "Cliente ou lead" como primeira linha.
 */
export function relationSheetModel({ mode, current, bulk = false }: RelationSheetModelInput): RelationSheetModel {
  const marked = offBusinessRelation(current);
  let lead: RelationSheetModel["lead"];
  if (bulk) lead = mode === "change" ? "row" : "none";
  else if (marked) lead = "button";
  else lead = mode === "change" ? "row" : "none";
  return {
    lead,
    leadCurrent: lead === "row" && current === "customer",
    types: RELATION_SHEET_TYPES.map((relation) => ({ relation, current: current === relation })),
  };
}

/**
 * Título da folha: "Marina não é cliente?" vindo de "Não é cliente…" (num
 * contato já marcado a pergunta não faz sentido: "Quem é Marina?").
 */
export function relationSheetTitleFor(
  mode: RelationSheetMode,
  name: string | null | undefined,
  current?: ContactRelation | null
): string {
  const n = (name ?? "").trim();
  if (mode === "notCustomer" && !offBusinessRelation(current)) return n ? t`${n} não é cliente?` : t`Este contato não é cliente?`;
  return relationSheetTitle(name);
}

/** Frase embaixo do título; só "Não é cliente…" tem (contato já marcado já tem "Virar lead"). */
export function relationSheetSubtitle(input: RelationSheetModelInput): string | null {
  if (input.mode !== "notCustomer" || relationSheetModel(input).lead === "button") return null;
  return input.bulk ? RELATION_NOT_CUSTOMER_SUBTITLE_BULK : relationNotCustomerSubtitle();
}

/**
 * `restoreLead` só ao SAIR de um tipo fora do comercial para Lead (ou sem
 * tipo): traz de volta ao funil o lead que a marcação arquivou. Escolher
 * "Lead" num contato sem tipo nunca ressuscita lead arquivado nem cria um.
 */
export function restoreLeadFor(
  current: ContactRelation | null | undefined,
  next: ContactRelation | null
): boolean {
  return !!offBusinessRelation(current) && !offBusinessRelation(next);
}

/**
 * Desfazer: volta ao tipo anterior e desarquiva exatamente os leads que a
 * chamada arquivou (`archivedLeadIds` do retorno). Nunca manda `restoreLead`.
 */
export function undoArgs<LeadId extends string>(
  previous: ContactRelation | null | undefined,
  archivedLeadIds?: readonly LeadId[] | null
): { relation: ContactRelation | null; restoreLeadIds?: LeadId[] } {
  const relation = previous ?? null;
  return archivedLeadIds && archivedLeadIds.length > 0
    ? { relation, restoreLeadIds: [...archivedLeadIds] }
    : { relation };
}

// ---------------------------------------------------------------------------
// "Marcado por …"
// ---------------------------------------------------------------------------

const SOURCE_TEXT: Record<ContactRelationSource, string> = defineCopy(() => ({
  manual: t`pelo app`,
  import: t`por importação`,
  suggestion: t`por sugestão`,
  telegram: t`pelo Telegram`,
  api: t`por integração`,
  team_phone: t`por ser número da equipe`,
  ops: t`pelo suporte`,
}));

export interface RelationMeta {
  setAt: number;
  setBy?: string;
  source?: string;
}

/** "Marcado por Davi em 18/11/2026 (pelo Telegram)". Sem meta = `null`. */
export function relationMetaLine(meta: RelationMeta | null | undefined, memberName?: string | null): string | null {
  if (!meta || typeof meta.setAt !== "number") return null;
  const nome = memberName?.trim();
  const fonte = meta.source ? SOURCE_TEXT[meta.source as ContactRelationSource] : undefined;
  const quando = formatDate(meta.setAt);
  if (nome) return fonte ? t`Marcado por ${nome} em ${quando} (${fonte})` : t`Marcado por ${nome} em ${quando}`;
  return fonte ? t`Marcado em ${quando} (${fonte})` : t`Marcado em ${quando}`;
}

// ---------------------------------------------------------------------------
// Pedido de tipo vindo do servidor (`needs_relation`)
// ---------------------------------------------------------------------------

/**
 * `returnToAi`, rejeitar repasse e `requestAiDraft` num contato que não é
 * cliente devolvem `{ needsRelation: true, relation }` ou lançam
 * `ConvexError({ code: "needs_relation", relation })`. Lê os dois formatos
 * (também o `data` de um erro) e devolve o tipo atual; senão `null`.
 */
export function needsRelationFrom(value: unknown): ContactRelation | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { needsRelation?: unknown; code?: unknown; relation?: unknown; data?: unknown };
  if (v.needsRelation === true || v.code === NEEDS_RELATION_CODE) {
    return asContactRelation(v.relation) ?? "personal";
  }
  if (v.data !== undefined && v.data !== value) return needsRelationFrom(v.data);
  return null;
}

/** Texto do diálogo "Virar lead e devolver à IA". */
export function needsRelationText(name: string | null | undefined, relation: ContactRelation): string {
  const n = (name ?? "").trim() || t`Este contato`;
  const tipo = CONTACT_RELATION_LABEL[relation];
  return t`${n} está como ${tipo}. A IA não responde contatos que não são clientes.`;
}

/** Sem `contacts:edit`: só explica e pede a quem pode mudar o tipo. */
export function needsRelationNoPermissionText(name: string | null | undefined, relation: ContactRelation): string {
  const n = (name ?? "").trim() || t`Este contato`;
  const tipo = CONTACT_RELATION_LABEL[relation];
  return t`${n} está como ${tipo}. Peça a um admin para mudar o tipo.`;
}

/**
 * Aviso ao criar lead à mão para um contato fora do comercial (avisa, não
 * bloqueia). Sem `contacts:edit` não pergunta "Virar lead?".
 */
export function offBusinessLeadWarning(relation: ContactRelation, canEdit: boolean): string {
  const tipo = CONTACT_RELATION_LABEL[relation];
  return canEdit
    ? t`Este contato está como ${tipo}. Ao criar o lead ele continua sem IA. Virar lead?`
    : t`Este contato está como ${tipo}. Ao criar o lead ele continua sem IA.`;
}

/** Parâmetro do deep link que abre a folha de tipos (`?conversation=…&marcar=1`). */
export const MARK_PARAM = "marcar";

