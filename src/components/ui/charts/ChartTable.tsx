/**
 * "Ver em tabela": o gráfico por dia só conta o valor de cada dia a quem passa o ponteiro. O alternador troca o
 * desenho por uma tabela com os mesmos números, alcançável por teclado e leitor de tela.
 */
import { useState, type ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { ChartColumn, Table2 } from "lucide-react";
import { Button } from "@/components/ui/Button";

export interface ChartTableProps {
  /** Nome da tabela para quem ouve a tela. */
  caption: string;
  /** Cabeçalho; a primeira coluna nomeia a linha. */
  header: readonly string[];
  /** Linhas já escritas, na ordem de `header`. */
  rows: readonly (readonly string[])[];
  /** O gráfico. */
  children: ReactNode;
}

export function ChartTable({ caption, header, rows, children }: ChartTableProps) {
  const [table, setTable] = useState(false);
  const Icon = table ? ChartColumn : Table2;
  return (
    <div>
      {table ? (
        <table className="w-full border-collapse text-sm text-text-primary">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border text-xs text-text-secondary">
              {header.map((title, i) => (
                <th key={title} scope="col" className={i === 0 ? "py-2 text-left font-medium" : "py-2 pl-2 text-right font-medium"}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, ...cells]) => (
              <tr key={name} className="border-b border-border-subtle tabular-nums">
                <th scope="row" className="py-1.5 text-left font-normal">
                  {name}
                </th>
                {cells.map((cell, i) => (
                  <td key={header[i + 1]} className="py-1.5 pl-2 text-right">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        children
      )}
      <Button variant="ghost" className="mt-1 min-h-11 print:hidden" onClick={() => setTable((on) => !on)}>
        <Icon size={16} aria-hidden="true" />
        {table ? t`Ver gráfico` : t`Ver em tabela`}
      </Button>
    </div>
  );
}
