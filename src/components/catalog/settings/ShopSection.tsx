import { t } from "@lingui/core/macro";
import { useState } from "react";
import { ShoppingBag } from "lucide-react";
import { SectionCard } from "@/components/ui/SectionCard";
import { Switch } from "@/components/ui/Switch";

interface ShopSectionProps {
  enabled: boolean;
  canEdit: boolean;
  onChange: (enabled: boolean) => Promise<void>;
}

export function ShopSection({ enabled, canEdit, onChange }: ShopSectionProps) {
  const [busy, setBusy] = useState(false);
  const change = async (next: boolean) => {
    setBusy(true);
    try {
      await onChange(next);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SectionCard
      title={t`Extensão Loja`}
      description={t`Para lojas: acrescenta ao catálogo as abas Pedidos, Combinações e Perfil.`}
      icon={<ShoppingBag size={20} aria-hidden="true" />}
    >
      <Switch
        label={t`Usar a extensão Loja`}
        description={t`Desligar esconde essas três abas. O que foi registrado nelas continua guardado.`}
        checked={enabled}
        disabled={!canEdit || busy}
        onCheckedChange={(v) => void change(v)}
      />
    </SectionCard>
  );
}
