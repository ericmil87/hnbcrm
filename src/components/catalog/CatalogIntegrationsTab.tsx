import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { Trans } from "@lingui/react/macro";
import { MessageCircle, RefreshCw, ShoppingBag, Store, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/Badge";

const SOURCE_COPY = defineCopy(() => ({
  whatsapp: {
    title: t`Catálogo do WhatsApp Business`,
    description: t`Trazer o que já está no catálogo do seu WhatsApp.`,
  },
  nuvemshop: {
    title: t`Nuvemshop`,
    description: t`Manter o catálogo e os preços iguais aos da sua loja virtual.`,
  },
  stores: {
    title: t`Outras lojas virtuais`,
    description: t`Conectar outras plataformas de vendas pela internet.`,
  },
  sync: {
    title: t`Atualização automática`,
    description: t`Receber mudanças de cadastros e preços de outros sistemas que você usa.`,
  },
}));

const SOURCES: { id: "whatsapp" | "nuvemshop" | "stores" | "sync"; icon: LucideIcon }[] = [
  { id: "whatsapp", icon: MessageCircle },
  { id: "nuvemshop", icon: ShoppingBag },
  { id: "stores", icon: Store },
  { id: "sync", icon: RefreshCw },
];

/** Fontes de produtos ainda não disponíveis: só o anúncio, sem botões. */
export function CatalogIntegrationsTab() {
  return (
    <div className="space-y-4">
      <p className="text-sm text-text-secondary">
        <Trans>No futuro você vai conectar essas fontes e manter o catálogo e os preços atualizados sem importar planilha.</Trans>
      </p>
      <ul className="grid gap-3 sm:grid-cols-2">
        {SOURCES.map(({ id, icon: Icon }) => (
          <li key={id} className="flex gap-3 rounded-card border border-border bg-surface-raised p-4">
            <Icon size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-text-muted" />
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-semibold text-text-primary">{SOURCE_COPY[id].title}</h2>
              <Badge variant="info"><Trans>Em breve</Trans></Badge>
              <p className="text-sm text-text-muted">{SOURCE_COPY[id].description}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
