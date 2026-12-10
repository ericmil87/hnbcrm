import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Building2, ClipboardList, LifeBuoy, MonitorSmartphone, UserRound } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { BillingStatus } from "../../../../convex/lib/plans";
import {
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_PRIORITY_LABELS,
  type SupportCategory,
  type SupportPriority,
  type SupportStatus,
  type SupportTicketContext,
} from "../../../../convex/lib/supportTickets";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionCard } from "@/components/ui/SectionCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SupportThread } from "@/components/support/SupportThread";
import { SupportComposer } from "@/components/support/SupportComposer";
import type { AttachmentDraft } from "@/hooks/useSupportUploads";
import { useAdminSupportUploads } from "@/hooks/useAdminSupportUploads";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { mutationErrorMessage } from "@/lib/errors";
import { plausibleTicketId } from "@/lib/supportUi";
import { EMPTY, formatDateTime } from "@/lib/format";
import { adminOrgStatus, adminPlanLabel } from "@/lib/adminLabels";
import {
  ADMIN_SUPPORT_STATUS_LABELS,
  PRIORITY_VALUES,
  buildReplyArgs,
  contextRows,
  insertCanned,
  sendLabel,
  toThreadMessages,
  type AdminMessage,
  type ComposerMode,
} from "@/lib/adminSupport";
import { AdminLoading, ADMIN_TIME_ZONE, Facts } from "../adminUi";
import { AdminSupportStatusBadge, PriorityBadge } from "./adminSupportUi";
import { CannedRepliesModal, type CannedReply } from "./CannedRepliesModal";

const tz = { timeZone: ADMIN_TIME_ZONE };
const when = (ts: number | null) => (ts ? formatDateTime(ts, tz) : EMPTY);

export interface AdminTicketDetail {
  ticket: {
    _id: string;
    number: number;
    organizationId: string;
    orgName: string;
    subject: string;
    category: SupportCategory;
    priority: SupportPriority;
    blockingWork: boolean;
    status: SupportStatus;
    unreadBySupport: number;
    firstResponseAt: number | null;
    resolvedAt: number | null;
    closedAt: number | null;
    createdAt: number;
    planKey: string | null;
    planStatus: string | null;
    context: SupportTicketContext;
  };
  requester: { memberId: string; name: string; email: string | null; role: string | null; removed: boolean };
  messages: AdminMessage[];
  truncated: boolean;
}

export interface ComposerState {
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  value: string;
  onChange: (value: string) => void;
  /** `resolve` = "enviar e marcar como resolvido". */
  onSend: (opts: { resolve: boolean }) => void;
  sending: boolean;
  attachments: readonly AttachmentDraft[];
  onPickFiles: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  uploading: boolean;
}

const ROLE_LABELS: Record<string, string> = { admin: "Administrador", manager: "Gerente", agent: "Atendente", ai: "IA" };

function DetailsPanels({ data }: { data: AdminTicketDetail }) {
  const { ticket, requester } = data;
  const rows = contextRows(ticket.context);
  const planStatus = ticket.planStatus ? adminOrgStatus(ticket.planStatus as BillingStatus).label : null;
  return (
    <div className="space-y-4">
      <SectionCard title="Solicitante" icon={<UserRound size={18} aria-hidden="true" />}>
        <Facts
          items={[
            { label: "Nome", value: requester.name },
            { label: "E-mail", value: requester.email ?? EMPTY },
            { label: "Papel", value: requester.role ? (ROLE_LABELS[requester.role] ?? requester.role) : EMPTY },
            { label: "Situação", value: requester.removed ? "Removido da empresa" : "Ativo na empresa" },
          ]}
        />
      </SectionCard>
      <SectionCard title="Empresa e plano" icon={<Building2 size={18} aria-hidden="true" />}>
        <Facts
          items={[
            {
              label: "Empresa",
              value: (
                <Link to={`/admin/empresas/${ticket.organizationId}`} className="text-brand-500 hover:underline">
                  {ticket.orgName}
                </Link>
              ),
            },
            { label: "Plano", value: ticket.planKey ? adminPlanLabel(ticket.planKey) : "Sem plano" },
            { label: "Situação do plano", value: planStatus ?? EMPTY },
          ]}
        />
      </SectionCard>
      <SectionCard title="Contexto técnico" icon={<MonitorSmartphone size={18} aria-hidden="true" />}>
        {rows.length === 0 ? <p className="text-sm text-text-secondary">Sem contexto registrado.</p> : <Facts items={rows} />}
      </SectionCard>
      <SectionCard title="Datas" icon={<ClipboardList size={18} aria-hidden="true" />}>
        <Facts
          items={[
            { label: "Aberto em", value: when(ticket.createdAt) },
            { label: "Primeira resposta", value: when(ticket.firstResponseAt) },
            { label: "Resolvido em", value: when(ticket.resolvedAt) },
            { label: "Encerrado em", value: when(ticket.closedAt) },
          ]}
        />
      </SectionCard>
    </div>
  );
}

export function AdminSupportTicketNotFound() {
  return (
    <EmptyState
      icon={LifeBuoy}
      title="Chamado não encontrado"
      description="O chamado não existe mais ou o endereço está incorreto."
      action={{ label: "Voltar para o suporte", href: "/admin/suporte" }}
    />
  );
}

interface AdminSupportTicketViewProps {
  /** `undefined` loading, `null` not found. */
  data: AdminTicketDetail | null | undefined;
  canned: ReadonlyArray<CannedReply> | undefined;
  composer: ComposerState;
  onSetStatus: (status: SupportStatus) => void;
  onSetPriority: (priority: SupportPriority) => void;
  onManageCanned: () => void;
  /** Two columns (side panels beside the thread) from `lg`; below, the panels collapse above the thread. */
  wide: boolean;
}

export function AdminSupportTicketView({ data, canned, composer, onSetStatus, onSetPriority, onManageCanned, wide }: AdminSupportTicketViewProps) {
  if (data === undefined) return <AdminLoading />;
  if (data === null) return <AdminSupportTicketNotFound />;
  const { ticket } = data;
  const note = composer.mode === "note";

  const toolbar = (
    <div className="space-y-2">
      <SegmentedControl
        ariaLabel="Tipo de mensagem"
        value={composer.mode}
        onValueChange={(v) => composer.onModeChange(v as ComposerMode)}
        options={[
          { value: "reply", label: "Resposta ao cliente" },
          { value: "note", label: "Nota interna" },
        ]}
      />
      <p className={note ? "text-caption font-medium text-semantic-warning" : "text-caption text-text-muted"} role="status">
        {note ? "Nota interna: só o suporte vê, o cliente não é avisado." : "Resposta ao cliente: ele recebe a mensagem e é avisado."}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 sm:max-w-xs">
          <Select
            label="Resposta pronta"
            value=""
            placeholder="Inserir resposta pronta"
            onValueChange={(id) => {
              const found = canned?.find((c) => c._id === id);
              if (found) composer.onChange(insertCanned(composer.value, found.body));
            }}
            options={(canned ?? []).map((c) => ({ value: c._id, label: c.title }))}
            disabled={!canned || canned.length === 0}
          />
        </div>
        <Button type="button" variant="ghost" onClick={onManageCanned}>
          Gerenciar respostas prontas
        </Button>
      </div>
    </div>
  );

  const main = (
    <div className="min-w-0 space-y-4">
      <SupportThread
        messages={toThreadMessages(data.messages)}
        truncated={data.truncated}
        truncatedHint="Mostrando as últimas 200 mensagens deste chamado."
      />
      <SupportComposer
        value={composer.value}
        onChange={composer.onChange}
        onSend={() => composer.onSend({ resolve: false })}
        sending={composer.sending}
        attachments={composer.attachments}
        onPickFiles={composer.onPickFiles}
        onRemoveFile={composer.onRemoveFile}
        uploading={composer.uploading}
        inputId="admin-support-attach"
        variant={note ? "internal" : "reply"}
        fieldLabel={note ? "Nota interna" : "Resposta ao cliente"}
        placeholder={note ? "Escreva a nota interna (o cliente não vê)" : "Escreva a resposta ao cliente"}
        sendLabel={sendLabel(composer.mode)}
        toolbar={toolbar}
        secondaryAction={note ? undefined : { label: "Enviar e marcar como resolvido", onClick: () => composer.onSend({ resolve: true }) }}
      />
    </div>
  );

  const controls = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Select
        label="Status do chamado"
        value={ticket.status}
        onValueChange={(v) => onSetStatus(v as SupportStatus)}
        options={(Object.keys(ADMIN_SUPPORT_STATUS_LABELS) as SupportStatus[]).map((s) => ({ value: s, label: ADMIN_SUPPORT_STATUS_LABELS[s] }))}
      />
      <Select
        label="Prioridade"
        value={ticket.priority}
        onValueChange={(v) => onSetPriority(v as SupportPriority)}
        options={PRIORITY_VALUES.map((p) => ({ value: p, label: SUPPORT_PRIORITY_LABELS[p] }))}
      />
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={`#${ticket.number} ${ticket.subject}`}
        subtitle={`${ticket.orgName} · ${SUPPORT_CATEGORY_LABELS[ticket.category]}`}
        back={{ to: "/admin/suporte" }}
        badge={
          <span className="flex flex-wrap items-center gap-2">
            <AdminSupportStatusBadge status={ticket.status} />
            <PriorityBadge priority={ticket.priority} />
            {ticket.blockingWork && <span className="text-caption font-medium text-semantic-error">Impedindo o trabalho</span>}
          </span>
        }
      />
      {controls}
      {wide ? (
        <div className="grid grid-cols-[minmax(0,1fr)_20rem] gap-6">
          {main}
          <aside aria-label="Detalhes do chamado">
            <DetailsPanels data={data} />
          </aside>
        </div>
      ) : (
        <>
          <details className="rounded-card border border-border bg-surface-raised">
            <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold text-text-primary">Detalhes do chamado</summary>
            <div className="border-t border-border-subtle p-3">
              <DetailsPanels data={data} />
            </div>
          </details>
          {main}
        </>
      )}
    </div>
  );
}

/** Marks the ticket read once per ticket and unread count (the support reply zeroes it server side too). */
function useMarkSupportRead(ticketId: Id<"supportTickets"> | null, unread: number | undefined) {
  const markRead = useMutation(api.supportAdmin.markRead);
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (!ticketId || !unread || unread <= 0) return;
    const key = `${ticketId}:${unread}`;
    if (done.current === key) return;
    done.current = key;
    void Promise.resolve(markRead({ ticketId })).catch(() => undefined);
  }, [ticketId, unread, markRead]);
}

export function AdminSupportTicketPage() {
  const { ticketId: raw } = useParams<{ ticketId: string }>();
  const ticketId = plausibleTicketId(raw) ? (raw as Id<"supportTickets">) : null;
  const data = useQuery(api.supportAdmin.getTicket, ticketId ? { ticketId } : "skip");
  const canned = useQuery(api.supportAdmin.listCannedReplies, ticketId ? {} : "skip");
  usePageTitle(data ? `Administração · Chamado #${data.ticket.number}` : "Administração · Chamado");
  useMarkSupportRead(ticketId, data?.ticket.unreadBySupport);

  if (ticketId === null) return <AdminSupportTicketNotFound />;
  // key: another chamado (same route, new :ticketId) starts with an empty draft, reply mode and no attachments.
  return <TicketLoaded key={`ticket:${ticketId}`} ticketId={ticketId} data={data as AdminTicketDetail | null | undefined} canned={canned} />;
}

function TicketLoaded({ ticketId, data, canned }: { ticketId: Id<"supportTickets">; data: AdminTicketDetail | null | undefined; canned: ReadonlyArray<CannedReply> | undefined }) {
  const reply = useMutation(api.supportAdmin.reply);
  const setStatus = useMutation(api.supportAdmin.setStatus);
  const setPriority = useMutation(api.supportAdmin.setPriority);
  const uploads = useAdminSupportUploads(ticketId);
  const wide = useMediaQuery("(min-width: 1024px)");
  const [mode, setMode] = useState<ComposerMode>("reply");
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [cannedOpen, setCannedOpen] = useState(false);

  const send = async ({ resolve }: { resolve: boolean }) => {
    if (sending || value.trim() === "") return;
    setSending(true);
    try {
      const args = buildReplyArgs({ ticketId, body: value, mode, fileIds: uploads.fileIds as Id<"files">[], resolve });
      await reply(args);
      setValue("");
      uploads.clear();
      toast.success(mode === "note" ? "Nota salva" : resolve ? "Resposta enviada e chamado resolvido" : "Resposta enviada");
    } catch (e) {
      toast.error(mutationErrorMessage(e, mode === "note" ? "Não foi possível salvar a nota." : "Não foi possível enviar a resposta."));
    } finally {
      setSending(false);
    }
  };

  const change = async (run: () => Promise<unknown>, done: string, fail: string) => {
    try {
      await run();
      toast.success(done);
    } catch (e) {
      toast.error(mutationErrorMessage(e, fail));
    }
  };

  return (
    <>
      <AdminSupportTicketView
        data={data}
        canned={canned}
        wide={wide}
        composer={{
          mode,
          onModeChange: setMode,
          value,
          onChange: setValue,
          onSend: (o) => void send(o),
          sending,
          attachments: uploads.items,
          onPickFiles: uploads.add,
          onRemoveFile: uploads.remove,
          uploading: uploads.busy,
        }}
        onSetStatus={(status) => void change(() => setStatus({ ticketId, status }), "Status atualizado", "Não foi possível mudar o status.")}
        onSetPriority={(priority) => void change(() => setPriority({ ticketId, priority }), "Prioridade atualizada", "Não foi possível mudar a prioridade.")}
        onManageCanned={() => setCannedOpen(true)}
      />
      <CannedRepliesModal open={cannedOpen} onClose={() => setCannedOpen(false)} />
    </>
  );
}
