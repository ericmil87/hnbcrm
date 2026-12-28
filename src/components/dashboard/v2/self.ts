import { TAB_ROUTES } from "@/lib/routes";
import type { MemberLeads, MemberSnapshot } from "./data";

/** Nada com a pessoa ainda: a tela mostra por onde começar em vez de filas zeradas. */
export function isStarting({ member }: Pick<MemberSnapshot, "member">): boolean {
  return member.open === 0 && member.waiting.count === 0 && member.waiting.olderThanWindow === 0 && member.overdueTasks === 0;
}

/** Abre a conversa; sem ela (o servidor só a traz nos baldes de espera), o lead no funil. */
export function conversationPath({ conversationId, leadId }: Pick<MemberLeads["items"][number], "conversationId" | "leadId">): string {
  return conversationId ? `${TAB_ROUTES.inbox}?conversation=${conversationId}` : `${TAB_ROUTES.board}?lead=${leadId}`;
}
