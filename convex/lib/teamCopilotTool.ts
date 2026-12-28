/**
 * Copiloto: os números da equipe. A leitura é a de `team.readTeamReport` (a mesma da REST), com o acesso de quem
 * conversa; aqui ficam só a oferta da ferramenta e o enxugamento do retorno para o modelo (sem ids e sem a lista
 * `waiting.since`, que é um instante por conversa esperando).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { AgentToolSpec } from "./agentTools";
import { hasPermission, resolvePermissions } from "./permissions";
import { reportsV2Enabled } from "./reportsAccess";
import { teamReportAccess } from "./teamCredit";

export const TEAM_REPORT_TOOL = "getTeamReport";

export const TEAM_REPORT_TOOL_SPEC: AgentToolSpec = {
  name: TEAM_REPORT_TOOL,
  description:
    "Números da equipe como nas telas de Equipe. view=now (padrão): leads abertos, parados, sem contato, clientes esperando resposta e tarefas atrasadas, agora. view=period (from e to, até 92 dias): leads recebidos, tempo de resposta, ganhos e perdidos. Tempos em milissegundos (waiting.longestWaitMinutes em minutos); faixas de resposta na ordem <1min, <5min, <15min, <1h, <4h, <24h, 24h+; waitingMeasured/noFirstReplyMeasured false = não medido, não é zero. Gestão vê a equipe ou uma pessoa; os demais só os próprios números. Não traz telefone, e-mail nem mensagens.",
  parameters: {
    type: "object",
    properties: {
      view: { type: "string", enum: ["now", "period"] },
      from: { type: "string", description: "Primeiro dia (AAAA-MM-DD), com view=period" },
      to: { type: "string", description: "Último dia (AAAA-MM-DD), inclusive, com view=period" },
      memberName: { type: "string", description: "Nome de uma pessoa; vazio = a equipe (ou o próprio usuário, se ele não é da gestão)" },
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

type Waiting = { since: number[]; longestSince: number | null } & Record<string, unknown>;
type Row = {
  key?: unknown;
  memberId?: unknown;
  waiting?: Waiting;
  byStage?: { stageId: string; count: number }[];
} & Record<string, unknown>;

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
  const period = current as { rows?: Row[]; member?: Row } | undefined;
  return {
    ...rest,
    ...(rows ? { rows: (rows as Row[]).map(row) } : {}),
    ...(member ? { member: row(member as Row) } : {}),
    ...(totals ? { totals: row(totals as Row) } : {}),
    ...(period
      ? {
          current: {
            ...period,
            ...(period.rows ? { rows: period.rows.map(row) } : {}),
            ...(period.member ? { member: row(period.member) } : {}),
          },
        }
      : {}),
  };
}
