import { t } from "@lingui/core/macro";
import { useState } from "react";
import { Users } from "lucide-react";
import { SectionCard } from "@/components/ui/SectionCard";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { isLastLevel, type ItemVisibility, type MemberItemsRules } from "@/lib/catalogSettingsForm";
import { catalogVocab, type ItemLabels } from "@/lib/catalogItemLabel";

interface MemberRulesSectionProps {
  rules: MemberItemsRules;
  labels?: ItemLabels;
  canEdit: boolean;
  onChange: (change: Partial<MemberItemsRules>) => Promise<void>;
}

export function MemberRulesSection({ rules, labels, canEdit, onChange }: MemberRulesSectionProps) {
  const { many } = catalogVocab(labels);
  const [busy, setBusy] = useState(false);
  const locked = !canEdit || busy;
  const lockedSub = locked || !rules.enabled;

  const change = async (next: Partial<MemberItemsRules>) => {
    setBusy(true);
    try {
      await onChange(next);
    } finally {
      setBusy(false);
    }
  };

  const levels = [
    ...(rules.allowTeam || !rules.enabled ? [{ value: "team", label: t`Toda a equipe` }] : []),
    ...(rules.allowAdmins || !rules.enabled ? [{ value: "admins", label: t`Só a gestão` }] : []),
  ];

  return (
    <SectionCard
      title={t`Regras da equipe`}
      description={t`O que cada pessoa da equipe pode fazer. A permissão de cada uma, em Equipe, também vale.`}
      icon={<Users size={20} aria-hidden="true" />}
    >
      <div className="space-y-4">
        <Switch
          label={t`Cada pessoa cadastra ${many} em nome próprio`}
          description={t`Quem atende cria e edita o que está sob sua responsabilidade.`}
          checked={rules.enabled}
          disabled={locked}
          onCheckedChange={(enabled) => void change({ enabled })}
        />
        <div className="space-y-4 border-l-2 border-border pl-3">
          <Switch
            label={t`Pode publicar para toda a equipe`}
            description={t`Aparece para a equipe inteira, e o atendente de IA pode oferecer quando estiver visível.`}
            checked={rules.allowTeam}
            disabled={lockedSub || isLastLevel(rules, "allowTeam")}
            onCheckedChange={(allowTeam) => void change({ allowTeam })}
          />
          <Switch
            label={t`Pode guardar só para a gestão`}
            description={t`Só a própria pessoa, administradores e gerentes veem. A IA nunca usa.`}
            checked={rules.allowAdmins}
            disabled={lockedSub || isLastLevel(rules, "allowAdmins")}
            onCheckedChange={(allowAdmins) => void change({ allowAdmins })}
          />
          <Select
            label={t`Visibilidade já marcada em um cadastro novo`}
            value={rules.defaultVisibility}
            disabled={lockedSub}
            options={levels}
            onValueChange={(v) => void change({ defaultVisibility: v as ItemVisibility })}
          />
        </div>
        <Switch
          label={t`Equipe atualiza a disponibilidade`}
          description={t`Qualquer pessoa muda a disponibilidade do que é da equipe, sem poder mudar o resto.`}
          checked={rules.teamUpdatesAvailability}
          disabled={locked}
          onCheckedChange={(teamUpdatesAvailability) => void change({ teamUpdatesAvailability })}
        />
      </div>
    </SectionCard>
  );
}
