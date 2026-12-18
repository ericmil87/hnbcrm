import {
  BedDouble,
  Briefcase,
  ConciergeBell,
  Headphones,
  MessageSquare,
  Phone,
  Receipt,
  ShoppingCart,
  Sparkles,
  Users,
  Utensils,
  Wallet,
  Wrench,
} from "lucide-react";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

/**
 * Ícones que um setor pode usar. `departments.icon` guarda o NOME lucide;
 * nome desconhecido cai em `Users`.
 */
export const DEPARTMENT_ICONS: Record<string, { icon: React.ElementType; label: string }> = defineCopy(() => ({
  Headphones: { icon: Headphones, label: t`Atendimento` },
  BedDouble: { icon: BedDouble, label: t`Reservas` },
  ConciergeBell: { icon: ConciergeBell, label: t`Recepção` },
  Receipt: { icon: Receipt, label: t`Faturamento` },
  Wallet: { icon: Wallet, label: t`Financeiro` },
  ShoppingCart: { icon: ShoppingCart, label: t`Compras` },
  Briefcase: { icon: Briefcase, label: t`Comercial` },
  Utensils: { icon: Utensils, label: t`Alimentos e bebidas` },
  Wrench: { icon: Wrench, label: t`Manutenção` },
  Sparkles: { icon: Sparkles, label: t`Governança` },
  Phone: { icon: Phone, label: t`Telefonia` },
  MessageSquare: { icon: MessageSquare, label: t`Mensagens` },
  Users: { icon: Users, label: t`Equipe` },
}));

export function DepartmentIcon({ name, size = 16, className }: { name?: string; size?: number; className?: string }) {
  const Icon = (name && DEPARTMENT_ICONS[name]?.icon) || Users;
  return <Icon size={size} className={className} aria-hidden="true" />;
}
