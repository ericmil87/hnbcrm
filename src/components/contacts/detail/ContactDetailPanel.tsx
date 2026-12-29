import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery, useMutation } from "convex/react";
import { toast } from "sonner";
import { Trash2, MessageSquarePlus, UserX } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { TAB_ROUTES } from "@/lib/routes";
import { SlideOver } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { EmptyState } from "@/components/ui/EmptyState";
import { Tabs, TabPanel } from "@/components/ui/Tabs";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LeadDetailPanel } from "@/components/LeadDetailPanel";
import { NewConversationModal } from "@/components/inbox/NewConversationModal";
import { usePermissions } from "@/hooks/usePermissions";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { CONTACT_TAB_PARAM, isContactTabInUrl, type ContactTab } from "@/lib/contactTab";
import { contactFormToUpdate, contactToForm, type ContactForm } from "@/lib/contactForm";
import { ContactInfoTab } from "./ContactInfoTab";
import { ContactLeadsTab } from "./ContactLeadsTab";
import { ContactGroupsTab } from "./ContactGroupsTab";
import { ContactOptOutControl } from "./ContactOptOutControl";
import { useOrgModules } from "@/hooks/useOrgModules";
import { ContactHouseClientField } from "./ContactHouseClientField";
import { ContactRelationField } from "./ContactRelationField";
import { ContactRelationSheet } from "@/components/contacts/ContactRelationSheet";
import { useContactRelationChange } from "@/components/contacts/useContactRelationChange";
import { asContactRelation, relationMetaLine, type ContactRelation, type RelationMeta } from "@/lib/contactRelationUi";
import { ErrorBoundary } from "@/components/ErrorBoundary";

const CustomerOrdersBlock = lazy(() =>
  import("@/components/catalog/orders/CustomerOrdersBlock").then((m) => ({ default: m.CustomerOrdersBlock }))
);

const TABS_ID_PREFIX = "contact-detail";

interface ContactDetailPanelProps {
  contactId: Id<"contacts">;
  onClose: () => void;
  /**
   * Chamado no lugar de `onClose` quando o painel sai para outra tela
   * ("Conversar no WhatsApp"). Quem fecha pelo histórico (`navigate(-1)`) passa
   * um no-op: a travessia assíncrona descartaria o `navigate` seguinte.
   */
  onNavigateAway?: () => void;
}

export function ContactDetailPanel({ contactId, onClose, onNavigateAway }: ContactDetailPanelProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const tabParam = useSearchParamState("contactTab", CONTACT_TAB_PARAM);
  // A aba só vai para a URL quando o painel é o de `?contact=` (página Contatos);
  // como overlay (Conversas, Grupos, lead) fica local, sem sujar a URL nem a marca de histórico.
  const tabInUrl = isContactTabInUrl(searchParams.get("contact"), contactId);
  const [localTab, setLocalTab] = useState<ContactTab>("info");
  const activeTab = tabInUrl ? tabParam.value : localTab;
  const selectTab = (tab: ContactTab) => (tabInUrl ? tabParam.set(tab) : setLocalTab(tab));
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ContactForm | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // Lead aberto a partir da aba "Leads": painel sobreposto a este.
  const [selectedLeadId, setSelectedLeadId] = useState<Id<"leads"> | null>(null);
  // "Conversar no WhatsApp": abre o mesmo modal de Conversas já com este contato.
  const [showNewConversation, setShowNewConversation] = useState(false);
  const [now] = useState(() => Date.now());
  // "Tipo de contato" (Lead, Pessoal…): folha "Quem é <Nome>?".
  const [relationSheetOpen, setRelationSheetOpen] = useState(false);
  const relationChange = useContactRelationChange();

  const contactData = useQuery(api.contacts.getContactWithLeads, { contactId });
  const { can } = usePermissions(contactData?.organizationId as Id<"organizations">);
  const { modules } = useOrgModules(contactData?.organizationId);
  // The org currency only matters to the catalog orders block.
  const organizations = useQuery(api.organizations.getUserOrganizations, modules.catalog ? {} : "skip");
  const canStartConversation = !!contactData && can("inbox", "reply");
  const sendableChannels = useQuery(
    api.startConversation.listSendableWhatsappChannels,
    canStartConversation ? { organizationId: contactData.organizationId } : "skip"
  );
  const showStartConversation = canStartConversation && (sendableChannels?.length ?? 0) > 0;
  const fieldDefs = useQuery(
    api.fieldDefinitions.getFieldDefinitions,
    contactData ? { organizationId: contactData.organizationId, entityType: "contact" as const } : "skip"
  );
  // Grupos MONITORADOS em que este contato participa. O vínculo vem de
  // `groupChats.participants[].contactId`, que o ingest preenche quando o
  // telefone do membro já era conhecido: membro não vira contato.
  const contactGroups = useQuery(
    api.groupChats.listGroupsForContact,
    contactData ? { organizationId: contactData.organizationId, contactId } : "skip"
  );

  const relationMeta = (contactData?.relationMeta ?? null) as RelationMeta | null;
  const canEditContact = !!contactData && can("contacts", "edit");
  // Quem marcou: nome do membro (só busca a equipe quando há `setBy`).
  const teamMembers = useQuery(
    api.teamMembers.getTeamMembers,
    contactData && relationMeta?.setBy ? { organizationId: contactData.organizationId } : "skip"
  ) as { _id: string; name?: string }[] | undefined;
  const relationSetByName = relationMeta?.setBy
    ? teamMembers?.find((m) => m._id === relationMeta.setBy)?.name
    : undefined;

  const updateContact = useMutation(api.contacts.updateContact);
  const updateContactPhoto = useMutation(api.contacts.updateContactPhoto);
  const deleteContact = useMutation(api.contacts.deleteContact);

  // O formulário nasce uma vez, quando os dados chegam.
  useEffect(() => {
    if (contactData && !initialized) {
      setForm(contactToForm(contactData));
      setInitialized(true);
    }
  }, [contactData, initialized]);

  const updateField = useCallback((key: keyof ContactForm, value: string) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }, []);

  const updateCustomField = useCallback((key: string, value: unknown) => {
    setForm((prev) => (prev ? { ...prev, customFields: { ...prev.customFields, [key]: value } } : prev));
  }, []);

  const handleSave = () => {
    if (!contactData || !form) return;
    const updatePromise = updateContact({ contactId, ...contactFormToUpdate(form, contactData) } as Parameters<typeof updateContact>[0]);
    toast.promise(updatePromise, {
      loading: t`Salvando…`,
      success: () => {
        setEditing(false);
        return t`Contato atualizado`;
      },
      error: t`Não foi possível atualizar o contato.`,
    });
  };

  const handleCancel = () => {
    if (contactData) setForm(contactToForm(contactData));
    setEditing(false);
  };

  const handleDelete = () => {
    toast.promise(deleteContact({ contactId }), {
      loading: t`Excluindo…`,
      success: () => {
        onClose();
        return t`Contato excluído`;
      },
      error: t`Não foi possível excluir o contato.`,
    });
  };

  if (contactData === null) {
    return (
      <SlideOver open onClose={onClose} title={t`Contato`}>
        <EmptyState
          icon={UserX}
          size="sm"
          title={t`Contato não encontrado`}
          description={t`Ele pode ter sido excluído ou não pertence a esta organização.`}
          action={{ label: t`Fechar`, onClick: onClose }}
        />
      </SlideOver>
    );
  }

  if (!contactData || !form) {
    return (
      <SlideOver open onClose={onClose}>
        <div className="flex justify-center items-center py-12">
          <Spinner size="lg" />
        </div>
      </SlideOver>
    );
  }

  const contact = contactData;
  const organizationId = contact.organizationId as Id<"organizations">;
  const currency = organizations?.find((o) => o?._id === organizationId)?.settings.currency;
  const leads = contactData.leads || [];
  const fullName = [contact.firstName, contact.lastName].filter(Boolean).join(" ");
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
  const displayName = fullName || contact.email || contact.phone || "Sem nome";
  const initials = [contact.firstName?.[0], contact.lastName?.[0]].filter(Boolean).join("").toUpperCase() || "?";
  const relation = asContactRelation(contact.relation);
  const selectRelation = (next: ContactRelation) =>
    void relationChange.apply({ contactId }, next, displayName, relation);

  return (
    <>
      <SlideOver open onClose={onClose} title={displayName}>
        <div className="flex flex-col h-full">
          <div className="border-b border-border px-4 md:px-6 shrink-0">
            <Tabs
              value={activeTab}
              onValueChange={(id) => selectTab(id as ContactTab)}
              ariaLabel={t`Seções do contato`}
              idPrefix={TABS_ID_PREFIX}
              className="border-b-0"
              items={[
                { id: "info", label: t`Informações` },
                ...(can("leads", "view_own") ? [{ id: "leads", label: t`Leads`, badge: leads.length }] : []),
                { id: "groups", label: t`Grupos`, badge: contactGroups?.length },
              ]}
            />
          </div>

          <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4">
            <TabPanel id={activeTab} idPrefix={TABS_ID_PREFIX}>
              {activeTab === "groups" && (
                <ContactGroupsTab
                  groups={contactGroups}
                  onOpenConversation={(conversationId) =>
                    navigate(`${TAB_ROUTES.inbox}?conversation=${conversationId}`)
                  }
                />
              )}
              {activeTab === "leads" && can("leads", "view_own") && (
                <ContactLeadsTab
                  leads={leads}
                  now={now}
                  onOpenLead={(leadId) => setSelectedLeadId(leadId as Id<"leads">)}
                  onOpenBoard={(leadId) => navigate(`${TAB_ROUTES.board}?lead=${leadId}`)}
                />
              )}
              {activeTab === "info" && (
                <>
                  <ContactRelationField
                    relation={relation}
                    metaLine={relation ? relationMetaLine(relationMeta, relationSetByName) : null}
                    canEdit={canEditContact}
                    onChangeType={() => setRelationSheetOpen(true)}
                    onTurnLead={() => void relationChange.turnLead({ contactId }, displayName, relation)}
                  />
                  {modules.scheduling && !relation && (
                    <ContactHouseClientField organizationId={organizationId} contactId={contactId} houseClient={contactData?.houseClient} canEdit={canEditContact} />
                  )}
                  {!editing ? (
                    <div className="mb-4 flex flex-col sm:flex-row gap-2">
                      <Button variant="primary" size="md" onClick={() => setEditing(true)} className="w-full sm:flex-1">
                        <Trans>Editar informações</Trans>
                      </Button>
                      {showStartConversation && (
                        <Button
                          variant="secondary"
                          size="md"
                          onClick={() => setShowNewConversation(true)}
                          className="w-full sm:flex-1"
                        >
                          <MessageSquarePlus size={16} aria-hidden="true" />
                          <Trans>Conversar no WhatsApp</Trans>
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="flex gap-2 mb-4">
                      <Button variant="secondary" size="md" onClick={handleCancel} className="flex-1">
                        <Trans>Cancelar</Trans>
                      </Button>
                      <Button variant="primary" size="md" onClick={handleSave} className="flex-1">
                        <Trans>Salvar</Trans>
                      </Button>
                    </div>
                  )}
                  <ContactInfoTab
                    contact={contact}
                    contactId={contactId}
                    form={form}
                    editing={editing}
                    fieldDefs={fieldDefs}
                    displayName={displayName}
                    initials={initials}
                    onChange={updateField}
                    onCustomFieldChange={updateCustomField}
                    onPhotoChange={(fileId) => {
                      void updateContactPhoto({ contactId, photoFileId: fileId });
                    }}
                  />
                  {modules.catalog && (
                    <ErrorBoundary key={`orders:${contactId}`} fallback={<></>}>
                      <Suspense fallback={null}>
                        <div className="mt-4">
                          <CustomerOrdersBlock organizationId={organizationId} contactId={contactId} currency={currency} />
                        </div>
                      </Suspense>
                    </ErrorBoundary>
                  )}
                </>
              )}
            </TabPanel>
          </div>

          {/* Rodapé: supressão de campanhas e exclusão */}
          <div className="border-t border-border px-4 md:px-6 py-4 shrink-0 space-y-2">
            <ContactOptOutControl contactId={contactId} organizationId={organizationId} />
            <Button variant="danger" size="md" onClick={() => setShowDeleteConfirm(true)} className="w-full">
              <Trash2 size={18} aria-hidden="true" />
              <Trans>Excluir contato</Trans>
            </Button>
          </div>
        </div>

        <ConfirmDialog
          open={showDeleteConfirm}
          onClose={() => setShowDeleteConfirm(false)}
          onConfirm={handleDelete}
          title={t`Excluir contato`}
          description={t`Tem certeza que deseja excluir este contato? Esta ação não pode ser desfeita.`}
          confirmLabel={t`Excluir`}
          variant="danger"
        />
      </SlideOver>

      <ContactRelationSheet
        open={relationSheetOpen}
        onClose={() => setRelationSheetOpen(false)}
        name={displayName}
        current={relation}
        mode="change"
        onSelect={selectRelation}
      />

      {showStartConversation && (
        <NewConversationModal
          organizationId={organizationId}
          open={showNewConversation}
          onClose={() => setShowNewConversation(false)}
          initialContactId={contactId}
          onStarted={(conversationId) => {
            setShowNewConversation(false);
            (onNavigateAway ?? onClose)();
            navigate(`${TAB_ROUTES.inbox}?conversation=${conversationId}`);
          }}
        />
      )}

      {/* Montado depois do SlideOver do contato para ficar por cima dele. */}
      {selectedLeadId && (
        <LeadDetailPanel
          leadId={selectedLeadId}
          organizationId={organizationId}
          onClose={() => setSelectedLeadId(null)}
          initialTab="details"
        />
      )}
    </>
  );
}
