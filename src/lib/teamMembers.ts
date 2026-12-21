import { VOCAB } from "./vocab";

/**
 * Membro removido da org continua existindo para o HISTÓRICO (responsável de
 * um lead antigo, autor de comentário), mas não é opção de atribuição nova — o
 * servidor recusa. Estes helpers separam as duas coisas.
 */
interface MemberLike {
  _id: string;
  name: string;
  removed?: boolean;
}

/**
 * Opções de escolha: sem removidos, exceto quem já está selecionado (para o
 * valor atual não sumir do select/lista e poder ser trocado).
 */
export function assignableMembers<T extends MemberLike>(
  members: readonly T[] | undefined | null,
  keepIds: readonly (string | null | undefined)[] = []
): T[] {
  if (!members) return [];
  const keep = new Set(keepIds.filter((id): id is string => !!id));
  return members.filter((m) => !m.removed || keep.has(m._id));
}

/**
 * Opções de um FILTRO por responsável (não de atribuição). Ativos sempre
 * aparecem; removido só aparece se (a) é o valor selecionado agora (link ou
 * filtro salvo não quebra) ou (b) ainda tem algo atribuído no escopo que o
 * filtro corta (leads do funil, tarefas, eventos do período). Assim o convite
 * feito por engano e removido não fica para sempre na lista, mas o lead órfão
 * de quem saiu continua achável pelo filtro.
 */
export function filterableMembers<T extends MemberLike>(
  members: readonly T[] | undefined | null,
  {
    keepIds = [],
    inUseIds = [],
  }: {
    keepIds?: Iterable<string | null | undefined>;
    inUseIds?: Iterable<string | null | undefined>;
  } = {}
): T[] {
  if (!members) return [];
  const visible = new Set<string>();
  for (const id of keepIds) if (id) visible.add(id);
  for (const id of inUseIds) if (id) visible.add(id);
  return members.filter((m) => !m.removed || visible.has(m._id));
}

/** Nome para exibição, marcando quem já saiu da org. */
export function memberLabel(member: Pick<MemberLike, "name" | "removed">): string {
  return member.removed ? `${member.name} (removido)` : member.name;
}

/**
 * Convite antigo sem conta: pessoa gravada pelo extinto `createTeamMember`
 * humano, sem `userId`. Desde que o auto-link no cadastro saiu, essa linha só
 * vira gente de verdade se alguém reenviar o convite (o convite adota a linha).
 */
export function isPendingMember(member: {
  type?: string;
  userId?: string | null;
  removed?: boolean;
  pending?: boolean;
}): boolean {
  if (typeof member.pending === "boolean") return member.pending;
  return member.type === "human" && !member.userId && !member.removed;
}

/** Papel para selo: "IA" para atendente de IA; senão Administrador, Gerente ou Atendente. */
export function memberRoleLabel(member: { type?: string; role?: string }): string {
  if (member.type === "ai") return "IA";
  if (member.role === "admin") return VOCAB.roles.admin;
  if (member.role === "manager") return VOCAB.roles.manager;
  return VOCAB.roles.agent;
}
