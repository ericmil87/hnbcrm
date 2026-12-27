/**
 * Painel v2: regras PURAS que decidem o que uma mensagem conta e como o carimbo do dia da
 * conversa avança. As mesmas funções servem o incremento ao vivo (`lib/metricsHooks.ts`) e a
 * recontagem pela origem (`lib/metricsSource.ts`); é isso que mantém "rollup = contagem direta".
 */
import type { OutboundDim } from "./metricsCatalog";

const DAY_MS = 86_400_000;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `AAAA-MM-DD` em UTC. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}
export function utcHour(at: number): number {
  return new Date(at).getUTCHours();
}
/** Início do dia UTC (ms), ou `null` se a data não existe. */
export function utcDayStart(day: string): number | null {
  if (!DAY_RE.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  if (Number.isNaN(ms) || utcDay(ms) !== day) return null;
  return ms;
}
export function addUtcDays(day: string, delta: number): string {
  return utcDay(Date.parse(`${day}T00:00:00.000Z`) + delta * DAY_MS);
}
/** Quantos dias há de `fromDay` a `toDay`, inclusive (0 se invertido). */
export function utcDaySpan(fromDay: string, toDay: string): number {
  const a = Date.parse(`${fromDay}T00:00:00.000Z`);
  const b = Date.parse(`${toDay}T00:00:00.000Z`);
  return b < a ? 0 : Math.round((b - a) / DAY_MS) + 1;
}

/**
 * Env `METRICS_ROLLUP` (e `METRICS_MEMBER_ROLLUP`, mesmo formato): ausente, `off` ou valor desconhecido = desligado; `on` = todas as contas
 * (as novas inclusive); `orgs:<id>,<id>` = só essas; `except:<id>,<id>` = todas MENOS essas (o
 * jeito de desligar uma conta com o padrão ligado). `except:` falha fechado: só vale com pelo menos
 * um id e todos com forma de id de documento (`EXCEPT_ID_RE`); lista vazia ou com QUALQUER entrada
 * inválida = desligado para todas (como valor desconhecido), nunca "ligado para todas".
 */
const EXCEPT_ID_RE = /^[a-z0-9]{20,40}$/;
export function parseMetricsRollupFlag(raw: string | undefined, organizationId: string): boolean {
  const value = (raw ?? "").trim();
  const lower = value.toLowerCase();
  if (lower === "on") return true;
  const ids = (prefix: string) =>
    value
      .slice(prefix.length)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  if (lower.startsWith("orgs:")) return ids("orgs:").includes(organizationId);
  if (lower.startsWith("except:")) {
    const listed = ids("except:");
    // Um id truncado ou digitado errado pode ser justamente a conta que se queria desligar:
    // qualquer entrada inválida desliga tudo, em vez de deixar essa conta ligada em silêncio.
    if (listed.length === 0 || !listed.every((id) => EXCEPT_ID_RE.test(id))) return false;
    return !listed.includes(organizationId);
  }
  return false;
}

type Meta = Record<string, unknown> | undefined;

/**
 * A mensagem entra nas métricas? Fora: nota interna, histórico importado do aparelho e aviso da
 * agenda (`metadata.schedNotice`: saída da empresa montada pelo servidor, que não passa pelos
 * ganchos e não é fala da equipe). Balão 2 em diante de uma resposta da IA (`metadata.replyPart`) também
 * não: a primeira mensagem representa a resposta inteira.
 */
export function countsForMetrics(message: { isInternal?: boolean; direction?: string; metadata?: Meta }): boolean {
  if (message.isInternal === true || message.direction === "internal") return false;
  const meta = message.metadata;
  if (meta?.importedFromHistory === true) return false;
  if (meta?.schedNotice !== undefined) return false;
  if (meta?.replyPart !== undefined) return false;
  return true;
}

/**
 * Quem "falou" numa saída. `auto` = resposta automática do aparelho (`metadata.autoReply`), eco de
 * outro app (`viaApp`) e boas-vindas automática; `campaign` = disparo de campanha. Só `ai` e
 * `human` são RESPOSTA (encerram a espera do cliente).
 * DEPENDÊNCIA: `metadata.autoReply` é gravada por outro PR (ingest do aparelho) e, no passado, pela
 * op `opsConversations:internalRestampFirstResponse`. Sem esse PR publicado a marca não existe e a
 * saudação automática conta como `human`: ligue `METRICS_ROLLUP` só depois dele.
 */
export function outboundDim(senderType: string, metadata: Meta): OutboundDim {
  if (metadata?.autoReply === true) return "auto";
  if (metadata?.viaApp === "other" || metadata?.viaApp === "page_inbox") return "auto";
  if (metadata?.campaign !== undefined) return "campaign";
  if (metadata?.inboundWelcome !== undefined) return "auto";
  return senderType === "ai" ? "ai" : "human";
}
export function isReplyDim(dim: OutboundDim): dim is "ai" | "human" {
  return dim === "ai" || dim === "human";
}

// ── Carimbo do dia da conversa (`conversations.dayStamp`) ───────────────────

export type DayStamp = { day: string; flags: string };
type ConvMetric = "conv_active" | "conv_ai" | "conv_human" | "conv_both";
const ROLE_FLAG = { customer: "c", ai: "a", human: "h" } as const;
const ROLE_METRIC = { customer: "conv_active", ai: "conv_ai", human: "conv_human" } as const;

/**
 * Um papel (cliente, IA, pessoa) falou na conversa no dia UTC `day`. Devolve o carimbo novo
 * (`null` = não muda) e as métricas a incrementar. Cada papel é marcado UMA vez por conversa e dia.
 * `conv_ai`/`conv_human`/`conv_both` só contam em conversa ATIVA no dia (o cliente falou): a
 * resposta marcada antes do cliente fica pendente e é contada quando ele fala, de modo que a ordem
 * das mensagens no dia não muda o resultado. Follow-up da IA sem retorno do cliente não conta.
 * Mensagem de um dia ANTERIOR ao carimbo (aparelho sincronizando atrasado) não mexe em nada.
 */
export function advanceDayStamp(
  stamp: DayStamp | undefined,
  day: string,
  role: keyof typeof ROLE_FLAG
): { stamp: DayStamp | null; bumps: ConvMetric[] } {
  if (stamp && stamp.day > day) return { stamp: null, bumps: [] };
  const flags = stamp && stamp.day === day ? stamp.flags : "";
  const flag = ROLE_FLAG[role];
  if (flags.includes(flag)) return { stamp: null, bumps: [] };
  const next = flags + flag;
  const both = next.includes("a") && next.includes("h");
  const bumps: ConvMetric[] = [];
  if (role === "customer") {
    bumps.push("conv_active");
    if (next.includes("a")) bumps.push("conv_ai");
    if (next.includes("h")) bumps.push("conv_human");
    if (both) bumps.push("conv_both");
  } else if (next.includes("c")) {
    bumps.push(ROLE_METRIC[role]);
    if (both) bumps.push("conv_both");
  }
  return { stamp: { day, flags: next }, bumps };
}
