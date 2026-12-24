import { useMemo, useState } from "react";
import { AlertTriangle, Bot, Eye, KeyRound, ShieldCheck, User } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { ChoiceCards } from "@/components/agenda/ChoiceCards";
import { cn } from "@/lib/utils";
import {
  PERMISSION_CATEGORIES,
  intersectPermissions,
  isReadOnlyPermissions,
  memberPermissions,
  presetPermissions,
  withoutDisabledModules,
  type ApiKeyPreset,
} from "../../../../convex/lib/apiKeyModel";
import { CATEGORY_LABELS, LEVEL_LABELS, type Permissions } from "../../../../convex/lib/permissions";

export interface ApiKeyFormMember {
  _id: string;
  name: string;
  type: "human" | "ai";
  role: string;
  permissions?: unknown;
}

export interface ApiKeyFormValues {
  name: string;
  teamMemberId: string;
  expiresAt?: number;
  preset: ApiKeyPreset;
  actsAs: "agent" | "person";
  confirmActsAsPerson: boolean;
}

interface ApiKeyCreateFormProps {
  members: ApiKeyFormMember[];
  /** Membro logado: só ele pode criar uma chave que "age como eu". */
  currentMemberId?: string;
  /** Só admin escolhe outro membro; os demais criam a própria chave (o servidor recusa o resto). */
  canChooseMember: boolean;
  /** Permissões de quem cria: a chave para outro membro nunca passa delas (retrato gravado no servidor). */
  creatorPermissions?: Permissions;
  /** Módulo Catálogo ligado na org: sem ele a categoria não aparece. */
  catalogEnabled?: boolean;
  submitting?: boolean;
  onSubmit: (values: ApiKeyFormValues) => void;
  onCancel: () => void;
}

const PRESET_OPTIONS = defineCopy(() => [
  { value: "readOnly" as const, title: t`Somente leitura`, hint: t`Consulta tudo o que o membro vê; não grava nada.` },
  { value: "attendance" as const, title: t`Atendimento`, hint: t`Responde, registra e agenda; não mexe em configurações nem em chaves.` },
  { value: "member" as const, title: t`Completo do membro`, hint: t`Tudo o que o membro pode, e acompanha o membro se ele mudar.` },
]);

/**
 * Permissões que a chave terá de fato: o preset nunca passa do membro e, criada por outra pessoa, nunca passa
 * de quem cria (mesma conta do servidor em `apiKeys.insertApiKey`).
 */
export function effectivePresetPermissions(preset: ApiKeyPreset, member: ApiKeyFormMember, creatorPermissions?: Permissions): Permissions {
  const base = presetPermissions(preset, member) ?? memberPermissions(member);
  return creatorPermissions ? intersectPermissions(base, creatorPermissions) : base;
}

export function ApiKeyCreateForm({
  members: allMembers,
  currentMemberId,
  canChooseMember,
  creatorPermissions,
  catalogEnabled = false,
  submitting,
  onSubmit,
  onCancel,
}: ApiKeyCreateFormProps) {
  const members = canChooseMember ? allMembers : allMembers.filter((m) => m._id === currentMemberId);
  const [name, setName] = useState("");
  const [memberId, setMemberId] = useState(
    canChooseMember ? (allMembers.find((m) => m.type === "ai")?._id ?? allMembers[0]?._id ?? "") : (currentMemberId ?? "")
  );
  const [preset, setPreset] = useState<ApiKeyPreset>("attendance");
  const [actsAs, setActsAs] = useState<"agent" | "person">("agent");
  const [confirmPerson, setConfirmPerson] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");

  const member = members.find((m) => m._id === memberId);
  const isHuman = member?.type === "human";
  const isSelf = !!member && member._id === currentMemberId;
  const effective = useMemo(
    () =>
      member
        ? withoutDisabledModules(
            effectivePresetPermissions(preset, member, member._id !== currentMemberId ? creatorPermissions : undefined),
            { catalog: catalogEnabled },
          )
        : null,
    [member, preset, currentMemberId, creatorPermissions, catalogEnabled]
  );
  const categories = PERMISSION_CATEGORIES.filter((c) => c !== "catalog" || catalogEnabled);
  const readOnly = effective ? isReadOnlyPermissions(effective) : false;
  const asPerson = isHuman && isSelf && actsAs === "person";
  const canSubmit = !!member && name.trim().length > 0 && (!asPerson || confirmPerson) && !submitting;

  const selectMember = (id: string) => {
    setMemberId(id);
    setActsAs("agent");
    setConfirmPerson(false);
  };

  const groups = [
    { label: t`Agentes de IA`, options: members.filter((m) => m.type === "ai").map((m) => ({ value: m._id, label: m.name })) },
    { label: t`Pessoas`, options: members.filter((m) => m.type === "human").map((m) => ({ value: m._id, label: m.name })) },
  ].filter((g) => g.options.length > 0);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !member) return;
    onSubmit({
      name: name.trim(),
      teamMemberId: member._id,
      ...(expiresAt ? { expiresAt: new Date(expiresAt).getTime() } : {}),
      preset,
      actsAs: asPerson ? "person" : "agent",
      confirmActsAsPerson: asPerson && confirmPerson,
    });
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <Input label={t`Nome da chave`} type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={t`ex: Site, n8n, agente de vendas`} required />

      {members.length === 0 ? (
        <p className="text-sm text-semantic-warning"><Trans>Nenhum membro ativo encontrado.</Trans></p>
      ) : (
        <Select
          label={t`Membro dono da chave`}
          value={memberId}
          onValueChange={selectMember}
          groups={groups}
          disabled={!canChooseMember}
          hint={canChooseMember ? undefined : t`Só um administrador cria chave para outro membro.`}
        />
      )}

      <div className="space-y-2">
        <p className="text-[13px] font-medium text-text-secondary"><Trans>Acesso</Trans></p>
        <ChoiceCards label={t`Acesso`} options={PRESET_OPTIONS} value={preset} onChange={setPreset} />
      </div>

      {effective && (
        <section aria-label={t`Permissões efetivas`} className="rounded-card border border-border bg-surface-sunken p-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-text-primary">
            {readOnly ? <Eye size={16} aria-hidden /> : <ShieldCheck size={16} aria-hidden />}
            <span>{readOnly ? <Trans>Esta chave só lê</Trans> : <Trans>O que esta chave pode fazer</Trans>}</span>
          </div>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
            {categories.map((c) => (
              <div key={c} className="flex justify-between gap-2">
                <dt className="text-text-muted">{CATEGORY_LABELS[c]}</dt>
                <dd className={cn("text-text-primary", effective[c] === "none" && "text-text-muted")}>{LEVEL_LABELS[effective[c]] ?? effective[c]}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-text-muted"><Trans>A chave nunca pode mais do que o membro. Se o membro perder acesso, a chave perde junto.</Trans></p>
        </section>
      )}

      {isHuman && (
        <div className="space-y-2">
          <p className="text-[13px] font-medium text-text-secondary"><Trans>Como a chave age</Trans></p>
          <div role="radiogroup" aria-label={t`Como a chave age`} className="grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              role="radio"
              aria-checked={actsAs === "agent"}
              onClick={() => {
                setActsAs("agent");
                setConfirmPerson(false);
              }}
              className={cn(
                "min-h-11 rounded-card border p-3 text-left",
                actsAs === "agent" ? "border-brand-500 bg-brand-500/10" : "border-border bg-surface-raised hover:border-border-strong"
              )}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
                <Bot size={16} aria-hidden /> <Trans>Age como agente (recomendado)</Trans>
              </span>
              <span className="mt-1 block text-sm text-text-muted"><Trans>Usa o acesso do membro, mas não confirma nada em nome de uma pessoa.</Trans></span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={actsAs === "person"}
              disabled={!isSelf}
              onClick={() => setActsAs("person")}
              className={cn(
                "min-h-11 rounded-card border p-3 text-left disabled:opacity-60",
                actsAs === "person" ? "border-brand-500 bg-brand-500/10" : "border-border bg-surface-raised hover:border-border-strong"
              )}
            >
              <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
                <User size={16} aria-hidden /> <Trans>Age como eu</Trans>
              </span>
              <span className="mt-1 block text-sm text-text-muted">
                {isSelf ? <Trans>A chave confirma envios e muda tipo de contato como você.</Trans> : <Trans>Só a própria pessoa pode criar uma chave que age como ela.</Trans>}
              </span>
            </button>
          </div>
          {asPerson && (
            <div role="alert" className="space-y-3 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 p-3">
              <p className="flex gap-2 text-sm text-text-primary">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden />
                <Trans>
                  Quem tiver esta chave poderá confirmar envios para números que pediram para não receber mensagens, para números sem
                  WhatsApp e mudar o tipo de contato, tudo em seu nome. Use só em ferramentas que você controla.
                </Trans>
              </p>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-text-primary">
                <input
                  type="checkbox"
                  checked={confirmPerson}
                  onChange={(e) => setConfirmPerson(e.target.checked)}
                  className="h-5 w-5 accent-brand-500"
                />
                <Trans>Entendo e assumo as confirmações feitas com esta chave</Trans>
              </label>
            </div>
          )}
        </div>
      )}

      <div>
        <label htmlFor="api-key-expires" className="mb-1.5 block text-[13px] font-medium text-text-secondary">
          <Trans>Expiração (opcional)</Trans>
        </label>
        <input
          id="api-key-expires"
          type="date"
          value={expiresAt}
          onChange={(e) => setExpiresAt(e.target.value)}
          min={new Date().toISOString().split("T")[0]}
          className="w-full rounded-field border border-border-strong bg-surface-raised px-3.5 py-2.5 text-text-primary focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
          style={{ fontSize: "16px" }}
        />
      </div>

      <div className="flex gap-2 pt-2">
        <Button type="button" variant="secondary" onClick={onCancel} className="min-h-11 flex-1">
          <Trans>Cancelar</Trans>
        </Button>
        <Button type="submit" className="min-h-11 flex-1" disabled={!canSubmit}>
          <KeyRound size={16} aria-hidden /> <Trans>Criar chave</Trans>
        </Button>
      </div>
    </form>
  );
}
