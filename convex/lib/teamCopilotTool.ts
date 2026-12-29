/**
 * Copiloto: os números da equipe. A leitura é a de `team.readTeamReport` (a mesma da REST), com o acesso de quem
 * conversa; aqui ficam só a oferta da ferramenta e o enxugamento do retorno para o modelo (sem ids e sem a lista
 * `waiting.since`, que é um instante por conversa esperando).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { AgentToolSpec } from "./agentTools";
import { isMembershipRevoked } from "./auth";
import { hasPermission, resolvePermissions } from "./permissions";
import { reportsV2Enabled } from "./reportsAccess";
import { teamReportAccess } from "./teamCredit";

export const TEAM_REPORT_TOOL = "getTeamReport";

export const TEAM_REPORT_TOOL_SPEC: AgentToolSpec = {
  name: TEAM_REPORT_TOOL,
  description:
    "Números da equipe como nas telas de Equipe. view=now (padrão): leads abertos, parados, sem contato, clientes esperando resposta e tarefas atrasadas, agora. view=period (from e to, até 92 dias): leads recebidos, tempo de resposta, ganhos e perdidos. Tarefas: view=tasks traz, agora, as tarefas abertas, atrasadas e com prazo hoje de cada pessoa e de cada agente de IA (type ai) e as sem responsável (quem não é da gestão recebe as suas, com as próximas); view=tasks_period (from e to) traz criadas e concluídas por dia, concluídas no prazo e com atraso e o tempo mediano até concluir (medianMs; null = poucos casos). As visões de tarefas não aceitam memberName; uma tarefa com dois responsáveis conta para os dois. Tempos em milissegundos (waiting.longestWaitMinutes em minutos); faixas de resposta na ordem <1min, <5min, <15min, <1h, <4h, <24h, 24h+. notMeasured lista os campos sem medição: ignore o valor deles, mesmo 0. Em view=period a medição começa em measuredSince (assignments: recebidos e conversão; assignmentsLive: tempos até responder, sem resposta e esperando; metrics: mensagens, tempo de resposta, ganhos e perdidos); antes desse dia, ou com ele null, o número é 'não medido', não zero, e num período que começa antes ele só conta dali em diante. Nesses casos diga 'não medido', nunca 0. Gestão vê a equipe ou uma pessoa; os demais só os próprios números. Não traz telefone, e-mail nem mensagens, com uma exceção: o motivo de perda escrito à mão (loss.reasons[].text, até 120 caracteres) vem por extenso para a gestão e pode conter o que a equipe digitou.",
  parameters: {
    type: "object",
    properties: {
      view: { type: "string", enum: ["now", "period", "tasks", "tasks_period"] },
      from: { type: "string", description: "Primeiro dia (AAAA-MM-DD), com view=period ou view=tasks_period" },
      to: { type: "string", description: "Último dia (AAAA-MM-DD), inclusive, com view=period ou view=tasks_period" },
      memberName: { type: "string", description: "Nome de uma pessoa; vazio = a equipe (ou o próprio usuário, se ele não é da gestão)" },
      includeRemoved: { type: "boolean", description: "true só quando o usuário pedir alguém que já saiu da equipe" },
    },
    required: [],
    additionalProperties: false,
  },
  permission: { category: "reports", level: "view" },
  audience: "copilot",
  effect: "read",
  resultFields: ["report"],
};

/** A ferramenta só entra no turno com `REPORTS_V2` ligada para a conta e um membro que vê algum relatório. */
export function teamReportOffered(organizationId: Id<"organizations">, member: Doc<"teamMembers">): boolean {
  return (
    reportsV2Enabled(organizationId) &&
    teamReportAccess(member) !== "none" &&
    hasPermission(resolvePermissions(member.role, member.permissions), "reports", "view")
  );
}

/** No lugar de `COPILOT_SCOPE_NOTE`, que diria que tudo aqui é recortado pela carteira. */
export const TEAM_REPORT_SCOPE_NOTE =
  "Estes números são do próprio usuário. `median`, quando vem, é a mediana da equipe, não dele. Os números de período da ficha não são recortados pela carteira.";

// ── Nome da pessoa ──────────────────────────────────────────────────────────

const nameWords = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Quem o nome pedido indica. Vale a primeira faixa com alguém: nome igual; todas as palavras pedidas no cadastro
 * ("Ana" → "Ana Souza", nunca "Mariana"); o cadastro inteiro dentro do pedido ("João Silva" → "João"); e, com
 * `prefixes`, começo de palavra ("Mari" → "Mariana"). No empate, quem está ativo.
 */
export function matchMembersByName<M extends Pick<Doc<"teamMembers">, "name" | "status" | "removedAt">>(
  members: readonly M[],
  wanted: string,
  { prefixes }: { prefixes: boolean },
): M[] {
  const asked = nameWords(wanted);
  if (asked.length === 0) return [];
  const tiers: ((words: string[]) => boolean)[] = [
    (words) => words.join(" ") === asked.join(" "),
    (words) => asked.every((w) => words.includes(w)),
    (words) => words.length > 0 && words.every((w) => asked.includes(w)),
    ...(prefixes ? [(words: string[]) => asked.every((a) => words.some((w) => w.startsWith(a)))] : []),
  ];
  for (const fits of tiers) {
    const found = members.filter((m) => fits(nameWords(m.name)));
    if (found.length === 0) continue;
    const active = found.filter((m) => m.status !== "inactive" && !isMembershipRevoked(m));
    return active.length === 1 ? active : found;
  }
  return [];
}

const ROLE_LABELS = { admin: "administrador", manager: "gestor", agent: "atendente", ai: "IA" } as const;

export function describeMember(m: Pick<Doc<"teamMembers">, "name" | "role" | "status" | "removedAt">): string {
  const situation = isMembershipRevoked(m) ? "saiu da equipe" : m.status === "inactive" ? "inativo" : "ativo";
  return `${m.name} (${ROLE_LABELS[m.role]}, ${situation})`;
}

// ── Tamanho para o modelo ───────────────────────────────────────────────────

export const TEAM_REPORT_MAX_ROWS = 30;

type Waiting = { since: number[]; longestSince: number | null } & Record<string, unknown>;
type Row = {
  key?: unknown;
  memberId?: unknown;
  waiting?: Waiting;
  byStage?: { stageId: string; count: number }[];
} & Record<string, unknown>;

const UNOWNED_ORDER: Record<string, number> = { none: 1, removed: 2, shared: 3, device: 4, ai: 5 };

/** A ordem da tela: pessoas pela espera mais longa (agora) ou por leads recebidos (período); depois, as sem pessoa. */
function screenOrder(rows: readonly Row[]): Row[] {
  const rank = (r: Row) => UNOWNED_ORDER[String(r.kind)] ?? 0;
  const since = (r: Row) => r.waiting?.longestSince ?? Number.MAX_SAFE_INTEGER;
  return [...rows].sort(
    (a, b) => rank(a) - rank(b) || (a.waiting && b.waiting ? since(a) - since(b) : Number(b.received ?? 0) - Number(a.received ?? 0)),
  );
}

/** As contagens por faixa de tempo, uma lista por medida: nas linhas da equipe ficam só nos totais. */
function withoutBuckets(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (!value || typeof value !== "object" || !("buckets" in value)) return [key, value];
      const { buckets: _buckets, ...rest } = value as Record<string, unknown>;
      return [key, rest];
    }),
  );
}

/** Recebe o retorno de `readTeamReport`. */
export function compactTeamReport(report: object, now: number): Record<string, unknown> {
  const { stages, rows, member, totals, current, previous: _previous, ...rest } = report as Record<string, unknown>;
  const stageNames = new Map((stages as { stageId: string; name: string }[] | undefined)?.map((s) => [s.stageId, s.name]));
  const row = ({ key: _key, memberId: _memberId, waiting, byStage, ...r }: Row) => ({
    ...r,
    ...(waiting
      ? {
          waiting: {
            ...waiting,
            since: undefined,
            longestSince: undefined,
            longestWaitMinutes: waiting.longestSince === null ? null : Math.round((now - waiting.longestSince) / 60_000),
          },
        }
      : {}),
    ...(byStage ? { byStage: byStage.map((s) => ({ stage: stageNames.get(s.stageId) ?? "", count: s.count })) } : {}),
  });
  const team = (all: Row[]) => ({
    rows: screenOrder(all).slice(0, TEAM_REPORT_MAX_ROWS).map((r) => withoutBuckets(row(r))),
    ...(all.length > TEAM_REPORT_MAX_ROWS
      ? {
          rowsTotal: all.length,
          rowsNote: `Só as primeiras ${TEAM_REPORT_MAX_ROWS} de ${all.length} linhas, na ordem da tela; os totais são de todas. Para outra pessoa, peça pelo nome.`,
        }
      : {}),
  });
  const period = current as { rows?: Row[]; member?: Row } | undefined;
  return {
    ...rest,
    ...(rows ? team(rows as Row[]) : {}),
    ...(member ? { member: row(member as Row) } : {}),
    ...(totals ? { totals: row(totals as Row) } : {}),
    ...(period
      ? {
          current: {
            ...period,
            ...(period.rows ? team(period.rows) : {}),
            ...(period.member ? { member: row(period.member) } : {}),
          },
        }
      : {}),
  };
}

/**
 * Recebe o retorno de `taskReports.readTaskReport`: sem ids (o modelo fala de pessoas pelo nome) e, na equipe, até
 * `TEAM_REPORT_MAX_ROWS` linhas na ordem da tela (alfabética); os totais são de todas.
 */
export function compactTaskReport(report: object): Record<string, unknown> {
  const { rows, items, memberId: _memberId, ...rest } = report as Record<string, unknown>;
  const all = rows as ({ memberId: string } & Record<string, unknown>)[] | undefined;
  const tasks = items as ({ taskId: string } & Record<string, unknown>)[] | undefined;
  return {
    ...rest,
    ...(all
      ? {
          rows: all.slice(0, TEAM_REPORT_MAX_ROWS).map(({ memberId: _id, ...row }) => row),
          ...(all.length > TEAM_REPORT_MAX_ROWS
            ? { rowsTotal: all.length, rowsNote: `Só as primeiras ${TEAM_REPORT_MAX_ROWS} de ${all.length} linhas, em ordem alfabética; os totais são de todas.` }
            : {}),
        }
      : {}),
    ...(tasks ? { items: tasks.map(({ taskId: _id, ...item }) => item) } : {}),
  };
}
