/**
 * Carteira por responsável (módulo `memberScope`): regras puras da tela.
 * A regra de visibilidade em si mora no servidor (`convex/lib/memberScope.ts`); aqui só o que a UI
 * decide: quem edita os responsáveis de um número, quem pode ser escolhido, avisos e textos.
 */
import { accountFullLabel, type InboxChannelAccount } from "./channelAccounts";
import { MAX_CHANNEL_OWNERS } from "../../convex/lib/memberScope";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export { MAX_CHANNEL_OWNERS };

export const MEMBER_SCOPE_COPY = defineCopy(() => ({
  name: t`Carteira por responsável`,
  description:
    t`Cada atendente vê só as conversas, leads, contatos e tarefas dos números de que é responsável. Administradores e gerentes continuam vendo tudo.`,
  confirmTitle: t`Ligar a Carteira por responsável?`,
  confirmDescription:
    t`Atendentes passam a ver só as conversas, leads, contatos e tarefas dos números de que são responsáveis (e o que estiver atribuído a eles). Atendentes sem número atribuído deixam de ver as conversas até receberem um número. Administradores e gerentes continuam vendo tudo. Dá para desligar a qualquer momento e tudo volta a ser como antes.`,
  confirmLabel: t`Ligar`,
  turnedOn: t`Carteira por responsável ligada`,
  turnedOff: t`Carteira por responsável desligada`,
  ownersLabel: t`Responsáveis`,
  noOwners: t`Sem responsável`,
  moduleOffHint: t`Só tem efeito com a Carteira por responsável ligada.`,
  noOwnerWarning: t`Sem responsável: só administradores e gerentes veem as conversas deste número.`,
  pickerTitle: t`Responsáveis pelo número`,
  pickerHint: t`Escolha até ${MAX_CHANNEL_OWNERS} pessoas da equipe. Com a Carteira por responsável ligada, os atendentes escolhidos veem as conversas deste número.`,
  pickerLimit: t`Cada número aceita no máximo ${MAX_CHANNEL_OWNERS} responsáveis.`,
  pickerEmpty: t`Nenhuma pessoa da equipe encontrada.`,
  saved: t`Responsáveis atualizados`,
  saveError: t`Não foi possível salvar os responsáveis.`,
  emptyInboxTitle: t`Nenhum número ativo na sua carteira`,
  emptyInboxHint: t`Fale com um administrador para ser responsável por um número ativo.`,
  funnelNumberAll: t`Todos os números`,
  funnelNumberLabel: t`Número`,
  funnelNumberAria: t`Filtrar por número`,
} as const));

/** Membro como vem de `teamMembers.getTeamMembers` (campos usados aqui). */
export interface ScopeMemberRow {
  _id: string;
  name: string;
  type?: string;
  role?: string;
  status?: string;
  removed?: boolean;
  avatarUrl?: string | null;
}

/** Mesma regra do servidor (`seesWholeOrg`, humanos): administrador e gerente veem a org inteira. */
export function seesWholeOrgRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "manager";
}

/**
 * Edita os responsáveis de um número: `settings:manage` E papel que vê tudo
 * (o servidor recusa um `agent` com `settings:manage` explícito).
 */
export function canEditChannelOwners(role: string | null | undefined, canManageSettings: boolean): boolean {
  return canManageSettings && seesWholeOrgRole(role);
}

/** Pode ser responsável: humano ativo, não removido. */
export function isOwnerCandidate(m: ScopeMemberRow): boolean {
  return m.type === "human" && !m.removed && m.status !== "inactive";
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/** Opções do seletor: candidatos por nome (sem acento/caixa), em ordem alfabética. */
export function ownerCandidates<T extends ScopeMemberRow>(members: readonly T[] | undefined | null, search = ""): T[] {
  const q = fold(search);
  return (members ?? [])
    .filter(isOwnerCandidate)
    .filter((m) => !q || fold(m.name).includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

/** Responsáveis atuais na ordem gravada; id que não está mais na lista da equipe some. */
export function resolveOwners<T extends ScopeMemberRow>(
  ownerIds: readonly string[] | undefined | null,
  members: readonly T[] | undefined | null,
): T[] {
  const byId = new Map((members ?? []).map((m) => [m._id, m]));
  const out: T[] = [];
  for (const id of ownerIds ?? []) {
    const m = byId.get(id);
    if (m) out.push(m);
  }
  return out;
}

/**
 * Marca/desmarca no rascunho. Acima do teto não acrescenta (`limited: true`).
 * Quem já está marcado sempre pode ser desmarcado.
 */
export function toggleOwner(
  draft: readonly string[],
  id: string,
  max: number = MAX_CHANNEL_OWNERS,
): { next: string[]; limited: boolean } {
  if (draft.includes(id)) return { next: draft.filter((x) => x !== id), limited: false };
  if (draft.length >= max) return { next: [...draft], limited: true };
  return { next: [...draft, id], limited: false };
}

/**
 * O que vai para `setChannelOwners`: só candidatos válidos (o servidor recusa removido e IA,
 * e recusaria a lista inteira por um só), sem repetidos, na ordem do rascunho.
 */
export function ownersToSave(draft: readonly string[], members: readonly ScopeMemberRow[] | undefined | null): string[] {
  const valid = new Set((members ?? []).filter(isOwnerCandidate).map((m) => m._id));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of draft) {
    if (!valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Mesmo conjunto (ordem não importa)? Evita salvar sem mudança. */
export function sameOwnerSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((id) => s.has(id));
}

/** Aviso sob os responsáveis de um número. */
export function channelOwnerNotice(moduleOn: boolean, ownerCount: number): "module_off" | "no_owner" | null {
  if (!moduleOn) return "module_off";
  return ownerCount === 0 ? "no_owner" : null;
}

/** Resumo curto dos responsáveis ("Ana", "Ana e Beto", "Ana, Beto e mais 2"). */
export function ownerNamesSummary(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  const [primeiro, segundo] = names;
  if (names.length === 2) return t`${primeiro} e ${segundo}`;
  const restantes = names.length - 2;
  return t`${primeiro}, ${segundo} e mais ${restantes}`;
}

/** Rótulo da opção no filtro de conta das Conversas: "Vendas · Ana e Beto" (sem responsável = só o número). */
export function accountOptionWithOwners(baseLabel: string, ownerNames: readonly string[]): string {
  const summary = ownerNamesSummary(ownerNames);
  return summary ? t`${baseLabel} · ${summary}` : baseLabel;
}

/**
 * Nomes dos responsáveis por número (id do `channelConfigs` → nomes), para quem vê a org inteira.
 * Módulo desligado = mapa vazio (o filtro fica como antes).
 */
export function ownerNamesByChannel(
  moduleOn: boolean,
  configs: ReadonlyArray<{ _id: string; ownerMemberIds?: readonly string[] | null }> | undefined | null,
  members: readonly ScopeMemberRow[] | undefined | null,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!moduleOn || !configs) return out;
  for (const c of configs) {
    const names = resolveOwners(c.ownerMemberIds, members).filter((m) => !m.removed).map((m) => m.name);
    if (names.length > 0) out.set(c._id, names);
  }
  return out;
}

/**
 * Estado vazio do atendente restrito: módulo ligado, papel restrito, números visíveis já carregados
 * e nenhum (`getInboxChannelAccounts` só devolve os números de que ele é responsável).
 */
export function showNoOwnedNumberEmpty(input: {
  moduleOn: boolean;
  role: string | null | undefined;
  /** `undefined` = ainda carregando: não decide. */
  visibleChannelCount: number | undefined;
}): boolean {
  if (!input.moduleOn || input.visibleChannelCount === undefined) return false;
  if (!input.role || seesWholeOrgRole(input.role)) return false;
  return input.visibleChannelCount === 0;
}

/** Filtro "Número" do Funil: módulo ligado, papel que vê a org inteira e a permissão que a lista de responsáveis exige. */
export function showFunnelNumberFilter(input: {
  moduleOn: boolean;
  role: string | null | undefined;
  canViewSettings: boolean;
}): boolean {
  return input.moduleOn && seesWholeOrgRole(input.role) && input.canViewSettings;
}

/** Opções do filtro "Número" do Funil: "Todos os números" + cada número com seus responsáveis. */
export function funnelNumberOptions(
  accounts: ReadonlyArray<Pick<InboxChannelAccount, "_id" | "channel" | "label" | "handle">>,
  ownerNames: ReadonlyMap<string, string[]>,
): Array<{ value: string; label: string }> {
  return [
    { value: "all", label: MEMBER_SCOPE_COPY.funnelNumberAll },
    ...accounts.map((a) => ({
      value: a._id,
      label: accountOptionWithOwners(accountFullLabel(a), ownerNames.get(a._id) ?? []),
    })),
  ];
}

/** Args opcionais das queries do Funil: só leva `channelConfigId` com um número escolhido (a chave do cache não muda sem filtro). */
export function funnelNumberArgs<Id extends string>(numero: string): { channelConfigId?: Id } {
  return numero === "all" ? {} : { channelConfigId: numero as Id };
}

/**
 * Número que pode ir para as queries do funil. Enquanto a lista de números carrega, o valor da URL
 * ainda não foi conferido (um `?numero=` inválido seria recusado pelo validador do servidor e
 * derrubaria a tela): nesse intervalo, e para quem não vê o filtro, vale "all".
 */
export function funnelNumberForQuery(show: boolean, numbersLoading: boolean, numero: string): string {
  return show && !numbersLoading ? numero : "all";
}
