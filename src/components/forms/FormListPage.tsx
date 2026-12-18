import { EmptyState } from "@/components/ui/EmptyState";
import { usePageTitle } from "@/hooks/usePageTitle";
import { VOCAB } from "@/lib/vocab";
import { useState, useRef, useEffect } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useOutletContext, useNavigate } from "react-router";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { Modal } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Input";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  Plus,
  FileText,
  MoreVertical,
  Pencil,
  Copy,
  Archive,
  ArchiveRestore,
  Trash2,
  Send,
  BarChart3,
  Inbox,
  FlaskConical,
} from "lucide-react";
import { formatRelative } from "@/lib/format";

type FormDoc = {
  _id: Id<"forms">;
  name: string;
  status: "draft" | "published" | "archived";
  submissionCount?: number;
  lastSubmissionAt?: number;
};

function statusLabel(status: FormDoc["status"]): { label: string; variant: "warning" | "success" | "default" } {
  switch (status) {
    case "published":
      return { label: t`Publicado`, variant: "success" };
    case "archived":
      return { label: t`Arquivado`, variant: "default" };
    default:
      return { label: t`Rascunho`, variant: "warning" };
  }
}

interface FormCardMenuProps {
  form: FormDoc;
  onEdit: () => void;
  onDuplicate: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

function FormCardMenu({ form, onEdit, onDuplicate, onArchive, onDelete }: FormCardMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  return (
    <div ref={menuRef} className="relative">
      <button
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label={t`Abrir menu de ações`}
        className={cn(
          "p-2 rounded-full transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center",
          "text-text-muted hover:text-text-primary hover:bg-surface-overlay",
          "focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-raised"
        )}
      >
        <MoreVertical size={18} />
      </button>

      {open && (
        <div
          className={cn(
            "absolute right-0 top-full mt-1 z-20 w-48",
            "bg-surface-overlay border border-border rounded-xl shadow-elevated",
            "py-1 animate-fade-in-up"
          )}
        >
          <MenuItem
            icon={<Pencil size={16} />}
            label={t`Editar`}
            onClick={() => { setOpen(false); onEdit(); }}
          />
          <MenuItem
            icon={<Copy size={16} />}
            label={t`Duplicar`}
            onClick={() => { setOpen(false); onDuplicate(); }}
          />
          <MenuItem
            icon={form.status === "archived" ? <ArchiveRestore size={16} /> : <Archive size={16} />}
            label={form.status === "archived" ? t`Desarquivar` : t`Arquivar`}
            onClick={() => { setOpen(false); onArchive(); }}
          />
          <div className="my-1 border-t border-border-subtle" />
          <MenuItem
            icon={<Trash2 size={16} />}
            label={t`Excluir`}
            onClick={() => { setOpen(false); onDelete(); }}
            danger
          />
        </div>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full flex items-center gap-3 px-3 py-2.5 text-sm transition-colors min-h-[44px]",
        danger
          ? "text-semantic-error hover:bg-semantic-error/10"
          : "text-text-secondary hover:bg-surface-raised hover:text-text-primary"
      )}
    >
      {icon}
      {label}
    </button>
  );
}

export function FormListPage() {
  usePageTitle(VOCAB.forms.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const navigate = useNavigate();

  const forms = useQuery(api.forms.getForms, { organizationId });
  const experiments = useQuery(api.formExperiments.listExperiments, { organizationId });

  const createForm = useMutation(api.forms.createForm);
  const duplicateForm = useMutation(api.forms.duplicateForm);
  const archiveForm = useMutation(api.forms.archiveForm);
  const deleteForm = useMutation(api.forms.deleteForm);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newFormName, setNewFormName] = useState("");
  const [isCreating, setIsCreating] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<FormDoc | null>(null);

  function handleCreate() {
    if (!newFormName.trim()) return;
    setIsCreating(true);
    toast.promise(
      createForm({ organizationId, name: newFormName.trim() }).then((newId) => {
        setShowCreateModal(false);
        setNewFormName("");
        navigate(`/app/formularios/${newId}`);
        return newId;
      }).finally(() => setIsCreating(false)),
      {
        loading: t`Criando formulário...`,
        success: t`Formulário criado!`,
        error: t`Não foi possível criar o formulário.`,
      }
    );
  }

  function handleDuplicate(form: FormDoc) {
    toast.promise(
      duplicateForm({ formId: form._id }).then((newId) => {
        navigate(`/app/formularios/${newId}`);
        return newId;
      }),
      {
        loading: t`Duplicando formulário...`,
        success: t`Formulário duplicado!`,
        error: t`Não foi possível duplicar o formulário.`,
      }
    );
  }

  function handleArchive(form: FormDoc) {
    toast.promise(archiveForm({ formId: form._id }), {
      loading:
        form.status === "archived" ? t`Desarquivando...` : t`Arquivando...`,
      success:
        form.status === "archived"
          ? t`Formulário desarquivado!`
          : t`Formulário arquivado!`,
      error: t`Não foi possível arquivar o formulário.`,
    });
  }

  function handleDeleteConfirm() {
    if (!deleteTarget) return;
    toast.promise(deleteForm({ formId: deleteTarget._id }), {
      loading: t`Excluindo formulário...`,
      success: t`Formulário excluído!`,
      error: t`Não foi possível excluir o formulário.`,
    });
    setDeleteTarget(null);
  }

  const isLoading = forms === undefined;
  const nomeExclusao = deleteTarget?.name ?? "";

  return (
    <main className="min-h-screen bg-surface-base">
      <div className="max-w-6xl mx-auto px-4 py-6 md:px-6 md:py-8">

        {/* Header */}
        <header className="flex items-center justify-between mb-6 md:mb-8">
          <div>
            <h1 className="text-xl font-bold text-text-primary md:text-2xl">
              <Trans>Formulários</Trans>
            </h1>
            <p className="mt-0.5 text-sm text-text-secondary">
              <Trans>Crie formulários para capturar leads diretamente no seu pipeline</Trans>
            </p>
          </div>
          <Button
            variant="primary"
            size="md"
            onClick={() => setShowCreateModal(true)}
            className="shrink-0"
            aria-label={t`Novo formulário`}
          >
            <Plus size={18} />
            <span className="hidden sm:inline"><Trans>Novo formulário</Trans></span>
          </Button>
        </header>

        {/* Loading */}
        {isLoading && (
          <div className="flex items-center justify-center py-24">
            <Spinner size="lg" />
          </div>
        )}

        {/* Empty state */}
        {!isLoading && forms.length === 0 && (
          <EmptyState
            icon={FileText}
            title={VOCAB.forms.empty.title}
            description={VOCAB.forms.empty.hint}
            action={{ label: t`Criar primeiro formulário`, onClick: () => setShowCreateModal(true) }}
          />
        )}

        {/* Grid */}
        {!isLoading && forms.length > 0 && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {forms.map((form: FormDoc) => {
              const { label, variant } = statusLabel(form.status);
              const submissionCount = form.submissionCount ?? 0;
              const lastSub = form.lastSubmissionAt;
              const nomeFormulario = form.name;
              const submissoesFormatadas = submissionCount.toLocaleString("pt-BR");

              return (
                <article
                  key={form._id}
                  onClick={() => navigate(`/app/formularios/${form._id}`)}
                  role="button"
                  tabIndex={0}
                  aria-label={t`Editar formulário ${nomeFormulario}`}
                  onKeyDown={(e) => e.key === "Enter" && navigate(`/app/formularios/${form._id}`)}
                  className={cn(
                    "group relative flex flex-col gap-4 rounded-card p-4 md:p-5 cursor-pointer",
                    "bg-surface-raised border border-border shadow-card",
                    "hover:border-border-strong hover:shadow-card-hover transition-all duration-150",
                    "focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-base"
                  )}
                >
                  {/* Top row: name + menu */}
                  <div className="flex items-start gap-2">
                    <div className="flex-1 min-w-0">
                      <h3 className="text-sm font-semibold text-text-primary truncate leading-snug">
                        {form.name}
                      </h3>
                    </div>
                    {/* Menu sits in normal flow — stopPropagation prevents card click */}
                    <div className="relative z-10">
                      <FormCardMenu
                        form={form}
                        onEdit={() => navigate(`/app/formularios/${form._id}`)}
                        onDuplicate={() => handleDuplicate(form)}
                        onArchive={() => handleArchive(form)}
                        onDelete={() => setDeleteTarget(form)}
                      />
                    </div>
                  </div>

                  {/* Status badge */}
                  <div className="flex items-center gap-2">
                    <Badge variant={variant}>{label}</Badge>
                    {form.status === "published" && (
                      <span className="flex items-center gap-1 text-xs text-semantic-success">
                        <Send size={12} />
                        <Trans>Ativo</Trans>
                      </span>
                    )}
                    {experiments?.some((e: any) => e.formId === form._id && (e.status === "running" || e.status === "paused" || e.status === "draft")) && (
                      <span className="flex items-center gap-1 text-xs text-brand-400">
                        <FlaskConical size={12} />
                        <Trans>A/B</Trans>
                      </span>
                    )}
                  </div>

                  {/* Stats */}
                  <div className="flex items-center justify-between pt-2 border-t border-border-subtle">
                    <span className="text-sm text-text-secondary tabular-nums">
                      {submissionCount === 1 ? (
                        <Trans>
                          <span className="font-semibold text-text-primary">{submissoesFormatadas}</span> submissão
                        </Trans>
                      ) : (
                        <Trans>
                          <span className="font-semibold text-text-primary">{submissoesFormatadas}</span> submissões
                        </Trans>
                      )}
                    </span>
                    <span className="text-xs text-text-muted">
                      {lastSub
                        ? formatRelative(lastSub, Date.now())
                        : t`Nenhuma`}
                    </span>
                  </div>

                  {/* Quick links */}
                  {submissionCount > 0 && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/app/formularios/${form._id}/submissoes`);
                        }}
                        className="flex items-center gap-1 text-xs text-text-muted hover:text-brand-400 transition-colors"
                      >
                        <Inbox size={12} />
                        <Trans>Ver submissões</Trans>
                      </button>
                      <span className="text-border">|</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/app/formularios/${form._id}/analytics`);
                        }}
                        className="flex items-center gap-1 text-xs text-text-muted hover:text-brand-400 transition-colors"
                      >
                        <BarChart3 size={12} />
                        <Trans>Analytics</Trans>
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Modal */}
      <Modal
        open={showCreateModal}
        onClose={() => {
          if (!isCreating) {
            setShowCreateModal(false);
            setNewFormName("");
          }
        }}
        title={t`Novo formulário`}
      >
        <div className="space-y-4">
          <Input
            label={t`Nome do formulário`}
            placeholder={t`Ex: Formulário de contato, Solicitar orçamento...`}
            value={newFormName}
            onChange={(e) => setNewFormName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleCreate()}
            autoFocus
          />
          <div className="flex gap-2 pt-1">
            <Button
              variant="secondary"
              onClick={() => {
                setShowCreateModal(false);
                setNewFormName("");
              }}
              className="flex-1"
              disabled={isCreating}
            >
              <Trans>Cancelar</Trans>
            </Button>
            <Button
              variant="primary"
              onClick={handleCreate}
              className="flex-1"
              disabled={!newFormName.trim() || isCreating}
            >
              {isCreating ? <Trans>Criando...</Trans> : <Trans>Criar formulário</Trans>}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirm */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
        title={t`Excluir formulário`}
        description={t`Tem certeza que deseja excluir "${nomeExclusao}"? Esta ação não pode ser desfeita e todas as configurações serão perdidas.`}
        confirmLabel={t`Excluir`}
        cancelLabel={t`Cancelar`}
        variant="danger"
      />
    </main>
  );
}
