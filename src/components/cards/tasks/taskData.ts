import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import type { CardQueryResult } from "@/components/cards/CardDataProvider";
import type { CardStatus } from "@/components/cards/registry";
import { FORBIDDEN_MESSAGES } from "@/components/dashboard/v2/data";
import { api } from "../../../../convex/_generated/api";

export type MyTasks = FunctionReturnType<typeof api.taskReports.getMine>;
export type TeamTasks = FunctionReturnType<typeof api.taskReports.getTeam>;
export type TasksPeriod = FunctionReturnType<typeof api.taskReports.getPeriod>;

/** As recusas de `convex/taskReports.ts` (conferidas em `taskCards.test.tsx`). */
export const TASK_FORBIDDEN_MESSAGES: readonly string[] = [
  ...FORBIDDEN_MESSAGES,
  // eslint-disable-next-line lingui/no-unlocalized-strings -- comparado com o texto do servidor
  "Você não tem permissão para ver tarefas.",
];

/** Recusa de acesso é "sem permissão", não erro com "Tentar de novo". */
export function taskStatusOf(result: Pick<CardQueryResult<unknown>, "status" | "error">): CardStatus {
  if (result.error instanceof ConvexError && TASK_FORBIDDEN_MESSAGES.includes(String(result.error.data))) return "forbidden";
  return result.status;
}
