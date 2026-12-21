import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Modal } from "@/components/ui/Modal";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import { filterableMembers, memberLabel } from "@/lib/teamMembers";
import { useOrgModules } from "@/hooks/useOrgModules";
import { toast } from "sonner";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface CreateViewModalProps {
  organizationId: Id<"organizations">;
  entityType: "leads" | "contacts";
  onClose: () => void;
  onCreated?: (viewId: string) => void;
}

export function CreateViewModal({
  organizationId,
  entityType,
  onClose,
  onCreated,
}: CreateViewModalProps) {
  const { modules } = useOrgModules(organizationId);
  const [name, setName] = useState("");
  const [isShared, setIsShared] = useState(false);
  const [selectedBoardId, setSelectedBoardId] = useState<
    Id<"boards"> | undefined
  >();
  const [selectedStageIds, setSelectedStageIds] = useState<Id<"stages">[]>([]);
  const [selectedAssignee, setSelectedAssignee] = useState<
    Id<"teamMembers"> | undefined
  >();
  const [selectedPriority, setSelectedPriority] = useState<
    "low" | "medium" | "high" | "urgent" | undefined
  >();
  const [selectedTemperature, setSelectedTemperature] = useState<
    "cold" | "warm" | "hot" | undefined
  >();
  const [selectedChannel, setSelectedChannel] = useState<
    "whatsapp" | "telegram" | "email" | "webchat" | "internal" | "instagram" | "messenger" | undefined
  >();
  const [hasContact, setHasContact] = useState<boolean | undefined>();
  const [company, setCompany] = useState("");
  const [minValue, setMinValue] = useState("");
  const [maxValue, setMaxValue] = useState("");
  const [tags, setTags] = useState("");
  const [sortBy, setSortBy] = useState<string>("createdAt");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Fetch boards for pipeline filter
  const boards = useQuery(api.boards.getBoards, { organizationId });

  // Fetch stages if a board is selected
  const stages = useQuery(
    api.boards.getStages,
    selectedBoardId ? { boardId: selectedBoardId } : "skip"
  );

  // Fetch team members for assignee filter
  const teamMembers = useQuery(api.teamMembers.getTeamMembers, {
    organizationId,
  });

  const createSavedView = useMutation(api.savedViews.createSavedView);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      toast.error(tr`Digite um nome para o filtro salvo`);
      return;
    }

    setIsSubmitting(true);

    try {
      // Build filters object
      const filters: any = {};

      if (selectedBoardId) filters.boardId = selectedBoardId;
      if (selectedStageIds.length > 0) filters.stageIds = selectedStageIds;
      if (selectedAssignee) filters.assignedTo = selectedAssignee;
      if (selectedPriority) filters.priority = selectedPriority;
      if (selectedTemperature) filters.temperature = selectedTemperature;
      if (selectedChannel) filters.channel = selectedChannel;
      if (hasContact !== undefined) filters.hasContact = hasContact;
      if (company.trim()) filters.company = company.trim();
      if (minValue.trim()) filters.minValue = parseFloat(minValue);
      if (maxValue.trim()) filters.maxValue = parseFloat(maxValue);
      if (tags.trim()) {
        filters.tags = tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
      }

      const viewId = await createSavedView({
        organizationId,
        name: name.trim(),
        entityType,
        filters,
        isShared,
        sortBy,
        sortOrder,
      });

      toast.success(tr`Filtro salvo criado`);
      onCreated?.(viewId);
    } catch (error: any) {
      toast.error(error.message || tr`Não foi possível criar o filtro salvo.`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const toggleStage = (stageId: Id<"stages">) => {
    setSelectedStageIds((prev) =>
      prev.includes(stageId)
        ? prev.filter((id) => id !== stageId)
        : [...prev, stageId]
    );
  };

  return (
    <Modal open={true} onClose={onClose} title={tr`Criar filtro salvo`}>
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Name */}
        <Input
          label={tr`Nome do filtro salvo`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
          placeholder="Ex.: Leads urgentes do funil A"
          required
          style={{ fontSize: "16px" }}
        />

        {/* Share Toggle */}
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium text-text-primary">
            <Trans>Compartilhar com equipe?</Trans>
          </label>
          <button
            type="button"
            onClick={() => setIsShared(!isShared)}
            className={cn(
              "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
              isShared ? "bg-brand-600" : "bg-surface-overlay"
            )}
            aria-label={tr`Toggle compartilhamento`}
          >
            <span
              className={cn(
                "inline-block h-4 w-4 rounded-full bg-white transition-transform",
                isShared ? "translate-x-6" : "translate-x-1"
              )}
            />
          </button>
        </div>

        {/* Filters Section */}
        <div className="space-y-4">
          <h3 className="text-sm font-semibold text-text-primary"><Trans>Filtros</Trans></h3>

          {/* Pipeline (Leads only) */}
          {entityType === "leads" && (
            <>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                  <Trans>Funil</Trans>
                </label>
                <select
                  value={selectedBoardId || ""}
                  onChange={(e) => {
                    setSelectedBoardId(
                      e.target.value ? (e.target.value as Id<"boards">) : undefined
                    );
                    setSelectedStageIds([]); // Reset stages when board changes
                  }}
                  className={cn(
                    "w-full bg-surface-raised border border-border-strong rounded-field",
                    "px-3.5 py-2.5 text-sm text-text-primary",
                    "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                    "transition-colors"
                  )}
                  style={{ fontSize: "16px" }}
                >
                  <option value="">{tr`Todos os pipelines`}</option>
                  {boards?.map((board) => (
                    <option key={board._id} value={board._id}>
                      {board.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Stages (only if board selected) */}
              {selectedBoardId && stages && stages.length > 0 && (
                <div>
                  <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                    <Trans>Etapas</Trans>
                  </label>
                  <div className="space-y-2 max-h-40 overflow-y-auto p-2 bg-surface-raised border border-border-strong rounded-field">
                    {stages.map((stage) => (
                      <Checkbox
                        key={stage._id}
                        checked={selectedStageIds.includes(stage._id)}
                        onChange={() => toggleStage(stage._id)}
                        label={<span className="text-text-primary">{stage.name}</span>}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Assignee */}
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                  <Trans>Atribuído a</Trans>
                </label>
                <select
                  value={selectedAssignee || ""}
                  onChange={(e) =>
                    setSelectedAssignee(
                      e.target.value ? (e.target.value as Id<"teamMembers">) : undefined
                    )
                  }
                  className={cn(
                    "w-full bg-surface-raised border border-border-strong rounded-field",
                    "px-3.5 py-2.5 text-sm text-text-primary",
                    "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                    "transition-colors"
                  )}
                  style={{ fontSize: "16px" }}
                >
                  <option value="">{tr`Qualquer pessoa`}</option>
                  {/* Sem leads carregados aqui: removido só aparece se já está escolhido. */}
                  {filterableMembers(teamMembers, { keepIds: [selectedAssignee] })
                    .filter((m) => m.type === "human")
                    .map((member) => (
                      <option key={member._id} value={member._id}>
                        {memberLabel(member)}
                      </option>
                    ))}
                </select>
              </div>

              {/* Priority */}
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                  <Trans>Prioridade</Trans>
                </label>
                <select
                  value={selectedPriority || ""}
                  onChange={(e) =>
                    setSelectedPriority(
                      e.target.value as "low" | "medium" | "high" | "urgent" | undefined
                    )
                  }
                  className={cn(
                    "w-full bg-surface-raised border border-border-strong rounded-field",
                    "px-3.5 py-2.5 text-sm text-text-primary",
                    "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                    "transition-colors"
                  )}
                  style={{ fontSize: "16px" }}
                >
                  <option value="">{tr`Qualquer prioridade`}</option>
                  <option value="low">{tr`Baixa`}</option>
                  <option value="medium">{tr`Média`}</option>
                  <option value="high">{tr`Alta`}</option>
                  <option value="urgent">{tr`Urgente`}</option>
                </select>
              </div>

              {/* Temperature */}
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                  <Trans>Temperatura</Trans>
                </label>
                <select
                  value={selectedTemperature || ""}
                  onChange={(e) =>
                    setSelectedTemperature(
                      e.target.value as "cold" | "warm" | "hot" | undefined
                    )
                  }
                  className={cn(
                    "w-full bg-surface-raised border border-border-strong rounded-field",
                    "px-3.5 py-2.5 text-sm text-text-primary",
                    "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                    "transition-colors"
                  )}
                  style={{ fontSize: "16px" }}
                >
                  <option value="">{tr`Qualquer temperatura`}</option>
                  <option value="cold">{tr`Frio`}</option>
                  <option value="warm">{tr`Morno`}</option>
                  <option value="hot">{tr`Quente`}</option>
                </select>
              </div>

              {/* Channel */}
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                  <Trans>Canal</Trans>
                </label>
                <select
                  value={selectedChannel || ""}
                  onChange={(e) =>
                    setSelectedChannel(
                      e.target.value as
                        | "whatsapp"
                        | "telegram"
                        | "email"
                        | "webchat"
                        | "internal"
                        | "instagram"
                        | "messenger"
                        | undefined
                    )
                  }
                  className={cn(
                    "w-full bg-surface-raised border border-border-strong rounded-field",
                    "px-3.5 py-2.5 text-sm text-text-primary",
                    "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                    "transition-colors"
                  )}
                  style={{ fontSize: "16px" }}
                >
                  <option value="">{tr`Todos os canais`}</option>
                  <option value="whatsapp">WhatsApp</option>
                  {modules.metaMessaging && <option value="instagram">Instagram</option>}
                  {modules.metaMessaging && <option value="messenger">Messenger</option>}
                  <option value="telegram">Telegram</option>
                  <option value="email">{tr`E-mail`}</option>
                  <option value="webchat">{tr`Chat do site`}</option>
                  <option value="internal">{tr`Interno`}</option>
                </select>
              </div>

              {/* Value Range */}
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label={tr`Valor mínimo`}
                  type="number"
                  value={minValue}
                  onChange={(e) => setMinValue(e.target.value)}
                  placeholder="0"
                  style={{ fontSize: "16px" }}
                />
                <Input
                  label={tr`Valor máximo`}
                  type="number"
                  value={maxValue}
                  onChange={(e) => setMaxValue(e.target.value)}
                  placeholder="99999"
                  style={{ fontSize: "16px" }}
                />
              </div>

              {/* Has Contact Toggle */}
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium text-text-primary">
                  <Trans>Tem contato vinculado?</Trans>
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setHasContact(hasContact === true ? undefined : true)
                    }
                    className={cn(
                      "px-3 py-1.5 text-xs font-medium rounded-full transition-colors",
                      hasContact === true
                        ? "bg-brand-600 text-white"
                        : "bg-surface-overlay text-text-secondary hover:bg-surface-raised"
                    )}
                  >
                    <Trans>Sim</Trans>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setHasContact(hasContact === false ? undefined : false)
                    }
                    className={cn(
                      "px-3 py-1.5 text-xs font-medium rounded-full transition-colors",
                      hasContact === false
                        ? "bg-brand-600 text-white"
                        : "bg-surface-overlay text-text-secondary hover:bg-surface-raised"
                    )}
                  >
                    <Trans>Não</Trans>
                  </button>
                </div>
              </div>
            </>
          )}

          {/* Company (Contacts only) */}
          {entityType === "contacts" && (
            <Input
              label={tr`Empresa`}
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder={tr`Nome da empresa`}
              style={{ fontSize: "16px" }}
            />
          )}

          {/* Etiquetas (both) */}
          <Input
            label={tr`Etiquetas`}
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
            placeholder="etiqueta1, etiqueta2, etiqueta3"
            style={{ fontSize: "16px" }}
          />
        </div>

        {/* Sort Options */}
        <div className="space-y-4">
          <h3 className="text-sm font-semibold text-text-primary">
            <Trans>Ordenação</Trans>
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                <Trans>Ordenar por</Trans>
              </label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className={cn(
                  "w-full bg-surface-raised border border-border-strong rounded-field",
                  "px-3.5 py-2.5 text-sm text-text-primary",
                  "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                  "transition-colors"
                )}
                style={{ fontSize: "16px" }}
              >
                <option value="createdAt">{tr`Data de criação`}</option>
                <option value="updatedAt">{tr`Última atualização`}</option>
                {entityType === "leads" && (
                  <>
                    <option value="value">{tr`Valor`}</option>
                    <option value="title">{tr`Título`}</option>
                  </>
                )}
              </select>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
                <Trans>Direção</Trans>
              </label>
              <select
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as "asc" | "desc")}
                className={cn(
                  "w-full bg-surface-raised border border-border-strong rounded-field",
                  "px-3.5 py-2.5 text-sm text-text-primary",
                  "focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20",
                  "transition-colors"
                )}
                style={{ fontSize: "16px" }}
              >
                <option value="desc">{tr`Decrescente`}</option>
                <option value="asc">{tr`Crescente`}</option>
              </select>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-3 pt-4">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={isSubmitting}
            className="flex-1"
          >
            <Trans>Cancelar</Trans>
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={isSubmitting || !name.trim()}
            className="flex-1"
          >
            {isSubmitting ? <Spinner size="sm" /> : tr`Criar filtro salvo`}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
