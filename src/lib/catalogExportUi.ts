// Exportar o catálogo: passagem do que a tela mostra para o filtro do servidor. Puro.
import { t } from "@lingui/core/macro";
import { tServer } from "@/i18n/serverText";
import { defineCopy } from "@/i18n/defineCopy";
import { formatCount } from "./format";
import { itemLabel, type ItemLabels } from "./catalogItemLabel";
import { parsePriceCents } from "../../convex/lib/catalogImport";
import type { CatalogExportFilter } from "../../convex/lib/catalogExport";
import { NONE_VALUE, type CatalogFilters } from "./catalogFilters";

/** O recorte da lista que a janela de exportação não edita: a aba e os filtros dos campos do ramo. */
export type ListCut = Pick<CatalogExportFilter, "view" | "fieldFilters">;

/** Busca, filtros, aba e filtros de campo da tela → filtro da exportação (o que está "desligado" some). */
export function filterFromScreen(term: string, f: CatalogFilters, cut: ListCut = {}): CatalogExportFilter {
  const filter: CatalogExportFilter = {};
  if (cut.view !== undefined && cut.view !== "all") filter.view = cut.view;
  if (cut.fieldFilters?.length) filter.fieldFilters = cut.fieldFilters;
  if (term.trim()) filter.search = term.trim();
  if (f.category !== null) filter.category = f.category;
  if (f.brand !== null) filter.brand = f.brand;
  if (f.tag !== null) filter.tag = f.tag;
  if (f.itemType === "produtos" || f.itemType === "servicos") filter.itemType = f.itemType === "servicos" ? "service" : "product";
  if (f.availability !== "todas") filter.availability = f.availability;
  if (f.visibility === "visiveis" || f.visibility === "ocultos") filter.visibility = f.visibility;
  // "Sem perfil" é só da tela: a exportação não filtra por perfil.
  if (f.missing !== "nada" && f.missing !== "perfil") filter.missing = f.missing;
  return filter;
}

const VIEW_NAMES = defineCopy(() => ({ all: t`Tudo`, company: t`Da empresa`, mine: t`Em meu nome`, management: t`Gestão` }));

/** Uma linha por parte do recorte ligada; vazio = nenhuma. */
export function describeListCut({ view, fieldFilters }: ListCut): string[] {
  const lines: string[] = [];
  if (view !== undefined && view !== "all") {
    const name = VIEW_NAMES[view];
    lines.push(t`Aba da lista: ${name}`);
  }
  if (fieldFilters?.length) {
    const count = formatCount(fieldFilters.length);
    lines.push(t`Filtros de campo da lista: ${count}`);
  }
  return lines;
}

/** "29,70", "R$ 30" ou vazio → centavos; `null` quando não é um preço. Vazio = `undefined`. */
export function priceInputToCents(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return parsePriceCents(trimmed);
}

export { NONE_VALUE };

export type ExportJobView =
  | { state: "working"; label: string }
  | { state: "ready"; rows: number; fileName: string }
  | { state: "failed"; message: string };

interface JobLike {
  status: "queued" | "running" | "completed" | "failed" | "expired";
  rowCount?: number;
  resultFileName?: string;
  error?: string;
  progress?: { processed: number };
}

/** O que mostrar da tarefa de exportação enquanto ela anda. */
export function describeJob(job: JobLike | undefined): ExportJobView {
  if (!job || job.status === "queued") return { state: "working", label: t`Na fila…` };
  if (job.status === "running") {
    const done = job.progress?.processed ?? 0;
    const count = formatCount(done);
    return { state: "working", label: done > 0 ? t`Lendo o catálogo… ${count}` : t`Gerando o arquivo…` };
  }
  if (job.status === "completed") return { state: "ready", rows: job.rowCount ?? 0, fileName: job.resultFileName ?? "produtos" };
  if (job.status === "expired") return { state: "failed", message: t`O arquivo expirou. Gere de novo.` };
  return { state: "failed", message: tServer(job.error?.trim()) || t`Não foi possível gerar o arquivo.` };
}

/** Exportação parada há mais que isto não bloqueia uma nova (o servidor a encerra como falha). */
const STALE_JOB_MS = 30 * 60_000;

export interface HistoryJob extends JobLike {
  createdAt: number;
  expiresAt: number;
}

export interface ExportHistoryView {
  state: "working" | "ready" | "failed" | "expired";
  label: string;
}

/** Uma linha da lista de exportações. O arquivo vence antes de o servidor marcar `expired`. */
export function describeHistoryJob(job: HistoryJob, now: number, labels?: ItemLabels): ExportHistoryView {
  if (job.status === "queued") return { state: "working", label: t`Na fila…` };
  if (job.status === "running") return { state: "working", label: t`Gerando o arquivo…` };
  if (job.status === "failed") {
    const reason = tServer(job.error?.trim()) || t`Não foi possível gerar o arquivo.`;
    return { state: "failed", label: t`Falhou: ${reason}` };
  }
  if (job.status === "expired" || job.expiresAt <= now) return { state: "expired", label: t`Expirado: gere de novo` };
  const rows = job.rowCount ?? 0;
  const count = formatCount(rows);
  const items = itemLabel(rows, labels);
  return { state: "ready", label: t`Pronto: ${count} ${items}` };
}

export const hasActiveExport = (jobs: readonly HistoryJob[], now: number) =>
  jobs.some((job) => (job.status === "queued" || job.status === "running") && now - job.createdAt < STALE_JOB_MS);
