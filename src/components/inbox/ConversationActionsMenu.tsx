import { useRef, useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { MoreVertical, Archive, ArchiveRestore, Bot, Check, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { usePermissions } from "@/hooks/usePermissions";
import { DeleteLeadDialog } from "@/components/leads/DeleteLeadDialog";
import { useChatMode } from "@/components/layout/chatMode";
import { Popover } from "@/components/ui/Popover";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { mutationErrorMessage } from "@/lib/errors";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

// Menu "..." do header da conversa: arquivar/desarquivar + etiquetas (toggle,
// criar, excluir). Paleta fixa — a cor vive no doc da etiqueta.

export const LABEL_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
  "#64748b",
] as const;

interface ConversationActionsMenuProps {
  organizationId: Id<"organizations">;
  conversationId: Id<"conversations">;
  archivedAt: number | undefined;
  labelIds: string[];
  /** Chamado após arquivar/desarquivar (ex.: voltar para a lista). */
  onArchivedChange?: (archived: boolean) => void;
  /**
   * Itens extras no topo do menu (conversa de GRUPO: parar de acompanhar,
   * sair da sala, resumo por IA). Recebe o fechador do menu porque quem
   * renderiza o item é quem sabe se a ação abre um diálogo antes de agir.
   */
  renderExtraItems?: (close: () => void) => React.ReactNode;
  /**
   * Seções no topo do menu, antes do Copiloto (conversa 1 a 1: "Atendimento
   * por IA" e "Contato"). Recebe o fechador do menu, como `renderExtraItems`.
   */
  renderLeadingItems?: (close: () => void) => React.ReactNode;
  /** Lead da conversa (ausente em grupo). Habilita "Excluir lead permanentemente…" com `leads:full`. */
  leadId?: Id<"leads">;
  /** Conversa 1 a 1 SEM lead (não é grupo): habilita "Excluir conversa permanentemente…" com `leads:full`. */
  noLead?: boolean;
  /** Chamado após o lead ser excluído (ex.: fechar a conversa). */
  onLeadDeleted?: () => void;
  /** "Pesquisar na conversa": abre a barra de pesquisa no lugar do cabeçalho. */
  onSearchInConversation?: () => void;
  /** Ref do botão ⋮ (quem abre a pesquisa devolve o foco a ele ao fechar). */
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
}

export function ConversationActionsMenu({
  organizationId,
  conversationId,
  archivedAt,
  labelIds,
  onArchivedChange,
  renderExtraItems,
  renderLeadingItems,
  leadId,
  noLead,
  onLeadDeleted,
  onSearchInConversation,
  triggerRef,
}: ConversationActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [confirmDeleteLead, setConfirmDeleteLead] = useState(false);
  const { can } = usePermissions(organizationId);
  // Com leadId o diálogo sabe se o lead ainda existe; sem leadId (noLead) cai no diálogo simples.
  const canDeleteLead = (!!leadId || !!noLead) && can("leads", "full");
  const [confirmDeleteOrphan, setConfirmDeleteOrphan] = useState(false);
  const deleteOrphan = useMutation(api.conversations.deleteOrphanConversation);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  // Excluir tira a etiqueta de TODAS as conversas da organização: sempre confirma.
  const [labelToDelete, setLabelToDelete] = useState<{ id: Id<"conversationLabels">; name: string } | null>(null);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string>(LABEL_COLORS[3]);
  const ownAnchorRef = useRef<HTMLButtonElement>(null);
  const anchorRef = triggerRef ?? ownAnchorRef;
  const isMobile = useMediaQuery("(max-width: 767px)");
  const { openCopilot } = useChatMode();

  const labels = useQuery(api.conversations.listLabels, { organizationId });
  const setArchived = useMutation(api.conversations.setConversationArchived);
  const toggleLabel = useMutation(api.conversations.toggleConversationLabel);
  const createLabel = useMutation(api.conversations.createLabel);
  const deleteLabel = useMutation(api.conversations.deleteLabel);

  const archived = !!archivedAt;

  const handleArchive = async () => {
    try {
      await setArchived({ conversationId, archived: !archived });
      toast.success(archived ? t`Conversa desarquivada` : t`Conversa arquivada`);
      setOpen(false);
      onArchivedChange?.(!archived);
    } catch {
      toast.error(t`Não foi possível arquivar a conversa.`);
    }
  };

  const handleToggleLabel = async (labelId: Id<"conversationLabels">) => {
    try {
      await toggleLabel({ conversationId, labelId });
    } catch {
      toast.error(t`Não foi possível aplicar a etiqueta.`);
    }
  };

  const handleCreateLabel = async () => {
    if (!newName.trim() || saving) return;
    setSaving(true);
    try {
      const labelId = await createLabel({ organizationId, name: newName, color: newColor });
      // Já aplica a etiqueta recém-criada nesta conversa.
      await toggleLabel({ conversationId, labelId });
      setNewName("");
      setCreating(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message.split("\n")[0].replace(/^.*Error: /, "") : t`Não foi possível criar a etiqueta.`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLabel = async (labelId: Id<"conversationLabels">, name: string) => {
    try {
      await deleteLabel({ labelId });
      toast.success(t`Etiqueta "${name}" excluída`);
    } catch {
      toast.error(t`Não foi possível excluir a etiqueta.`);
    }
  };

  const labelDeleteName = labelToDelete?.name ?? "";
  return (
    <div className="relative shrink-0">
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex h-11 w-11 items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors md:h-9 md:w-9",
          open && "text-text-primary bg-surface-overlay"
        )}
        aria-label={t`Ações da conversa`}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <MoreVertical size={20} />
      </button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchor={anchorRef}
        align="end"
        sheet={isMobile}
        role="dialog"
        aria-label={t`Ações da conversa`}
        className={cn("py-1", !isMobile && "w-64")}
      >
        <div>
          {renderLeadingItems && (
            <div className="border-b border-border pb-1 mb-1 empty:hidden">{renderLeadingItems(() => setOpen(false))}</div>
          )}
          {openCopilot && (
            <div className="border-b border-border pb-1 mb-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openCopilot();
                }}
                className="w-full min-h-[44px] md:min-h-0 flex items-center gap-2.5 px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-raised transition-colors"
              >
                <Bot size={15} />
                {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
                Copiloto
              </button>
            </div>
          )}
          {onSearchInConversation && (
            <div className="border-b border-border pb-1 mb-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onSearchInConversation();
                }}
                className="w-full coarse:min-h-11 flex items-center gap-2.5 px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-raised transition-colors"
              >
                <Search size={15} aria-hidden />
                <Trans>Pesquisar na conversa</Trans>
              </button>
            </div>
          )}
          {renderExtraItems && (
            <div className="border-b border-border pb-1 mb-1">
              {renderExtraItems(() => setOpen(false))}
            </div>
          )}
          <button
            type="button"
            onClick={handleArchive}
            className="w-full coarse:min-h-11 flex items-center gap-2.5 px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-raised transition-colors"
          >
            {archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
            {archived ? t`Desarquivar conversa` : t`Arquivar conversa`}
          </button>

          <p className="px-3 pt-2 pb-1 text-caption font-semibold uppercase tracking-wide text-text-muted border-t border-border mt-1">
            <Trans>Etiquetas</Trans>
          </p>
          {labels === undefined ? (
            <p className="px-3 py-1.5 text-xs text-text-muted"><Trans>Carregando…</Trans></p>
          ) : (
            labels.map((label) => {
              const active = labelIds.includes(label._id);
              const labelName = label.name;
              return (
                <div
                  key={label._id}
                  className="group flex coarse:min-h-11 items-center gap-2.5 px-3 py-1.5 hover:bg-surface-raised transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => handleToggleLabel(label._id)}
                    className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: label.color }}
                    />
                    <span className="flex-1 min-w-0 truncate text-sm text-text-primary">
                      {label.name}
                    </span>
                    {active && <Check size={14} className="shrink-0 text-brand-500" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setLabelToDelete({ id: label._id, name: label.name });
                    }}
                    className="shrink-0 p-1 rounded-full text-text-muted opacity-0 coarse:opacity-100 group-hover:opacity-100 coarse:p-2.5 hover:text-semantic-error transition-all"
                    aria-label={t`Excluir etiqueta ${labelName}`}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })
          )}

          {creating ? (
            // <form>: no iPhone o ✓/"OK" do teclado envia o formulário; sem ele
            // o teclado só fechava e a etiqueta não era criada (só Enter criava).
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateLabel();
              }}
              className="px-3 py-2 space-y-2 border-t border-border mt-1"
            >
              <div className="flex items-center gap-1.5 coarse:gap-2.5" role="group" aria-label={t`Cor da etiqueta`}>
                {LABEL_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setNewColor(color)}
                    className={cn(
                      "h-5 w-5 coarse:h-8 coarse:w-8 rounded-full transition-transform hover:scale-110",
                      newColor === color && "ring-2 ring-offset-1 ring-brand-500 ring-offset-surface-overlay"
                    )}
                    style={{ backgroundColor: color }}
                    aria-label={t`Cor ${color}`}
                  />
                ))}
              </div>
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                enterKeyHint="done"
                maxLength={30}
                placeholder={t`Nome da etiqueta`}
                aria-label={t`Nome da etiqueta`}
                className="w-full h-10 md:h-8 px-2.5 rounded-lg text-base md:text-sm bg-surface-sunken border border-border-strong text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setCreating(false);
                    setNewName("");
                  }}
                >
                  <Trans>Cancelar</Trans>
                </Button>
                <Button type="submit" size="sm" disabled={!newName.trim()} loading={saving}>
                  <Trans>Criar</Trans>
                </Button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="w-full coarse:min-h-11 flex items-center gap-2.5 px-3 py-2 text-left text-xs text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
            >
              <Plus size={13} />
              <Trans>Nova etiqueta</Trans>
            </button>
          )}

          {canDeleteLead && (
            <div className="border-t border-border mt-1 pt-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  if (leadId) setConfirmDeleteLead(true);
                  else setConfirmDeleteOrphan(true);
                }}
                className="w-full min-h-[44px] md:min-h-0 flex items-center gap-2.5 px-3 py-2 text-left text-sm text-semantic-error hover:bg-semantic-error/10 transition-colors"
              >
                <Trash2 size={15} />
                {leadId ? t`Excluir lead permanentemente…` : t`Excluir conversa permanentemente…`}
              </button>
            </div>
          )}
        </div>
      </Popover>

      <ConfirmDialog
        open={labelToDelete !== null}
        onClose={() => setLabelToDelete(null)}
        onConfirm={() => {
          if (labelToDelete) void handleDeleteLabel(labelToDelete.id, labelToDelete.name);
          setLabelToDelete(null);
        }}
        title={t`Excluir etiqueta?`}
        description={t`A etiqueta "${labelDeleteName}" sai de todas as conversas da organização. Não dá para desfazer.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />

      <ConfirmDialog
        open={confirmDeleteOrphan}
        onClose={() => setConfirmDeleteOrphan(false)}
        onConfirm={async () => {
          setConfirmDeleteOrphan(false);
          try {
            await deleteOrphan({ conversationId });
            toast.success(t`Conversa excluída permanentemente`);
            onLeadDeleted?.();
          } catch (error) {
            toast.error(mutationErrorMessage(error, t`Não foi possível excluir a conversa.`));
          }
        }}
        title={t`Excluir conversa permanentemente?`}
        description={t`Esta conversa não tem lead. Ela e todas as mensagens serão excluídas. Não dá para desfazer.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />

      {confirmDeleteLead && leadId && (
        <DeleteLeadDialog
          leadId={leadId}
          conversationId={conversationId}
          onClose={() => setConfirmDeleteLead(false)}
          onDeleted={() => onLeadDeleted?.()}
        />
      )}
    </div>
  );
}
