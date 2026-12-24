// Aba Pedidos do catálogo: períodos no fuso da organização, rótulos das
// situações e impressão da lista de separação. Puro.
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { formatLocale } from "@/i18n/formatLocale";
import { addLocalDays, zonedDayBounds, zonedToday, type LocalDate } from "@/lib/agendaZone";
import type { DisplayStatus, OrderFilter } from "../../convex/lib/catalogOrderReport";
import { enumParam } from "@/lib/searchParamState";

export const PERIODS = ["hoje", "7dias", "mes", "mes-passado"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABELS = defineCopy((): Record<Period, string> => ({
  hoje: t`Hoje`,
  "7dias": t`7 dias`,
  mes: t`Este mês`,
  "mes-passado": t`Mês passado`,
}));

/** Filtros na URL em português; o servidor usa os nomes internos. */
export const FILTER_PARAMS = ["todos", "vendidos", "com-a-equipe", "em-montagem", "abandonados", "descartados"] as const;
export type FilterParam = (typeof FILTER_PARAMS)[number];

export const FILTER_OF: Record<FilterParam, OrderFilter> = {
  todos: "all",
  vendidos: "sold",
  "com-a-equipe": "with_team",
  "em-montagem": "building",
  abandonados: "abandoned",
  descartados: "discarded",
};

export const FILTER_LABELS = defineCopy((): Record<FilterParam, string> => ({
  todos: t`Todos`,
  vendidos: t`Vendidos`,
  "com-a-equipe": t`Com a equipe`,
  "em-montagem": t`Em montagem`,
  abandonados: t`Abandonados`,
  descartados: t`Descartados`,
}));

export const periodParam = enumParam(PERIODS, "mes");
export const filterParam = enumParam(FILTER_PARAMS, "todos");

export const STATUS_LABELS = defineCopy((): Record<DisplayStatus, string> => ({
  sold: t`Vendido`,
  with_team: t`Com a equipe`,
  building: t`Em montagem`,
  abandoned: t`Abandonado`,
  discarded: t`Descartado`,
}));

export const STATUS_BADGE: Record<DisplayStatus, "success" | "warning" | "default" | "error"> = {
  sold: "success",
  with_team: "warning",
  building: "default",
  abandoned: "error",
  discarded: "default",
};

const firstOfMonth = (date: LocalDate): LocalDate => `${date.slice(0, 7)}-01` as LocalDate;

/** `[from, to)` do período no fuso da organização. */
export function periodRange(period: Period, now: number, tz: string): { from: number; to: number } {
  const today = zonedToday(now, tz);
  const endOfToday = zonedDayBounds(today, tz).end;
  switch (period) {
    case "hoje":
      return { from: zonedDayBounds(today, tz).start, to: endOfToday };
    case "7dias":
      return { from: zonedDayBounds(addLocalDays(today, -6), tz).start, to: endOfToday };
    case "mes":
      return { from: zonedDayBounds(firstOfMonth(today), tz).start, to: endOfToday };
    case "mes-passado": {
      const thisMonth = firstOfMonth(today);
      const lastMonth = firstOfMonth(addLocalDays(thisMonth, -1));
      return { from: zonedDayBounds(lastMonth, tz).start, to: zonedDayBounds(thisMonth, tz).start };
    }
  }
}

/** Conversão em % (montados no período que viraram venda); `null` sem pedidos. */
export function conversionPercent(created: number, sold: number): number | null {
  if (created <= 0) return null;
  return Math.round((sold / created) * 100);
}

const PRINT_CSS_CLASS = `body{font-family:system-ui,sans-serif;margin:24px;color:#111}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #ccc;padding:8px 6px;vertical-align:top}
.box{width:18px}.box::before{content:"";display:inline-block;width:14px;height:14px;border:1.5px solid #111}
.qty{width:48px;font-weight:600}.code{width:120px;color:#555;font-family:monospace}`;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type PrintableOrder = {
  code: string;
  customer?: string;
  dateLabel: string;
  delivery: boolean;
  items: { code: string; name: string; variant?: string; quantity: number }[];
};

/** Página mínima da lista de separação, para imprimir numa janela à parte. */
export function separationPrintHtml(order: PrintableOrder): string {
  const rows = order.items
    .map(
      (item) =>
        // eslint-disable-next-line lingui/no-unlocalized-strings -- marcação HTML da lista impressa
        `<tr><td class="box"></td><td class="qty">${item.quantity}x</td><td>${escapeHtml(item.name)}${
          item.variant ? ` <small>(${escapeHtml(item.variant)})</small>` : ""
        }</td><td class="code">${escapeHtml(item.code)}</td></tr>`,
    )
    .join("");
  const units = order.items.reduce((sum, item) => sum + item.quantity, 0);
  const code = order.code;
  const title = escapeHtml(t`Pedido ${code}`);
  const lang = formatLocale();
  const unitsLabel = escapeHtml(units === 1 ? t`1 unidade` : t`${units} unidades`);
  const delivery = escapeHtml(order.delivery ? t`Entrega (frete a combinar)` : t`Entrega não pedida`);
  const customer = order.customer ? ` - ${escapeHtml(order.customer)}` : "";
  // eslint-disable-next-line lingui/no-unlocalized-strings -- marcação HTML da lista impressa
  const head = `<head><meta charset="utf-8"><title>${title}</title><style>${PRINT_CSS_CLASS}</style></head>`;
  const summary = `${escapeHtml(order.dateLabel)} · ${unitsLabel} · ${delivery}`;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- marcação HTML da lista impressa
  return `<!doctype html><html lang="${lang}">${head}<body><h1>${title}${customer}</h1><p>${summary}</p><table>${rows}</table></body></html>`;
}
