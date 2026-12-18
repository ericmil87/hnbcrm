import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { mutationErrorMessage } from "@/lib/errors";
import {
  toLeadDetailsUpdate,
  validateLeadDetails,
  type LeadDetailsForm,
  type LeadPriority,
  type LeadTemperature,
} from "@/lib/leadFields";
import { LeadBlockHeading, type LeadDoc } from "./LeadBlockHeading";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

const PRIORITY_OPTIONS = defineCopy(() => [
  { value: "low", label: t`Baixa` },
  { value: "medium", label: t`Média` },
  { value: "high", label: t`Alta` },
  { value: "urgent", label: t`Urgente` },
]);

const TEMPERATURE_OPTIONS = defineCopy(() => [
  { value: "cold", label: t`Frio` },
  { value: "warm", label: t`Morno` },
  { value: "hot", label: t`Quente` },
]);

function formFromLead(lead: LeadDoc): LeadDetailsForm {
  return {
    title: lead.title,
    value: lead.value,
    priority: lead.priority,
    temperature: lead.temperature,
    tags: (lead.tags || []).join(", "),
  };
}

/** "Detalhes do lead": título, valor, prioridade, temperatura e etiquetas. */
export function LeadBasicsBlock({ leadId, lead }: { leadId: Id<"leads">; lead: LeadDoc }) {
  const updateLead = useMutation(api.leads.updateLead);
  const [form, setForm] = useState<LeadDetailsForm>(() => formFromLead(lead));
  const [saving, setSaving] = useState(false);

  // O lead mudou no servidor (ou foi salvo): o formulário volta a espelhá-lo.
  useEffect(() => {
    setForm(formFromLead(lead));
  }, [lead]);

  const set = <K extends keyof LeadDetailsForm>(key: K, value: LeadDetailsForm[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const handleSave = async () => {
    const problem = validateLeadDetails(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    setSaving(true);
    try {
      await updateLead({ leadId, ...toLeadDetailsUpdate(form) });
      toast.success(t`Detalhes do lead atualizados`);
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível salvar os detalhes.`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <LeadBlockHeading><Trans>Detalhes do lead</Trans></LeadBlockHeading>
      <div className="space-y-4">
        <Input label={t`Título`} type="text" value={form.title} onChange={(e) => set("title", e.target.value)} />
        <Input
          label={t`Valor`}
          type="number"
          inputMode="decimal"
          min={0}
          value={form.value}
          onChange={(e) => set("value", Number(e.target.value))}
        />
        <Select
          label={t`Prioridade`}
          value={form.priority}
          onValueChange={(v) => set("priority", v as LeadPriority)}
          options={PRIORITY_OPTIONS}
        />
        <Select
          label={t`Temperatura`}
          value={form.temperature}
          onValueChange={(v) => set("temperature", v as LeadTemperature)}
          options={TEMPERATURE_OPTIONS}
        />
        <Input
          label={t`Etiquetas (separadas por vírgula)`}
          type="text"
          value={form.tags}
          onChange={(e) => set("tags", e.target.value)}
          placeholder={t`ex.: enterprise, urgente, follow-up`}
        />
        <Button onClick={() => void handleSave()} loading={saving} variant="primary" size="md" className="w-full">
          {saving ? t`Salvando…` : t`Salvar detalhes`}
        </Button>
      </div>
    </div>
  );
}
