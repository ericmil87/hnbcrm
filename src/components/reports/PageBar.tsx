import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Menu, type MenuItem } from "@/components/ui/Menu";
import { Select } from "@/components/ui/Select";
import { Tabs, type TabItem } from "@/components/ui/Tabs";

export interface PageBarProps {
  idPrefix: string;
  pages: Array<Pick<TabItem, "id" | "label">>;
  active: string;
  onChange: (id: string) => void;
  onCreate: () => void;
  /** Ausentes = a pessoa não pode alterar a página aberta. */
  onRename?: () => void;
  onDelete?: () => void;
  wide: boolean;
}

/**
 * As páginas de Relatórios. No computador, abas que quebram de linha; no celular, um seletor: com páginas próprias
 * as abas passariam da tela sem nada dizer que há mais.
 */
export function PageBar({ idPrefix, pages, active, onChange, onCreate, onRename, onDelete, wide }: PageBarProps) {
  const actions: MenuItem[] = [
    ...(onRename ? [{ id: "rename", label: t`Renomear página`, icon: <Pencil size={16} aria-hidden="true" />, onSelect: onRename }] : []),
    ...(onDelete ? [{ id: "delete", label: t`Excluir página`, icon: <Trash2 size={16} aria-hidden="true" />, onSelect: onDelete, danger: true }] : []),
  ];
  const buttons = (
    <div className="flex shrink-0 items-center gap-1">
      {actions.length > 0 && (
        <Menu
          ariaLabel={t`Opções da página`}
          items={actions}
          trigger={(trigger) => (
            <Button {...trigger} variant="ghost" iconOnly className="min-h-11 min-w-11" aria-label={t`Opções da página`}>
              <Ellipsis size={20} aria-hidden="true" />
            </Button>
          )}
        />
      )}
      <Button variant="ghost" className="min-h-11 min-w-11 px-3" onClick={onCreate}>
        <Plus size={18} aria-hidden="true" />
        <span className="sr-only lg:not-sr-only">
          <Trans>Nova página</Trans>
        </span>
      </Button>
    </div>
  );
  if (wide) {
    return (
      <div className="flex items-end gap-2 border-b border-border-subtle print:hidden">
        <Tabs value={active} onValueChange={onChange} items={pages} ariaLabel={t`Páginas de relatório`} idPrefix={idPrefix} className="min-w-0 flex-wrap overflow-visible border-b-0" />
        {buttons}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 print:hidden">
      <div className="min-w-0 flex-1">
        <Select aria-label={t`Página`} value={active} onValueChange={onChange} options={pages.map(({ id, label }) => ({ value: id, label }))} />
      </div>
      {buttons}
    </div>
  );
}
