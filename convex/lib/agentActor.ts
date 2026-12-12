/**
 * Quem age é um AGENTE (robô) ou uma PESSOA? Porta única da pergunta para todo aceite "só de pessoa"
 * (opt-out, número sem WhatsApp, tipo de contato, agenda com política da IA…).
 *
 * - Membro `type: "ai"`: sempre agente, com ou sem chave.
 * - Chave de API com `actsAs` gravado: vale o que a chave diz (`agent` = um robô usando o acesso do membro,
 *   com as permissões dele; `person` = aceite explícito e auditado de quem criou: "esta chave age como eu").
 * - Chave antiga sem `actsAs` e o app (sem chave): decide o tipo do membro, o comportamento de sempre.
 *
 * Assinatura combinada com a frente J (que olha só o tipo do membro): `isAgentActor({ member })` dá o
 * mesmo resultado que a versão dela; `apiKey` é opcional.
 */
import type { Doc } from "../_generated/dataModel";

export type ApiKeyActsAs = "agent" | "person";

export function isAgentActor(args: {
  member: Pick<Doc<"teamMembers">, "type">;
  apiKey?: { actsAs?: ApiKeyActsAs } | null;
}): boolean {
  if (args.member.type === "ai") return true;
  return args.apiKey?.actsAs === "agent";
}
