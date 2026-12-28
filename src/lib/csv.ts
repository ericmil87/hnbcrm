import { formatLocale } from "@/i18n/formatLocale";

export type CsvCell = string | number | null;

/**
 * Planilha em texto. Em português e espanhol o Excel espera ponto e vírgula e vírgula decimal; em
 * inglês, vírgula e ponto. Texto que começaria uma fórmula ganha um apóstrofo (nome de cliente é
 * digitado por terceiros).
 */
export function toCsv(rows: readonly (readonly CsvCell[])[], locale: string = formatLocale()): string {
  const english = locale.toLowerCase().startsWith("en");
  const separator = english ? "," : ";";
  const cell = (value: CsvCell): string => {
    if (value === null) return "";
    if (typeof value === "number") return english ? String(value) : String(value).replace(".", ",");
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[";,\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map((row) => row.map(cell).join(separator)).join("\r\n");
}

/** "Bia Souza" → "bia-souza". */
export function fileSlug(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function downloadCsv(fileName: string, csv: string): void {
  // BOM: sem ele o Excel lê os acentos errado.
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
