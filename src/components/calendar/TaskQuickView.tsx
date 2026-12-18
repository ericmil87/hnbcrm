import { useQuery, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { SlideOver } from "../ui/SlideOver";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { Avatar } from "../ui/Avatar";
import { Spinner } from "../ui/Spinner";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useState } from "react";
import { useNavigate } from "react-router";
import {
  Calendar,
  CheckCircle2,
  XCircle,
  Trash2,
  User,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { TAB_ROUTES } from "@/lib/routes";
import { formatDate, formatTime } from "@/lib/format";
import { mutationErrorMessage } from "@/lib/errors";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

interface TaskQuickViewProps {
  open: boolean;
  onClose: () => void;
  taskId: string | null;
}

const PRIORITY_LABELS: Record<string, string> = defineCopy(() => ({
  low: t`Baixa`,
  medium: t`Média`,
  high: t`Alta`,
  urgent: t`Urgente`,
}));

const PRIORITY_VARIANTS: Record<string, "default" | "warning" | "error"> = {
  low: "default",
  medium: "warning",
  high: "error",
  urgent: "error",
};

const STATUS_LABELS: Record<string, string> = defineCopy(() => ({
  pending: t`Pendente`,
  in_progress: t`Em andamento`,
  completed: t`Concluída`,
  cancelled: t`Cancelada`,
}));

const STATUS_VARIANTS: Record<string, "default" | "brand" | "success" | "error"> = {
  pending: "default",
  in_progress: "brand",
  completed: "success",
  cancelled: "error",
};

const ACTIVITY_TYPE_LABELS: Record<string, string> = defineCopy(() => ({
  call: t`Ligação`,
  email: t`E-mail`,
  meeting: t`Reunião`,
  follow_up: t`Acompanhamento`,
  demo: t`Demonstração`,
  proposal: t`Proposta`,
  negotiation: t`Negociação`,
  other: t`Outro`,
}));

export function TaskQuickView({ open, onClose, taskId }: TaskQuickViewProps) {
  const navigate = useNavigate();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const task = useQuery(
    api.tasks.getTask,
    taskId ? { taskId: taskId as Id<"tasks"> } : "skip"
  );

  const updateTask = useMutation(api.tasks.updateTask);
  const deleteTask = useMutation(api.tasks.deleteTask);

  const handleComplete = async () => {
    if (!taskId) return;
    try {
      await updateTask({
        taskId: taskId as Id<"tasks">,
        status: "completed",
      });
      toast.success(t`Tarefa concluída`);
      onClose();
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível concluir a tarefa.`));
      console.error(error);
    }
  };

  const handleCancel = async () => {
    if (!taskId) return;
    try {
      await updateTask({
        taskId: taskId as Id<"tasks">,
        status: "cancelled",
      });
      toast.success(t`Tarefa cancelada`);
      onClose();
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível cancelar a tarefa.`));
      console.error(error);
    }
  };

  const handleDelete = async () => {
    if (!taskId) return;
    try {
      await deleteTask({ taskId: taskId as Id<"tasks"> });
      toast.success(t`Tarefa excluída`);
      setShowDeleteConfirm(false);
      onClose();
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível excluir a tarefa.`));
      console.error(error);
    }
  };

  if (!task) {
    return (
      <SlideOver open={open} onClose={onClose} title={t`Tarefa`}>
        <div className="flex justify-center py-8">
          <Spinner size="lg" />
        </div>
      </SlideOver>
    );
  }

  const dueDate = task.dueDate ? new Date(task.dueDate) : null;
  const priorityLabel = PRIORITY_LABELS[task.priority];

  const openFullTask = () => navigate(`${TAB_ROUTES.tasks}?task=${task._id}`);

  return (
    <>
      <SlideOver open={open} onClose={onClose} title={t`Resumo da tarefa`}>
        <div className="p-4 md:p-6 space-y-6">
          {/* Header */}
          <div>
            <div className="flex items-start gap-3 mb-2 flex-wrap">
              <Badge variant={STATUS_VARIANTS[task.status] || "default"}>
                {STATUS_LABELS[task.status]}
              </Badge>
              <Badge variant={PRIORITY_VARIANTS[task.priority] || "default"}>
                <Trans>Prioridade: {priorityLabel}</Trans>
              </Badge>
              {task.activityType && (
                <Badge variant="brand">
                  {ACTIVITY_TYPE_LABELS[task.activityType] || task.activityType}
                </Badge>
              )}
            </div>
            <h2 className="text-xl font-semibold text-text-primary">{task.title}</h2>
          </div>

          {/* Due Date */}
          {dueDate && (
            <div className="flex items-start gap-3">
              <Calendar size={20} className="text-text-muted shrink-0 mt-0.5" />
              <div>
                <div className="text-sm text-text-primary font-medium">
                  {formatDate(dueDate)}
                </div>
                <div className="text-xs text-text-muted">
                  {formatTime(dueDate)}
                </div>
              </div>
            </div>
          )}

          {/* Description */}
          {task.description && (
            <div>
              <h3 className="text-sm font-medium text-text-secondary mb-2"><Trans>Descrição</Trans></h3>
              <p className="text-sm text-text-primary whitespace-pre-wrap">{task.description}</p>
            </div>
          )}

          {/* Linked Records */}
          {(task.lead || task.contact) && (
            <div>
              <h3 className="text-sm font-medium text-text-secondary mb-2"><Trans>Vinculado a</Trans></h3>
              <div className="space-y-2">
                {task.lead && (
                  <div className="flex items-center gap-2 px-3 py-2 bg-surface-raised rounded-lg border border-border">
                    <User size={16} className="text-text-muted" />
                    <div>
                      <div className="text-xs text-text-muted"><Trans>Lead</Trans></div>
                      <div className="text-sm font-medium text-text-primary">{task.lead.title}</div>
                    </div>
                  </div>
                )}
                {task.contact && (
                  <div className="flex items-center gap-2 px-3 py-2 bg-surface-raised rounded-lg border border-border">
                    <User size={16} className="text-text-muted" />
                    <div>
                      <div className="text-xs text-text-muted"><Trans>Contato</Trans></div>
                      <div className="text-sm font-medium text-text-primary">
                        {task.contact.firstName} {task.contact.lastName}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Assignee */}
          {task.assignee && (
            <div>
              <h3 className="text-sm font-medium text-text-secondary mb-2"><Trans>Responsável</Trans></h3>
              <div className="flex items-center gap-2">
                <Avatar name={task.assignee.name} type={task.assignee.type} size="sm" />
                <span className="text-sm text-text-primary">{task.assignee.name}</span>
              </div>
            </div>
          )}

          {/* A edição completa fica na página de Tarefas. */}
          <Button variant="secondary" className="w-full" onClick={openFullTask}>
            <ExternalLink size={16} aria-hidden="true" />
            <Trans>Abrir tarefa</Trans>
          </Button>

          {/* Actions */}
          <div className="space-y-2 pt-4 border-t border-border">
            {task.status !== "completed" && task.status !== "cancelled" && (
              <>
                <Button
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={handleComplete}
                >
                  <CheckCircle2 size={16} />
                  <Trans>Concluir</Trans>
                </Button>
                <Button
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={handleCancel}
                >
                  <XCircle size={16} />
                  <Trans>Cancelar</Trans>
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              className="w-full justify-start text-semantic-error hover:text-semantic-error hover:bg-semantic-error/10"
              onClick={() => setShowDeleteConfirm(true)}
            >
              <Trash2 size={16} aria-hidden="true" />
              <Trans>Excluir</Trans>
            </Button>
          </div>
        </div>
      </SlideOver>

      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
        title={t`Excluir tarefa`}
        description={t`Tem certeza que deseja excluir esta tarefa? Esta ação não pode ser desfeita.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />
    </>
  );
}
