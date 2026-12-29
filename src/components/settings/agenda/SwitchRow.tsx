import { useId } from "react";
import { Switch } from "@/components/ui/Switch";

/** Linha título + descrição + chave dos formulários da Agenda. */
export function SwitchRow({ title, description, checked, onChange, disabled }: { title: string; description?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      {/* O texto é o rótulo da chave: tocar nele também liga e desliga. */}
      <label htmlFor={id} className={disabled ? "min-w-0 flex-1" : "min-w-0 flex-1 cursor-pointer"}>
        <span className="block text-sm font-medium text-text-primary">{title}</span>
        {description && <span className="mt-0.5 block text-sm text-text-muted">{description}</span>}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} label={title} hideLabel disabled={disabled} />
    </div>
  );
}
