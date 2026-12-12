import type { TableNames } from "../_generated/dataModel";

/**
 * Tabelas das rotas REST de leitura por id que respondem 400 nomeando o campo
 * quando o id vem malformado (E2E-3, defeito 7). Fica fora do `router.ts` para o
 * guard da porta única da agenda (`schedulingPort.test.ts`) não confundir o nome
 * da tabela com escrita.
 */
export const REST_ID_TABLE = {
  calendarEvent: "calendarEvents",
  appointment: "schedAppointments",
  closureRun: "schedClosureRuns",
} as const satisfies Record<string, TableNames>;

/** `Invalid value for <campo>: expected v.id("<tabela>")` — sem o valor recusado. */
export function invalidIdMessage(field: string, table: TableNames): string {
  return `Invalid value for ${field}: expected v.id("${table}")`;
}
