/**
 * Presença "online agora" + último acesso (painel /admin). Regras puras.
 *
 * Por que tabela própria e não `@convex-dev/presence`: o convex instalado é 1.31.2. O 0.4.x do
 * componente exige convex ^1.36.1 (upgrade proibido nesta entrega) e o 0.3.0, compatível por
 * peer, grava a cada heartbeat (sessão + sala) e agenda um timeout por sessão: escrita por
 * heartbeat sem trava, com orçamento de I/O apertado. Aqui: uma linha por usuário, escrita só
 * quando o último registro tem mais de `PRESENCE_WRITE_EVERY_MS` ou a área/org mudou (com
 * piso de `PRESENCE_MIN_WRITE_GAP_MS` mesmo assim); o
 * resto do tempo o heartbeat é uma leitura por índice. A consulta "online agora" recebe o
 * `since` do cliente (arredondado ao minuto), então nenhuma query lê o relógio. O custo dessa
 * escolha (o componente resolve): sem fan-out por sessão/aba, "offline" é só `lastSeenAt` velho.
 */

/** Áreas permitidas (chaves curtas das rotas do app). Nunca URL, id ou query string. */
export const PRESENCE_AREAS = [
  "painel",
  "pipeline",
  "contatos",
  "entrada",
  "tarefas",
  "calendario",
  "agenda",
  "repasses",
  "equipe",
  "auditoria",
  "formularios",
  "campanhas",
  "grupos",
  "central",
  "configuracao-inicial",
  "configuracoes",
  "copiloto",
  "comecar",
  "suporte",
  "admin",
  "outro",
] as const;
export type PresenceArea = (typeof PRESENCE_AREAS)[number];

export const PRESENCE_AREA_MAX_LEN = 32;
/** Intervalo mínimo entre escritas do mesmo usuário na mesma área/org. */
export const PRESENCE_WRITE_EVERY_MS = 45_000;
/** Piso entre escritas mesmo quando a área/org muda (navegação rápida não vira escrita por clique). */
export const PRESENCE_MIN_WRITE_GAP_MS = 10_000;
/** Janela máxima de "online agora" (o `since` não pode recuar mais que isso). */
export const ONLINE_MAX_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ONLINE_MAX_ROWS = 100;
/**
 * Janela máxima de "visto recentemente" (`recentlyOnline`: `before - since`). `userPresence` NÃO é purgada
 * por nenhum cron nem pela purga de org (uma linha por usuário, sobrescrita no heartbeat; só some se o
 * usuário for apagado), então toda a história desde que o heartbeat existe está lá; o teto é de produto/custo.
 */
export const RECENT_MAX_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Janelas que a tela oferece (todas ≤ `RECENT_MAX_WINDOW_MS`). */
export const RECENT_WINDOWS_MS = [24 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000, 30 * 24 * 60 * 60 * 1000] as const;

/** Área válida (allowlist + tamanho), senão `null`. */
export function normalizePresenceArea(raw: string): PresenceArea | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > PRESENCE_AREA_MAX_LEN) return null;
  return (PRESENCE_AREAS as readonly string[]).includes(raw) ? (raw as PresenceArea) : null;
}

/** Decide se o heartbeat grava: 45 s na mesma área/org; área/org mudou = grava, mas nunca antes de 10 s. */
export function shouldWritePresence(
  existing: { lastSeenAt: number; area: string; organizationId?: string | null } | null,
  next: { area: string; organizationId?: string | null },
  now: number,
): boolean {
  if (!existing) return true;
  const elapsed = now - existing.lastSeenAt;
  if (elapsed < PRESENCE_MIN_WRITE_GAP_MS) return false;
  if (existing.area !== next.area) return true;
  if ((existing.organizationId ?? null) !== (next.organizationId ?? null)) return true;
  return elapsed >= PRESENCE_WRITE_EVERY_MS;
}
