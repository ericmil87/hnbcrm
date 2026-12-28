/**
 * Prévia "Antes → Depois" e hash de estado das tools de configuração do
 * Atendente IA no Copiloto (fv2-16). Módulo PURO (sem `_generated`, sem I/O):
 * o executor em `copilotConfigTools.ts` monta os snapshots `before`/`after` e
 * grava o resultado em `pendingActions.preview`; o hash do `before` vai em
 * `args.beforeHash` e é recalculado na confirmação.
 */
import { oneLine } from "./pendingPreview";

export type ConfigSnapshot = Record<string, unknown>;

/** Frase fixa de risco do autopilot (também usada pelo executor). */
export const AUTOPILOT_RISK_LINE = "A IA vai responder sozinha aos clientes, sem aprovação";

const DAY_LABELS: Record<number, string> = {
  0: "dom",
  1: "seg",
  2: "ter",
  3: "qua",
  4: "qui",
  5: "sex",
  6: "sáb",
};
/** Ordem da semana para exibição: segunda primeiro, domingo por último. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export type DiffLine = { type: "-" | "+"; line: string };

const textLines = (s: string): string[] => s.split(/\r?\n/).filter((l) => l.trim().length > 0);

/** Separa o que sobra de `lines` depois de descontar, uma a uma, as linhas de `other`. */
function subtractLines(lines: string[], other: string[]): { only: string[]; kept: string[] } {
  const left = new Map<string, number>();
  for (const l of other) left.set(l.trim(), (left.get(l.trim()) ?? 0) + 1);
  const only: string[] = [];
  const kept: string[] = [];
  for (const l of lines) {
    const n = left.get(l.trim()) ?? 0;
    if (n > 0) {
      left.set(l.trim(), n - 1);
      kept.push(l.trim());
    } else only.push(l.trimEnd());
  }
  return { only, kept };
}

/**
 * Diff de linhas simples (multiconjunto, comparação sem espaços nas pontas):
 * linhas só do `before` saem como "-", linhas só do `after` como "+". Linhas
 * vazias são ignoradas. Se as linhas em comum mudaram de ORDEM, o diff não teria
 * como mostrar isso: sai tudo como "-" e entra tudo como "+".
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = textLines(before);
  const b = textLines(after);
  const removed = subtractLines(a, b);
  const added = subtractLines(b, a);
  const reordered = removed.kept.some((l, i) => l !== added.kept[i]);
  return [
    ...(reordered ? a.map((l) => l.trimEnd()) : removed.only).map((line): DiffLine => ({ type: "-", line })),
    ...(reordered ? b.map((l) => l.trimEnd()) : added.only).map((line): DiffLine => ({ type: "+", line })),
  ];
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  return value;
}

/**
 * Hash determinístico (FNV-1a 32 + djb2 32 sobre o JSON canônico, chaves
 * ordenadas, `undefined` ignorado). Não é criptográfico: serve só para detectar
 * que o estado mudou entre a proposta e a confirmação.
 */
export function hashBefore(value: unknown): string {
  const text = JSON.stringify(canonical(value) ?? null);
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    fnv = Math.imul(fnv ^ c, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) + c) >>> 0;
  }
  return fnv.toString(16).padStart(8, "0") + djb.toString(16).padStart(8, "0");
}

type Schedule = { timezone: string; startHour: number; endHour: number; days?: number[] } | null | undefined;

export function formatDays(days: number[] | undefined): string {
  const set = new Set(days ?? []);
  if (!days || days.length === 0 || set.size >= 7) return "todos os dias";
  const ordered = WEEK_ORDER.filter((d) => set.has(d));
  const runs: number[][] = [];
  for (const d of ordered) {
    const last = runs[runs.length - 1];
    if (last && WEEK_ORDER.indexOf(last[last.length - 1]!) + 1 === WEEK_ORDER.indexOf(d)) last.push(d);
    else runs.push([d]);
  }
  return runs
    .map((r) =>
      r.length >= 3
        ? `${DAY_LABELS[r[0]!]} a ${DAY_LABELS[r[r.length - 1]!]}`
        : r.map((d) => DAY_LABELS[d]).join(", ")
    )
    .join(", ");
}

export function formatSchedule(schedule: Schedule): string {
  if (!schedule) return "sempre (24 h)";
  return `${formatDays(schedule.days)}, ${schedule.startHour}h às ${schedule.endHour}h (${schedule.timezone})`;
}

/** O trecho novo, quando `after` é o `before` intacto seguido de linhas novas; senão `null`. */
function appendedText(before: string, after: string): string | null {
  if (!after.startsWith(before)) return null;
  const rest = after.slice(before.length);
  if (!rest.trim() || !(before.endsWith("\n") || /^\r?\n/.test(rest))) return null;
  return rest.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
}

/**
 * Texto longo: uma frase com o efeito e TODAS as linhas que saem e entram, sem
 * corte (recolher é da tela). Só as linhas que não mudam aparecem resumidas.
 */
function longTextBlock(label: string | null, before: unknown, after: unknown): string[] {
  const b = typeof before === "string" ? before : "";
  const a = typeof after === "string" ? after : "";
  const out: string[] = label ? [label] : [];
  const added = b.trim() ? appendedText(b, a) : a.trimEnd();
  if (added !== null) {
    out.push(b.trim() ? "Só acrescenta este trecho. O resto continua igual." : "Hoje está vazio. Entra este texto.");
    for (const l of added.split(/\r?\n/)) out.push(`+ ${l}`);
    return out;
  }
  out.push("Troca o texto inteiro.");
  const diff = diffLines(b, a);
  for (const d of diff) out.push(`${d.type} ${d.line}`);
  if (diff.length === 0) out.push("(só mudam espaços ou linhas em branco)");
  else {
    const same = textLines(b).length - diff.filter((d) => d.type === "-").length;
    if (same > 0) out.push(same === 1 ? "(1 linha continua igual)" : `(${same} linhas continuam iguais)`);
  }
  return out;
}

/**
 * Versão do cartão devolvida ao MODELO: sem as linhas do texto ("- "/"+ "), que
 * ele já tem nos argumentos da própria chamada. Cabeçalho, efeito e avisos ficam.
 */
export function summarizeConfigPreview(preview: string): string {
  const lines = preview.split("\n");
  const kept = lines.filter((l) => !/^[-+] /.test(l));
  return kept.length === lines.length ? preview : [...kept, "(texto completo no cartão)"].join("\n");
}

function scalarBlock(label: string | null, before: string, after: string): string[] {
  return [...(label ? [label] : []), `Antes: ${oneLine(before, Infinity)}`, `Depois: ${oneLine(after, Infinity)}`];
}

const MODE_LABEL: Record<string, string> = {
  suggest: "Sugestão (a IA prepara rascunhos e você aprova)",
  autopilot: "Automático / autopilot (a IA responde sozinha)",
  classify: "Só classificar (a IA acompanha a conversa, atualiza o lead e move de etapa; não responde nem deixa rascunho)",
};

const FOLLOW_MODE_LABEL: Record<string, string> = {
  off: "desligado",
  draft: "preparar rascunho",
  send: "enviar sozinha",
};

function followUpsText(f: unknown): string {
  const fu = (f ?? { mode: "draft" }) as {
    mode?: string;
    maxChain?: number;
    quietStartHour?: number;
    quietEndHour?: number;
    dailyCap?: number;
  };
  const parts = [`modo ${FOLLOW_MODE_LABEL[fu.mode ?? "draft"] ?? fu.mode}`];
  if (fu.maxChain !== undefined) parts.push(`até ${fu.maxChain} seguidos sem resposta`);
  if (fu.quietStartHour !== undefined || fu.quietEndHour !== undefined) {
    parts.push(`janela ${fu.quietStartHour ?? 8}h às ${fu.quietEndHour ?? 20}h`);
  }
  if (fu.dailyCap !== undefined) parts.push(fu.dailyCap === 0 ? "sem teto diário" : `teto de ${fu.dailyCap} por dia`);
  return parts.join(", ");
}

function yesNo(v: unknown): string {
  return v === true ? "ligado" : "desligado";
}

function listDiff(before: string[], after: string[]): string[] {
  const added = after.filter((k) => !before.includes(k));
  const removed = before.filter((k) => !after.includes(k));
  const out: string[] = [];
  if (added.length) out.push(`+ ${added.map((k) => oneLine(k, Infinity)).join("; ")}`);
  if (removed.length) out.push(`- ${removed.map((k) => oneLine(k, Infinity)).join("; ")}`);
  return out;
}

/**
 * Prévia PT-BR "Antes → Depois", sem markdown pesado. Pode passar de uma
 * mensagem do Telegram: quem envia divide em partes.
 * `before`/`after` são snapshots dos campos que a tool toca; `attendant` (nome
 * do atendente) pode vir em qualquer um dos dois.
 */
export function buildConfigPreview(tool: string, before: ConfigSnapshot, after: ConfigSnapshot): string {
  const who = (after.attendant ?? before.attendant) as string | undefined;
  const head = (what: string) => (who ? `Atendente "${oneLine(who)}": ${what}` : what);
  const lines: string[] = [];
  switch (tool) {
    case "updateAttendantPersona": {
      lines.push(head("jeito de atender (persona)"));
      if ("name" in after) lines.push(...scalarBlock("Nome", String(before.name ?? ""), String(after.name ?? "")));
      if ("systemPrompt" in after) lines.push(...longTextBlock("Persona", before.systemPrompt, after.systemPrompt));
      if ("language" in after) {
        lines.push(...scalarBlock("Idioma", String(before.language ?? "pt-BR"), String(after.language ?? "pt-BR")));
      }
      break;
    }
    case "updateAttendantKnowledge":
      lines.push(head("o que a IA sabe (conhecimento)"));
      lines.push(...longTextBlock(null, before.knowledge, after.knowledge));
      break;
    case "setAttendantMode":
      lines.push(head("modo de atendimento"));
      lines.push(...scalarBlock(null, MODE_LABEL[String(before.mode)] ?? String(before.mode), MODE_LABEL[String(after.mode)] ?? String(after.mode)));
      if (after.mode === "autopilot") lines.push(`Atenção: ${AUTOPILOT_RISK_LINE}.`);
      break;
    case "setAttendantHours":
      lines.push(head("horário de atendimento"));
      lines.push(...scalarBlock(null, formatSchedule(before.schedule as Schedule), formatSchedule(after.schedule as Schedule)));
      break;
    case "setHandoffRules": {
      const b = (before.handoffKeywords as string[] | undefined) ?? [];
      const a = (after.handoffKeywords as string[] | undefined) ?? [];
      lines.push(head("quando chamar a equipe (palavras de repasse)"));
      lines.push(`Antes: ${b.length} palavra${b.length === 1 ? "" : "s"}/frase${b.length === 1 ? "" : "s"}`);
      lines.push(`Depois: ${a.length} palavra${a.length === 1 ? "" : "s"}/frase${a.length === 1 ? "" : "s"}`);
      lines.push(...listDiff(b, a));
      lines.push('Obs.: com lista configurada, "atendente" ou "humano" soltos em mensagem curta deixam de chamar a equipe; só as frases valem.');
      break;
    }
    case "setFollowUpSettings":
      lines.push(head("follow-up automático"));
      lines.push(...scalarBlock(null, followUpsText(before.followUps), followUpsText(after.followUps)));
      if (before.attendantMode === "classify") {
        lines.push('Atenção: com o Atendente IA em "Só classificar" o follow-up automático fica desligado, seja qual for esta configuração.');
      }
      if ((after.followUps as { mode?: string } | null | undefined)?.mode === "send") {
        lines.push(
          before.attendantMode === "autopilot"
            ? "Atenção: a IA vai enviar os follow-ups sozinha, sem aprovação."
            : "Atenção: os follow-ups serão enviados sozinhos quando o Atendente IA estiver em Responder sozinha."
        );
      }
      break;
    case "setAiFeatures": {
      lines.push("Recursos de IA (áudio e imagens)");
      if ("visionEnabled" in after) {
        lines.push(...scalarBlock("Leitura de imagens", yesNo(before.visionEnabled), yesNo(after.visionEnabled)));
      }
      const tb = (before.transcription ?? {}) as Record<string, unknown>;
      const ta = (after.transcription ?? {}) as Record<string, unknown>;
      for (const label of Object.keys(ta)) {
        lines.push(...scalarBlock(`Transcrição de áudio — ${oneLine(label)}`, yesNo(tb[label]), yesNo(ta[label])));
      }
      break;
    }
    default:
      lines.push(head("configuração"));
  }
  return lines.join("\n");
}
