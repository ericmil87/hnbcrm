import { useMemo, useState } from "react";
import { AlertTriangle, Bot, Eye, KeyRound, ShieldCheck, User } from "lucide-react";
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
  submitting?: boolean;
  onSubmit: (values: ApiKeyFormValues) => void;
  onCancel: () => void;
}

const PRESET_OPTIONS = [
  { value: "readOnly" as const, title: "Somente leitura", hint: "Consulta tudo o que o membro vê; não grava nada." },
  { value: "attendance" as const, title: "Atendimento", hint: "Responde, registra e agenda; não mexe em configurações nem em chaves." },
  { value: "member" as const, title: "Completo do membro", hint: "Tudo o que o membro pode, e acompanha o membro se ele mudar." },
];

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
    () => (member ? effectivePresetPermissions(preset, member, member._id !== currentMemberId ? creatorPermissions : undefined) : null),
    [member, preset, currentMemberId, creatorPermissions]
  );
  const readOnly = effective ? isReadOnlyPermissions(effective) : false;
  const asPerson = isHuman && isSelf && actsAs === "person";
  const canSubmit = !!member && name.trim().length > 0 && (!asPerson || confirmPerson) && !submitting;

  const selectMember = (id: string) => {
    setMemberId(id);
    setActsAs("agent");
    setConfirmPerson(false);
  };

  const groups = [
    { label: "Agentes de IA", options: members.filter((m) => m.type === "ai").map((m) => ({ value: m._id, label: m.name })) },
    { label: "Pessoas", options: members.filter((m) => m.type === "human").map((m) => ({ value: m._id, label: m.name })) },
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
      <Input label="Nome da chave" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="ex: Site, n8n, agente de vendas" required />

      {members.length === 0 ? (
        <p className="text-sm text-semantic-warning">Nenhum membro ativo encontrado.</p>
      ) : (
        <Select
          label="Membro dono da chave"
          value={memberId}
          onValueChange={selectMember}
          groups={groups}
          disabled={!canChooseMember}
          hint={canChooseMember ? undefined : "Só um administrador cria chave para outro membro."}
        />
      )}

      <div className="space-y-2">
        <p className="text-[13px] font-medium text-text-secondary">Acesso</p>
        <ChoiceCards label="Acesso" options={PRESET_OPTIONS} value={preset} onChange={setPreset} />
      </div>

      {effective && (
        <section aria-label="Permissões efetivas" className="rounded-card border border-border bg-surface-sunken p-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-text-primary">
            {readOnly ? <Eye size={16} aria-hidden /> : <ShieldCheck size={16} aria-hidden />}
            <span>{readOnly ? "Esta chave só lê" : "O que esta chave pode fazer"}</span>
          </div>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
            {PERMISSION_CATEGORIES.map((c) => (
              <div key={c} className="flex justify-between gap-2">
                <dt className="text-text-muted">{CATEGORY_LABELS[c]}</dt>
                <dd className={cn("text-text-primary", effective[c] === "none" && "text-text-muted")}>{LEVEL_LABELS[effective[c]] ?? effective[c]}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-text-muted">A chave nunca pode mais do que o membro. Se o membro perder acesso, a chave perde junto.</p>
        </section>
      )}

      {isHuman && (
        <div className="space-y-2">
          <p className="text-[13px] font-medium text-text-secondary">Como a chave age</p>
          <div role="radiogroup" aria-label="Como a chave age" className="grid gap-2 sm:grid-cols-2">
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
                <Bot size={16} aria-hidden /> Age como agente (recomendado)
              </span>
              <span className="mt-1 block text-sm text-text-muted">Usa o acesso do membro, mas não confirma nada em nome de uma pessoa.</span>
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
                <User size={16} aria-hidden /> Age como eu
              </span>
              <span className="mt-1 block text-sm text-text-muted">
                {isSelf ? "A chave confirma envios e muda tipo de contato como você." : "Só a própria pessoa pode criar uma chave que age como ela."}
              </span>
            </button>
          </div>
          {asPerson && (
            <div role="alert" className="space-y-3 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 p-3">
              <p className="flex gap-2 text-sm text-text-primary">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden />
                Quem tiver esta chave poderá confirmar envios para números que pediram para não receber mensagens, para números sem
                WhatsApp e mudar o tipo de contato, tudo em seu nome. Use só em ferramentas que você controla.
              </p>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-text-primary">
                <input
                  type="checkbox"
                  checked={confirmPerson}
                  onChange={(e) => setConfirmPerson(e.target.checked)}
                  className="h-5 w-5 accent-brand-500"
                />
                Entendo e assumo as confirmações feitas com esta chave
              </label>
            </div>
          )}
        </div>
      )}

      <div>
        <label htmlFor="api-key-expires" className="mb-1.5 block text-[13px] font-medium text-text-secondary">
          Expiração (opcional)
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
          Cancelar
        </Button>
        <Button type="submit" className="min-h-11 flex-1" disabled={!canSubmit}>
          <KeyRound size={16} aria-hidden /> Criar chave
        </Button>
      </div>
    </form>
  );
}
