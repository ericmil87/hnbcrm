import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { EmptyState } from "@/components/ui/EmptyState";
import { usePageTitle } from "@/hooks/usePageTitle";
import { VOCAB } from "@/lib/vocab";
import { useState, useEffect, useRef } from "react";
import { useOutletContext } from "react-router";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { usePermissions } from "@/hooks/usePermissions";
import { CheckSquare, Contact2, Plus, Settings2, Tags } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Badge } from "@/components/ui/Badge";
import { Avatar } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import { Pagination } from "@/components/ui/Pagination";
import { PageHeader } from "@/components/ui/PageHeader";
import { SearchInput } from "@/components/ui/SearchInput";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { useContactSelection } from "@/hooks/useContactSelection";
import { enumParam, numberParam, stringParam } from "@/lib/searchParamState";
import { FilterChips } from "@/components/ui/FilterChips";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { RelationTag } from "@/components/contacts/RelationTag";
import { ContactRelationSheet } from "@/components/contacts/ContactRelationSheet";
import { useBulkContactRelation } from "@/components/contacts/useBulkContactRelation";
import {
  RELATION_PARAM_VALUES,
  bulkRelationSheetTitle,
  commonCurrentRelation,
  contactsRelationChips,
  contactsRelationEmptyMessage,
  matchesRelationFilter,
  nextContactsRelation,
  relationArgs,
  relationFilterFromParam,
  relationParamFromFilter,
} from "@/lib/contactRelationList";
import {
  CONTACT_RELATION_LABEL,
  asContactRelation,
  offBusinessRelation,
  type ContactRelation,
} from "@/lib/contactRelationUi";
import { ContactDetailPanel } from "./contacts/detail/ContactDetailPanel";
import { CreateContactModal } from "./CreateContactModal";
import { SocialIcons } from "@/components/SocialIcons";
import { cn } from "@/lib/utils";
import { SpotlightTooltip } from "@/components/onboarding/SpotlightTooltip";
import { PhoneImportLink } from "./contacts/phoneImport/PhoneImportLink";
import { useTrackSearchNoResults } from "@/lib/analytics/after";

type ColumnKey = "contact" | "company" | "email" | "phone" | "tags" | "city" | "state" | "country" | "industry" | "social" | "companySize" | "acquisitionChannel" | string;

interface ColumnDefinition {
  key: ColumnKey;
  label: string;
  fixed?: boolean;
}

const AVAILABLE_COLUMNS: ColumnDefinition[] = defineCopy(() => [
  { key: "contact", label: t`Contato`, fixed: true },
  { key: "company", label: t`Empresa` },
  { key: "email", label: t`E-mail` },
  { key: "phone", label: t`Telefone` },
  { key: "tags", label: t`Etiquetas` },
  { key: "city", label: t`Cidade` },
  { key: "state", label: t`Estado` },
  { key: "country", label: t`País` },
  { key: "industry", label: t`Indústria` },
  { key: "social", label: t`Redes sociais` },
  { key: "companySize", label: t`Porte` },
  { key: "acquisitionChannel", label: t`Canal` },
]);

function contarSelecionados(n: number) {
  return n === 1 ? t`${n} selecionado` : t`${n} selecionados`;
}

const DEFAULT_COLUMNS: ColumnKey[] = ["contact", "company", "email", "tags"];

const CONTACTS_PAGE_SIZE = 50;
/** `?page=` é 1-based na URL (a primeira página sai da URL). Codec constante do módulo. */
const PAGE_PARAM = numberParam({ min: 1 });
/** `?tipo=leads|pessoais|semtipo|…` (mesmo contrato da lista de Conversas). */
const TIPO_PARAM = enumParam<string>(RELATION_PARAM_VALUES, "");
/** Acima disso, marcar como não-cliente em lote pede confirmação (arquiva leads). */
const CONFIRM_RELATION_ABOVE = 5;

/** Fallback do boundary: o `?contact=` aponta para algo que não carrega; tira o param da URL. */
function ClearInvalidContact({ onClear }: { onClear: () => void }) {
  useEffect(() => {
    onClear();
  }, [onClear]);
  return null;
}

export function ContactsPage() {
  usePageTitle(VOCAB.contact.nav);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { can } = usePermissions(organizationId);
  // A URL é a fonte da verdade: contato aberto (push), busca e página (replace).
  const contactSelection = useContactSelection();
  const searchParam = useSearchParamState("q", stringParam);
  const pageParam = useSearchParamState("page", PAGE_PARAM);
  const tipoParam = useSearchParamState("tipo", TIPO_PARAM);
  const relationFilter = relationFilterFromParam(tipoParam.value);
  const canEdit = can("contacts", "edit");
  // Seleção em massa ("Definir tipo…"): estado local (não é deep link).
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [relationSheetOpen, setRelationSheetOpen] = useState(false);
  const [confirmRelation, setConfirmRelation] = useState<ContactRelation | null>(null);
  const bulkRelation = useBulkContactRelation(organizationId);
  const selectedContactId = contactSelection.contactId as Id<"contacts"> | null;
  const debouncedSearch = searchParam.value ?? "";
  const requestedPage = (pageParam.value ?? 1) - 1;
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showColumnSelector, setShowColumnSelector] = useState(false);
  const columnSelectorRef = useRef<HTMLDivElement>(null);

  // Query field definitions for custom fields
  const fieldDefinitions = useQuery(
    api.fieldDefinitions.getFieldDefinitions,
    { organizationId, entityType: "contact" }
  );

  // Build available columns with custom fields
  const allAvailableColumns: ColumnDefinition[] = [
    ...AVAILABLE_COLUMNS,
    ...(fieldDefinitions || []).map((field) => ({
      key: `custom_${field._id}`,
      label: field.name,
    })),
  ];

  // Initialize active columns from localStorage or defaults
  const [activeColumns, setActiveColumns] = useState<ColumnKey[]>(() => {
    try {
      const stored = localStorage.getItem(`hnbcrm:contact-columns:${organizationId}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        // Ensure "contact" is always included
        if (!parsed.includes("contact")) {
          return ["contact", ...parsed];
        }
        return parsed;
      }
    } catch (e) {
      // Ignore parse errors
    }
    return DEFAULT_COLUMNS;
  });

  // Persist active columns to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        `hnbcrm:contact-columns:${organizationId}`,
        JSON.stringify(activeColumns)
      );
    } catch (e) {
      // Ignore storage errors
    }
  }, [activeColumns, organizationId]);

  // Close column selector on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        columnSelectorRef.current &&
        !columnSelectorRef.current.contains(event.target as Node)
      ) {
        setShowColumnSelector(false);
      }
    };

    if (showColumnSelector) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => {
        document.removeEventListener("mousedown", handleClickOutside);
      };
    }
  }, [showColumnSelector]);

  // Use search query when search text is >= 2 chars, otherwise get all contacts
  const searchResults = useQuery(
    api.contacts.searchContacts,
    debouncedSearch.length >= 2 ? { organizationId, searchText: debouncedSearch } : "skip"
  );

  const allContacts = useQuery(
    api.contacts.getContacts,
    debouncedSearch.length < 2 ? { organizationId, ...relationArgs(relationFilter) } : "skip"
  );

  // A busca não tem o arg de tipo: o mesmo critério do servidor no resultado.
  const contacts =
    debouncedSearch.length >= 2
      ? searchResults?.filter((c: { relation?: unknown }) => matchesRelationFilter(c.relation, relationFilter))
      : allContacts;

  const totalContacts = contacts?.length ?? 0;
  useTrackSearchNoResults("contacts", debouncedSearch, debouncedSearch.length >= 2 && contacts !== undefined && contacts.length === 0);
  // Página pedida além do fim (a lista encolheu): mostra a última.
  const contactPage = Math.min(requestedPage, Math.max(0, Math.ceil(totalContacts / CONTACTS_PAGE_SIZE) - 1));
  const paginatedContacts = contacts?.slice(
    contactPage * CONTACTS_PAGE_SIZE,
    (contactPage + 1) * CONTACTS_PAGE_SIZE
  );

  const handleSearchChange = (value: string) => {
    searchParam.set(value, { also: { page: null } });
  };

  const handleRelationChip = (id: string) => {
    const next = nextContactsRelation(id, relationFilter);
    tipoParam.set(relationParamFromFilter(next) ?? "", { also: { page: null } });
    // Selecionados de outro filtro ficariam escondidos na ação em massa.
    setSelectedIds(new Set());
  };

  const exitSelection = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pageIds = (paginatedContacts ?? []).map((c) => c._id as string);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
  const togglePage = () =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) pageIds.forEach((id) => next.delete(id));
      else pageIds.forEach((id) => next.add(id));
      return next;
    });
  // Tipo atual dos selecionados (marca o comum na folha).
  const selectedRelations = (contacts ?? [])
    .filter((c) => selectedIds.has(c._id as string))
    .map((c: { relation?: unknown }) => asContactRelation(c.relation) ?? null);
  const runBulkRelation = async (relation: ContactRelation | null) => {
    const ok = await bulkRelation.apply([...selectedIds], relation);
    if (ok) exitSelection();
  };
  const chooseBulkRelation = (relation: ContactRelation | null) => {
    if (offBusinessRelation(relation) && selectedIds.size > CONFIRM_RELATION_ABOVE) setConfirmRelation(relation);
    else void runBulkRelation(relation);
  };

  const handlePageChange = (page: number) => {
    pageParam.set(page === 0 ? null : page + 1);
  };

  const handleRowClick = (contactId: Id<"contacts">) =>
    selectMode ? toggleSelected(contactId) : contactSelection.open(contactId);
  const handleClosePanel = contactSelection.close;

  const handleCloseCreateModal = () => {
    setShowCreateModal(false);
  };

  const toggleColumn = (columnKey: ColumnKey) => {
    if (columnKey === "contact") return; // Can't toggle fixed column

    setActiveColumns((prev) => {
      if (prev.includes(columnKey)) {
        return prev.filter((k) => k !== columnKey);
      } else {
        return [...prev, columnKey];
      }
    });
  };

  const renderCellContent = (contact: any, columnKey: ColumnKey) => {
    const fullName = [contact.firstName, contact.lastName].filter(Boolean).join(" ");
    const displayName = fullName || contact.email || contact.phone || t`Sem nome`;

    switch (columnKey) {
      case "contact":
        return (
          <div className="flex items-center gap-3">
            <Avatar name={displayName} size="sm" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-text-primary">
                <span>{displayName}</span>
                <RelationTag relation={contact.relation} />
              </div>
              {contact.title && (
                <div className="text-xs text-text-muted">{contact.title}</div>
              )}
            </div>
          </div>
        );
      case "company":
        return (
          <div className="text-sm text-text-primary">
            {contact.company || "—"}
          </div>
        );
      case "email":
        return (
          <div className="text-sm text-text-secondary">
            {contact.email || "—"}
          </div>
        );
      case "phone":
        return (
          <div className="text-sm text-text-secondary">
            {contact.phone || "—"}
          </div>
        );
      case "tags":
        const tags = contact.tags || [];
        return (
          <div className="flex flex-wrap gap-1">
            {tags.slice(0, 2).map((tag: string, idx: number) => (
              <Badge key={idx} variant="default">
                {tag}
              </Badge>
            ))}
            {tags.length > 2 && (
              <Badge variant="default">+{tags.length - 2}</Badge>
            )}
          </div>
        );
      case "city":
        return (
          <div className="text-sm text-text-secondary">
            {contact.city || "—"}
          </div>
        );
      case "state":
        return (
          <div className="text-sm text-text-secondary">
            {contact.state || "—"}
          </div>
        );
      case "country":
        return (
          <div className="text-sm text-text-secondary">
            {contact.country || "—"}
          </div>
        );
      case "industry":
        return (
          <div className="text-sm text-text-secondary">
            {contact.industry || "—"}
          </div>
        );
      case "companySize":
        return (
          <div className="text-sm text-text-secondary">
            {contact.companySize || "—"}
          </div>
        );
      case "acquisitionChannel":
        return (
          <div className="text-sm text-text-secondary">
            {contact.acquisitionChannel || "—"}
          </div>
        );
      case "social":
        return (
          <SocialIcons
            linkedinUrl={contact.linkedinUrl}
            instagramUrl={contact.instagramUrl}
            facebookUrl={contact.facebookUrl}
            twitterUrl={contact.twitterUrl}
            size="sm"
          />
        );
      default:
        // Handle custom fields
        if (columnKey.startsWith("custom_")) {
          const fieldId = columnKey.replace("custom_", "") as Id<"fieldDefinitions">;
          const value = contact.customFields?.[fieldId];
          return (
            <div className="text-sm text-text-secondary">
              {value !== undefined && value !== null ? String(value) : "—"}
            </div>
          );
        }
        return <div className="text-sm text-text-secondary">—</div>;
    }
  };

  const quantidadeMarcada = selectedIds.size;
  const relacaoMarcada = confirmRelation ? CONTACT_RELATION_LABEL[confirmRelation] : "";

  return (
    <>
      <div className="max-w-7xl">
        <SpotlightTooltip spotlightId="contacts" organizationId={organizationId} />

        <div className="flex flex-col gap-4 mb-6">
          <PageHeader
            title={VOCAB.contact.nav}
            subtitle={t`Gerencie seus contatos e relacionamentos`}
            actions={
              can("contacts", "edit") ? (
                <div className="flex shrink-0 items-center gap-2">
                  <PhoneImportLink />
                  <Button variant="primary" size="md" onClick={() => setShowCreateModal(true)} className="shrink-0">
                    <Plus size={20} aria-hidden="true" />
                    {VOCAB.contact.new}
                  </Button>
                </div>
              ) : undefined
            }
          />

          {/* Busca e seletor de colunas */}
          <div className="flex items-center gap-2">
            <SearchInput
              className="flex-1"
              value={debouncedSearch}
              onValueChange={handleSearchChange}
              placeholder={t`Buscar por nome, e-mail ou empresa…`}
              ariaLabel={t`Buscar contatos`}
            />

            {canEdit && (
              <Button
                type="button"
                variant={selectMode ? "secondary" : "ghost"}
                size="md"
                onClick={() => (selectMode ? exitSelection() : setSelectMode(true))}
                aria-pressed={selectMode}
                className="shrink-0"
              >
                <CheckSquare size={18} aria-hidden="true" />
                <span className="hidden sm:inline">{selectMode ? t`Cancelar seleção` : t`Selecionar`}</span>
                <span className="sr-only sm:hidden">{selectMode ? t`Cancelar seleção` : t`Selecionar contatos`}</span>
              </Button>
            )}

            {/* Seletor de colunas (só no desktop) */}
            <div className="relative hidden md:block" ref={columnSelectorRef}>
              <button
                onClick={() => setShowColumnSelector(!showColumnSelector)}
                className="p-2.5 bg-surface-raised border border-border-strong text-text-secondary hover:text-text-primary hover:border-brand-500 rounded-field transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500"
                aria-label={t`Configurar colunas`}
              >
                <Settings2 size={20} />
              </button>

              {showColumnSelector && (
                <div className="absolute right-0 top-full mt-2 w-64 bg-surface-overlay border border-border rounded-xl shadow-lg z-50 overflow-hidden">
                  <div className="p-3 border-b border-border">
                    <h3 className="text-sm font-semibold text-text-primary">
                      <Trans>Colunas visíveis</Trans>
                    </h3>
                  </div>
                  <div className="max-h-80 overflow-y-auto">
                    {allAvailableColumns.map((col) => {
                      const isActive = activeColumns.includes(col.key);
                      const isFixed = col.fixed;

                      return (
                        <div
                          key={col.key}
                          className={cn(
                            "flex items-center gap-3 px-3 py-2.5 transition-colors",
                            isFixed ? "opacity-50" : "hover:bg-surface-raised"
                          )}
                        >
                          <Checkbox
                            checked={isActive}
                            disabled={isFixed}
                            onChange={() => toggleColumn(col.key)}
                            containerClassName="flex-1"
                            label={<span className="text-text-primary">{col.label}</span>}
                          />
                          {isFixed && (
                            <span className="text-xs text-text-muted">
                              <Trans>Fixo</Trans>
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <FilterChips
          ariaLabel={t`Filtrar contatos por tipo`}
          chips={contactsRelationChips(relationFilter)}
          onToggle={handleRelationChip}
          className="-mx-4 mb-4 px-4 md:mx-0 md:px-0"
        />

        {selectMode && (
          <div
            role="region"
            aria-label={t`Ações em massa`}
            className="mb-4 flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface-raised p-3"
          >
            <span className="min-w-[8rem] flex-1 text-sm text-text-secondary tabular-nums">
              {contarSelecionados(selectedIds.size)}
            </span>
            <Button
              type="button"
              size="sm"
              disabled={selectedIds.size === 0 || bulkRelation.busy}
              loading={bulkRelation.busy}
              onClick={() => setRelationSheetOpen(true)}
            >
              <Tags size={14} aria-hidden="true" />
              <Trans>Definir tipo…</Trans>
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={exitSelection}>
              <Trans>Cancelar</Trans>
            </Button>
          </div>
        )}

        {/* Content */}
        {contacts === undefined ? (
          <div className="flex justify-center items-center py-12">
            <Spinner size="lg" />
          </div>
        ) : contacts.length === 0 ? (
          <EmptyState
            icon={Contact2}
            title={
              debouncedSearch
                ? t`Nenhum contato encontrado`
                : relationFilter
                  ? contactsRelationEmptyMessage(relationFilter).title
                  : VOCAB.contact.empty.title
            }
            description={
              debouncedSearch
                ? t`Tente ajustar a busca ou adicione um novo contato.`
                : relationFilter
                  ? contactsRelationEmptyMessage(relationFilter).hint
                  : VOCAB.contact.empty.hint
            }
            action={
              !debouncedSearch && !relationFilter && can("contacts", "edit")
                ? { label: t`Criar contato`, onClick: () => setShowCreateModal(true) }
                : undefined
            }
          />
        ) : (
          <>
          <div className="bg-surface-raised border border-border rounded-card overflow-hidden">
            {/* Desktop: Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border">
                    {selectMode && (
                      <th className="w-12 px-4 py-3">
                        <Checkbox
                          checked={allPageSelected}
                          onChange={togglePage}
                          aria-label={t`Selecionar todos desta página`}
                        />
                      </th>
                    )}
                    {activeColumns.map((columnKey) => {
                      const column = allAvailableColumns.find((c) => c.key === columnKey);
                      return (
                        <th
                          key={columnKey}
                          className="text-left text-xs font-medium text-text-secondary uppercase tracking-wider px-6 py-3"
                        >
                          {column?.label || columnKey}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paginatedContacts?.map((contact) => {
                    const nomeSelecao = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email || contact.phone || t`contato`;
                    return (
                      <tr
                        key={contact._id}
                        onClick={() => handleRowClick(contact._id)}
                        aria-selected={selectMode ? selectedIds.has(contact._id) : undefined}
                        className={cn(
                          "hover:bg-surface-overlay cursor-pointer transition-colors",
                          selectMode && selectedIds.has(contact._id) && "bg-brand-500/10"
                        )}
                      >
                        {selectMode && (
                          <td className="w-12 px-4 py-4" onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              checked={selectedIds.has(contact._id)}
                              onChange={() => toggleSelected(contact._id)}
                              aria-label={t`Selecionar ${nomeSelecao}`}
                            />
                          </td>
                        )}
                        {activeColumns.map((columnKey) => (
                          <td key={columnKey} className="px-6 py-4">
                            {renderCellContent(contact, columnKey)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile: List */}
            <div className="md:hidden divide-y divide-border">
              {paginatedContacts?.map((contact) => {
                const fullName = [contact.firstName, contact.lastName].filter(Boolean).join(" ");
                const displayName = fullName || contact.email || contact.phone || t`Sem nome`;
                const hasSocial = contact.linkedinUrl || contact.instagramUrl || contact.facebookUrl || contact.twitterUrl;

                return (
                  <div
                    key={contact._id}
                    onClick={() => handleRowClick(contact._id)}
                    aria-selected={selectMode ? selectedIds.has(contact._id) : undefined}
                    className={cn(
                      "p-4 hover:bg-surface-overlay active:bg-surface-overlay transition-colors cursor-pointer",
                      selectMode && selectedIds.has(contact._id) && "bg-brand-500/10"
                    )}
                  >
                    <div className="flex items-start gap-3">
                      {selectMode && (
                        <span className="flex min-h-10 items-center" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={selectedIds.has(contact._id)}
                            onChange={() => toggleSelected(contact._id)}
                            aria-label={t`Selecionar ${displayName}`}
                          />
                        </span>
                      )}
                      <Avatar name={displayName} size="md" />
                      <div className="flex-1 min-w-0">
                        <div className="mb-0.5 flex flex-wrap items-center gap-x-2 font-medium text-text-primary">
                          <span>{displayName}</span>
                          <RelationTag relation={contact.relation} />
                        </div>
                        {contact.company && (
                          <div className="text-sm text-text-secondary mb-1">
                            {contact.company}
                          </div>
                        )}
                        {hasSocial && (
                          <div className="mt-2">
                            <SocialIcons
                              linkedinUrl={contact.linkedinUrl}
                              instagramUrl={contact.instagramUrl}
                              facebookUrl={contact.facebookUrl}
                              twitterUrl={contact.twitterUrl}
                              size="sm"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {contacts && contacts.length > CONTACTS_PAGE_SIZE && (
              <Pagination
                page={contactPage}
                pageSize={CONTACTS_PAGE_SIZE}
                total={totalContacts}
                hasMore={false}
                onPageChange={handlePageChange}
                className="border-t border-border"
              />
            )}
          </div>

          {contacts && contacts.length === 500 && (
            <p className="text-xs text-text-muted text-center mt-3">
              <Trans>Exibindo os primeiros 500 contatos. Use a busca para encontrar contatos específicos.</Trans>
            </p>
          )}
          </>
        )}
      </div>

      {/* Contact Detail Panel */}
      {selectedContactId && (
        // Um id inválido na URL faz a query lançar: o boundary some com o painel e limpa o param.
        <ErrorBoundary key={selectedContactId} fallback={<ClearInvalidContact onClear={contactSelection.clearInvalid} />}>
          <ContactDetailPanel
            contactId={selectedContactId}
            onClose={handleClosePanel}
            // "Conversar no WhatsApp" navega para outra tela: não fecha pelo histórico antes.
            onNavigateAway={() => {}}
          />
        </ErrorBoundary>
      )}

      {canEdit && (
        <>
          <ContactRelationSheet
            open={relationSheetOpen}
            onClose={() => setRelationSheetOpen(false)}
            name={null}
            title={bulkRelationSheetTitle(selectedIds.size)}
            current={commonCurrentRelation(selectedRelations)}
            mode="change"
            bulk
            onSelect={chooseBulkRelation}
            onClear={() => chooseBulkRelation(null)}
          />
          <ConfirmDialog
            open={confirmRelation !== null}
            onClose={() => setConfirmRelation(null)}
            onConfirm={() => {
              const relation = confirmRelation;
              setConfirmRelation(null);
              if (relation) void runBulkRelation(relation);
            }}
            title={
              confirmRelation ? t`Marcar ${quantidadeMarcada} contatos como ${relacaoMarcada}?` : ""
            }
            description={t`A IA para de responder esses contatos e os leads deles saem do funil (ficam arquivados). Dá para desfazer.`}
            confirmLabel={t`Confirmar`}
          />
        </>
      )}

      {/* Create Contact Modal */}
      {showCreateModal && (
        <CreateContactModal organizationId={organizationId} onClose={handleCloseCreateModal} />
      )}
    </>
  );
}
