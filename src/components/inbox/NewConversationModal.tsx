import { useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  MessageSquarePlus,
  Phone,
  Search,
  ShieldCheck,
  Smartphone,
  UserRound,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { mutationErrorMessage } from "@/lib/errors";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Spinner } from "@/components/ui/Spinner";
import { Avatar } from "@/components/ui/Avatar";
import { OffBusinessLeadWarning } from "@/components/contacts/ContactRelationSheet";
import { useContactRelationChange } from "@/components/contacts/useContactRelationChange";
import { usePermissions } from "@/hooks/usePermissions";
import { asContactRelation } from "@/lib/contactRelationUi";
import { Select } from "@/components/ui/Select";
import { useTranslationSettings } from "@/hooks/useTranslationSettings";
import { languageDisplayName, languageSelectOptions } from "@/lib/translationRules";
import { languageHintFromDialCode, sameLanguage } from "../../../convex/lib/languages";
import { SUPPORTED_DEFAULT_COUNTRIES, resolveDefaultCountry } from "../../../convex/lib/orgPhone";
import { formatPhoneForDisplay, looksLikePhone } from "../../../convex/lib/phone";
import { NOT_ON_WHATSAPP_ERROR, OPT_OUT_ERROR_PREFIX } from "../../../convex/lib/startConversation";
import { track } from "@/lib/analytics";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface NewConversationModalProps {
  organizationId: Id<"organizations">;
  open: boolean;
  onClose: () => void;
  /** Abre já com este contato escolhido (ficha do contato, `?nova=<id>`). */
  initialContactId?: Id<"contacts"> | null;
  onStarted: (conversationId: Id<"conversations">) => void;
}

/** Texto que é "um número" (só dígitos e pontuação de telefone). */
function isPhoneInput(raw: string): boolean {
  const t = raw.trim();
  return /^[\d\s()+\-.]+$/.test(t) && looksLikePhone(t);
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

type ChannelOption = {
  _id: Id<"channelConfigs">;
  provider: "meta" | "bridge";
  displayName: string;
  phoneDisplay: string | null;
  connected: boolean;
  sessionState: string | null;
};

/** Resposta de `checkWhatsappNumber` (o número existe no WhatsApp?). */
type NumberCheckResult =
  | { status: "on_whatsapp"; canonicalPhone: string; phoneDisplay: string; changed: boolean; ambiguous?: boolean; lid?: string }
  | { status: "not_on_whatsapp"; phone: string }
  | { status: "unverified"; reason: "meta" | "bridge_offline" | "gateway_error"; phone: string; detail?: string };

/** Estado da checagem, sempre amarrado à chave (canal + destino) que a gerou. */
type NumberCheckState = { key: string; result: NumberCheckResult | null; loading: boolean };

/** Celular BR que o WhatsApp conhece sem o 9º dígito (55 + DDD + 8). */
function isBrWithoutNinth(phone: string): boolean {
  return /^55\d{2}[6-9]\d{7}$/.test(phone);
}

const fieldClass =
  "w-full h-11 px-3 text-base md:text-sm bg-surface-sunken border border-border-strong text-text-primary rounded-lg placeholder:text-text-muted focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20";

const sectionLabel = "block text-[13px] font-medium text-text-secondary mb-1.5";

export function NewConversationModal({
  organizationId,
  open,
  onClose,
  initialContactId,
  onStarted,
}: NewConversationModalProps) {
  const [term, setTerm] = useState("");
  const [contactId, setContactId] = useState<Id<"contacts"> | null>(initialContactId ?? null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [channelId, setChannelId] = useState<Id<"channelConfigs"> | null>(null);
  const [boardId, setBoardId] = useState<Id<"boards"> | null>(null);
  const [stageId, setStageId] = useState<Id<"stages"> | null>(null);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [content, setContent] = useState("");
  const [optOutAck, setOptOutAck] = useState(false);
  const [forceOptOut, setForceOptOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [numberCheck, setNumberCheck] = useState<NumberCheckState | null>(null);
  const checkSeq = useRef(0);
  const startConversation = useAction(api.startConversation.startConversation);
  const checkWhatsappNumber = useAction(api.startConversation.checkWhatsappNumber);
  const setConversationLanguage = useMutation(api.translation.setConversationLanguage);
  const sendMessage = useMutation(api.conversations.sendMessage);
  const translationSettings = useTranslationSettings(open ? organizationId : null);
  // Idioma inicial (tradução automática): "" = deixar a conversa detectar.
  const [language, setLanguage] = useState("");
  const [languageTouched, setLanguageTouched] = useState(false);

  // Cada abertura começa do zero (ou do contato pedido).
  useEffect(() => {
    if (!open) return;
    setTerm("");
    setContactId(initialContactId ?? null);
    setFirstName("");
    setLastName("");
    setChannelId(null);
    setBoardId(null);
    setStageId(null);
    setPipelineOpen(false);
    setContent("");
    setOptOutAck(false);
    setForceOptOut(false);
    setError(null);
    setSubmitting(false);
    setNumberCheck(null);
    setLanguage("");
    setLanguageTouched(false);
  }, [open, initialContactId]);

  const orgs = useQuery(api.organizations.getUserOrganizations, open ? {} : "skip") as any[] | undefined;
  const orgSettings = orgs?.find((o) => o?._id === organizationId)?.settings;
  const defaultDial = resolveDefaultCountry(orgSettings);
  const defaultCountryName = SUPPORTED_DEFAULT_COUNTRIES.find((c) => c.dialCode === defaultDial)?.namePt;

  const debouncedTerm = useDebounced(term.trim(), 250);
  const phoneMode = !contactId && isPhoneInput(debouncedTerm);
  const searchMode = !contactId && !phoneMode && debouncedTerm.length >= 2;

  const channels = useQuery(
    api.startConversation.listSendableWhatsappChannels,
    open ? { organizationId } : "skip"
  ) as ChannelOption[] | undefined;

  const channel = channels?.find((c) => c._id === channelId) ?? null;
  const isMeta = channel?.provider === "meta";

  // Checagem no WhatsApp (bridge): espera a digitação parar (~900 ms) e roda de
  // novo se o canal mudar. A chave amarra o resultado ao destino que o gerou —
  // resposta atrasada de um número antigo nunca vale para o novo.
  const checkTerm = useDebounced(term.trim(), 900);
  const checkPhoneMode = !contactId && isPhoneInput(checkTerm);
  const checkKey =
    open && channel && channel.provider === "bridge" && (contactId || checkPhoneMode)
      ? `${channel._id}|${contactId ? `c:${contactId}` : `p:${checkTerm}`}`
      : null;
  const currentCheck = numberCheck && checkKey && numberCheck.key === checkKey ? numberCheck : null;
  const checkResult = currentCheck?.result ?? null;
  const canonicalPhone = checkResult?.status === "on_whatsapp" ? checkResult.canonicalPhone : null;

  // Só vale para o número digitado AGORA (a prévia usa o debounce mais curto).
  const canonicalForPreview = !contactId && checkTerm === debouncedTerm ? canonicalPhone : null;
  // Carteira por responsável: a prévia precisa do número escolhido para dizer se a conversa
  // existente é a DESTE número (com o módulo desligado o backend ignora o argumento).
  const previewChannelArg = channel ? { channelConfigId: channel._id } : {};
  const preview = useQuery(
    api.startConversation.previewStartConversation,
    open && (contactId || phoneMode)
      ? contactId
        ? { organizationId, contactId, ...previewChannelArg }
        : canonicalForPreview
          ? { organizationId, phone: canonicalForPreview, phoneIsCanonical: true, ...previewChannelArg }
          : { organizationId, phone: debouncedTerm, ...previewChannelArg }
      : "skip"
  );
  const previewPhoneValid = !!preview?.phoneValid;

  useEffect(() => {
    if (!checkKey || !channel) return;
    if (numberCheck?.key === checkKey) return; // já checado (ou em curso) para este destino
    if (!previewPhoneValid) return; // formato inválido: a prévia já mostra o erro
    const seq = ++checkSeq.current;
    setNumberCheck({ key: checkKey, result: null, loading: true });
    checkWhatsappNumber({
      organizationId,
      channelConfigId: channel._id,
      ...(contactId ? { contactId } : { phone: checkTerm }),
    })
      .then((result) => {
        if (seq !== checkSeq.current) return;
        setNumberCheck({ key: checkKey, result: result as NumberCheckResult, loading: false });
      })
      .catch(() => {
        // Erro de formato/permissão: a prévia e o envio mostram a mensagem.
        if (seq !== checkSeq.current) return;
        setNumberCheck({ key: checkKey, result: null, loading: false });
      });
  }, [checkKey, channel, contactId, checkTerm, organizationId, previewPhoneValid, numberCheck?.key, checkWhatsappNumber]);

  const searchResults = useQuery(
    api.contacts.searchContacts,
    open && searchMode ? { organizationId, searchText: debouncedTerm, limit: 8 } : "skip"
  );

  const needsPipeline = !!preview && preview.phoneValid && !preview.lead;
  const boards = useQuery(api.boards.getBoards, open && needsPipeline ? { organizationId } : "skip");
  // Contato existente que não é cliente e o envio vai criar um lead: avisa (não bloqueia) e oferece "Virar lead".
  // `previewStartConversation` não traz o tipo; lê do contato.
  const previewContactId = (preview?.contact?.id ?? null) as Id<"contacts"> | null;
  const previewContactDoc = useQuery(
    api.contacts.getContactWithLeads,
    open && needsPipeline && previewContactId ? { contactId: previewContactId } : "skip"
  );
  const previewRelation = asContactRelation(previewContactDoc?.relation);
  const { can } = usePermissions(organizationId);
  const relationChange = useContactRelationChange();
  const [turningLead, setTurningLead] = useState(false);
  const handleTurnLead = async () => {
    if (!previewContactId) return;
    setTurningLead(true);
    try {
      await relationChange.turnLead({ contactId: previewContactId }, preview?.contact?.name, previewRelation);
    } finally {
      setTurningLead(false);
    }
  };
  const effectiveBoardId = boardId ?? preview?.defaultBoard?.id ?? null;
  const stages = useQuery(
    api.boards.getStages,
    open && needsPipeline && effectiveBoardId ? { boardId: effectiveBoardId } : "skip"
  );

  // Canal: um só → escolhido; se a conversa já existe por um número desta
  // lista, ele vem pré-selecionado (trocar de número é decisão consciente).
  useEffect(() => {
    if (!channels || channelId) return;
    const existing = preview?.conversation?.channelConfigId;
    if (existing && channels.some((c) => c._id === existing)) {
      setChannelId(existing);
    } else if (channels.length === 1) {
      setChannelId(channels[0]._id);
    }
  }, [channels, channelId, preview?.conversation?.channelConfigId]);

  // O aceite vale para ESTE número — trocar o destino zera.
  useEffect(() => {
    setOptOutAck(false);
    setForceOptOut(false);
    setError(null);
  }, [contactId, debouncedTerm]);

  const optedOut = !!preview?.optedOut || forceOptOut;

  // Dica de idioma pelo DDI (só sugestão: aparece escrita e pode ser trocada).
  const contactPreferredLanguage: string | undefined = (preview?.contact as { preferredLanguage?: string } | null | undefined)
    ?.preferredLanguage;
  const dialHint = languageHintFromDialCode(preview?.phone ?? undefined);
  const languageSuggestion = contactPreferredLanguage ?? dialHint;
  const suggestionForeign =
    !!languageSuggestion && !sameLanguage(languageSuggestion, translationSettings.teamLanguage);
  useEffect(() => {
    if (languageTouched) return;
    setLanguage(suggestionForeign && languageSuggestion ? languageSuggestion : "");
  }, [languageSuggestion, suggestionForeign, languageTouched]);
  const chosenLanguage =
    translationSettings.moduleEnabled && language && !sameLanguage(language, translationSettings.teamLanguage)
      ? language
      : null;
  const existingConversation = preview?.conversation ?? null;

  const resolvedStage = useMemo(() => {
    if (!needsPipeline) return null;
    const list = (stages ?? []) as Array<{ _id: Id<"stages">; name: string }>;
    const chosen = stageId ? list.find((s) => s._id === stageId) : undefined;
    if (chosen) return { id: chosen._id, name: chosen.name };
    if (list[0]) return { id: list[0]._id, name: list[0].name };
    const fallback = !boardId ? preview?.defaultBoard?.stages[0] : undefined;
    return fallback ? { id: fallback.id, name: fallback.name } : null;
  }, [needsPipeline, stages, stageId, boardId, preview?.defaultBoard]);
  const boardName =
    ((boards ?? []) as Array<{ _id: string; name: string }>).find((b) => b._id === effectiveBoardId)?.name ??
    preview?.defaultBoard?.name ??
    null;

  // Textos do preview prontos para as frases traduzíveis (Trans aceita só nomes simples).
  const contactLabel = preview?.contact?.name || tr`Sem nome`;
  const phoneDisplay = preview?.phoneDisplay;
  const funilEtapa = `${boardName ?? "—"} › ${resolvedStage?.name ?? "—"}`;
  const idiomaSugerido = languageSuggestion ? languageDisplayName(languageSuggestion, { lower: true }) : "";
  const blockers: string[] = [];
  if (preview && !preview.phoneValid && preview.phoneError) blockers.push(preview.phoneError);
  if (preview && !preview.contact && !preview.canCreateContact) blockers.push(tr`Você não tem permissão para criar contatos`);
  if (needsPipeline && !preview?.canCreateLead) blockers.push(tr`Você não tem permissão para criar leads`);
  if (needsPipeline && preview && !preview.defaultBoard) blockers.push(tr`Nenhum funil ativo — crie um funil antes`);

  const notOnWhatsapp = checkResult?.status === "not_on_whatsapp";
  const canSubmit =
    !!preview &&
    preview.phoneValid &&
    !!channel &&
    !notOnWhatsapp &&
    blockers.length === 0 &&
    (!optedOut || optOutAck) &&
    !submitting;

  const submitLabel = existingConversation
    ? content.trim() && !isMeta
      ? tr`Enviar e abrir conversa`
      : tr`Abrir conversa`
    : content.trim() && !isMeta
      ? tr`Enviar e abrir`
      : tr`Iniciar conversa`;

  const handleSubmit = async () => {
    if (!canSubmit || !preview || !channel) return;
    setSubmitting(true);
    setError(null);
    try {
      // Com idioma escolhido, a 1ª mensagem sai pelo envio normal (que traduz)
      // depois de fixar o idioma; com opt-out ela segue no caminho de sempre.
      const translateFirst = !!chosenLanguage && !isMeta && !!content.trim() && !optedOut;
      const res = await startConversation({
        organizationId,
        channelConfigId: channel._id,
        // O número digitado: a action confere no WhatsApp e grava o canônico.
        ...(contactId ? { contactId } : { phone: debouncedTerm }),
        ...(!preview.contact && firstName.trim() ? { firstName: firstName.trim() } : {}),
        ...(!preview.contact && lastName.trim() ? { lastName: lastName.trim() } : {}),
        ...(needsPipeline && effectiveBoardId ? { boardId: effectiveBoardId } : {}),
        ...(needsPipeline && resolvedStage ? { stageId: resolvedStage.id } : {}),
        ...(!isMeta && content.trim() && !translateFirst ? { content: content.trim() } : {}),
        ...(optedOut && optOutAck ? { optOutAck: true } : {}),
      });
      let sentTranslated = false;
      if (chosenLanguage) {
        try {
          await setConversationLanguage({ conversationId: res.conversationId, lang: chosenLanguage, mode: "manual" });
          if (translateFirst) {
            await sendMessage({ conversationId: res.conversationId, content: content.trim(), contentType: "text" });
            sentTranslated = true;
          }
        } catch (e) {
          toast.error(mutationErrorMessage(e, tr`Conversa aberta, mas não foi possível definir o idioma.`));
        }
      }
      track("conversation_started");
      const telefoneNovo = res.phoneChanged ? formatPhoneForDisplay(res.canonicalPhone) : "";
      toast.success(
        res.createdConversation
          ? tr`Conversa iniciada`
          : res.messageId || sentTranslated
            ? tr`Mensagem enviada`
            : tr`Conversa aberta`,
        res.phoneChanged ? { description: tr`Número do contato atualizado para ${telefoneNovo}` } : undefined
      );
      onStarted(res.conversationId);
    } catch (e) {
      const msg = mutationErrorMessage(e, tr`Não foi possível iniciar a conversa`);
      if (msg.startsWith(OPT_OUT_ERROR_PREFIX)) {
        setForceOptOut(true);
        setError(null);
      } else if (msg === NOT_ON_WHATSAPP_ERROR && checkKey) {
        // O servidor checou e o número não existe: vira a linha vermelha inline.
        setNumberCheck({ key: checkKey, result: { status: "not_on_whatsapp", phone: debouncedTerm }, loading: false });
        setError(null);
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const pickContact = (id: Id<"contacts">) => {
    setContactId(id);
    setTerm("");
  };

  const clearContact = () => {
    setContactId(null);
    setTerm("");
    setChannelId(null);
  };

  return (
    <Modal open={open} onClose={onClose} title={tr`Nova conversa`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        {/* 1. Para quem */}
        <div>
          <span className={sectionLabel}><Trans>Para quem</Trans></span>
          {contactId ? (
            <div className="flex items-center gap-3 p-2.5 rounded-lg bg-surface-raised border border-border">
              <Avatar name={preview?.contact?.name || "?"} size="sm" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-text-primary truncate">
                  {preview === undefined ? <Trans>Carregando…</Trans> : preview.contact?.name || <Trans>Sem nome</Trans>}
                </p>
                <p className="text-xs text-text-muted truncate">
                  {preview?.contact?.phone ?? preview?.phoneError ?? ""}
                </p>
              </div>
              <button
                type="button"
                onClick={clearContact}
                className="shrink-0 h-11 px-3 rounded-full text-sm text-brand-500 hover:bg-brand-500/10 transition-colors"
              >
                <Trans>Trocar</Trans>
              </button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
                />
                <input
                  type="text"
                  inputMode="text"
                  autoFocus
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  placeholder={tr`Nome ou telefone (com DDD)`}
                  className={cn(fieldClass, "pl-9 pr-9")}
                  aria-label={tr`Nome ou telefone`}
                />
                {term && (
                  <button
                    type="button"
                    onClick={() => setTerm("")}
                    className="absolute right-1 top-1/2 -translate-y-1/2 h-9 w-9 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary"
                    aria-label={tr`Limpar`}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-xs text-text-muted">
                {defaultCountryName ? (
                  <Trans>Sem código do país, assumimos +{defaultDial} ({defaultCountryName}). Para outro país, digite com +, ex.: +1 212 555 1234.</Trans>
                ) : (
                  <Trans>Sem código do país, assumimos +{defaultDial}. Para outro país, digite com +, ex.: +1 212 555 1234.</Trans>
                )}
              </p>

              {searchMode && (
                <div className="mt-2 max-h-56 overflow-y-auto -mx-1 px-1">
                  {searchResults === undefined ? (
                    <div className="flex justify-center py-4">
                      <Spinner size="sm" />
                    </div>
                  ) : searchResults.length === 0 ? (
                    <p className="text-sm text-text-muted py-3 text-center">
                      <Trans>Nenhum contato encontrado. Digite o telefone para um contato novo.</Trans>
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-0.5">
                      {(searchResults as any[]).map((c) => {
                        const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || tr`Sem nome`;
                        const raw = c.whatsappNumber ?? c.phone;
                        return (
                          <li key={c._id}>
                            <button
                              type="button"
                              onClick={() => pickContact(c._id)}
                              className="w-full min-h-11 flex items-center gap-3 px-2.5 py-2 rounded-lg text-left hover:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-500"
                            >
                              <Avatar name={name} size="sm" />
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-text-primary truncate">{name}</p>
                                <p className="text-xs text-text-muted truncate">
                                  {raw ? formatPhoneForDisplay(raw) : tr`sem telefone`}
                                </p>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              {phoneMode && (
                <div className="mt-2 rounded-lg border border-border bg-surface-raised p-3 space-y-2.5">
                  {preview === undefined ? (
                    <div className="flex items-center gap-2 text-sm text-text-muted">
                      <Loader2 size={14} className="animate-spin" /> <Trans>Verificando número…</Trans>
                    </div>
                  ) : !preview.phoneValid ? (
                    <p className="text-sm text-semantic-error">{preview.phoneError}</p>
                  ) : preview.contact ? (
                    <div className="flex items-center gap-2 text-sm">
                      <UserRound size={15} className="text-brand-400 shrink-0" />
                      <span className="text-text-secondary">
                        <Trans>Já é o contato <strong className="text-text-primary">{contactLabel}</strong> <span className="text-text-muted">({phoneDisplay})</span></Trans>
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 text-sm">
                        <Phone size={15} className="text-brand-400 shrink-0" />
                        <span className="text-text-secondary">
                          <Trans>Novo contato: <strong className="text-text-primary">{phoneDisplay}</strong></Trans>
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={firstName}
                          onChange={(e) => setFirstName(e.target.value)}
                          placeholder={tr`Nome (opcional)`}
                          className={fieldClass}
                          aria-label={tr`Nome do contato`}
                          autoComplete="off"
                        />
                        <input
                          type="text"
                          value={lastName}
                          onChange={(e) => setLastName(e.target.value)}
                          placeholder={tr`Sobrenome`}
                          className={fieldClass}
                          aria-label={tr`Sobrenome do contato`}
                          autoComplete="off"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
          {needsPipeline && previewContactId && (
            <OffBusinessLeadWarning
              relation={previewRelation}
              canEdit={can("contacts", "edit")}
              onTurnLead={() => void handleTurnLead()}
              busy={turningLead}
              className="mt-2"
            />
          )}
          {checkKey && previewPhoneValid && (
            <NumberCheckLine
              loading={!!currentCheck?.loading || (!currentCheck && checkKey !== null)}
              result={checkResult}
              forContact={!!contactId}
            />
          )}
          {isMeta && previewPhoneValid && (
            <p className="mt-1.5 text-xs text-text-muted"><Trans>Número oficial: não dá para verificar antes de enviar.</Trans></p>
          )}
        </div>

        {/* 2. Canal */}
        <div>
          <span className={sectionLabel}><Trans>Enviar pelo número</Trans></span>
          {channels === undefined ? (
            <Spinner size="sm" />
          ) : channels.length === 0 ? (
            <p className="text-sm text-text-muted"><Trans>Nenhum número de WhatsApp ativo nesta organização.</Trans></p>
          ) : (
            <div role="radiogroup" aria-label={tr`Número de WhatsApp`} className="flex flex-col gap-1.5">
              {channels.map((c) => {
                const selected = c._id === channelId;
                return (
                  <button
                    key={c._id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setChannelId(c._id)}
                    className={cn(
                      "w-full min-h-11 flex items-center gap-3 px-3 py-2 rounded-lg border text-left transition-colors",
                      selected
                        ? "border-brand-500 bg-brand-500/10"
                        : "border-border bg-surface-raised hover:border-border-strong"
                    )}
                  >
                    <span
                      className={cn(
                        "h-4 w-4 shrink-0 rounded-full border-2 flex items-center justify-center",
                        selected ? "border-brand-500" : "border-border-strong"
                      )}
                      aria-hidden="true"
                    >
                      {selected && <span className="h-2 w-2 rounded-full bg-brand-500" />}
                    </span>
                    {c.provider === "meta" ? (
                      <ShieldCheck size={16} className="shrink-0 text-semantic-info" />
                    ) : (
                      <Smartphone size={16} className="shrink-0 text-text-muted" />
                    )}
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium text-text-primary truncate">{c.displayName}</span>
                      <span className="block text-xs text-text-muted truncate">
                        {c.phoneDisplay ?? ""}
                        {c.phoneDisplay ? " · " : ""}
                        {/* eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface) */}
                        {c.provider === "meta" ? <Trans>API oficial</Trans> : "WhatsApp Web"}
                      </span>
                    </span>
                    {!c.connected && (
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-semantic-warning/10 px-2 py-0.5 text-caption font-medium text-semantic-warning">
                        <AlertTriangle size={11} /> <Trans>Desconectado</Trans>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {channel && !channel.connected && (
            <p className="mt-1.5 text-xs text-semantic-warning">
              <Trans>Este número está desconectado: a conversa abre, mas a mensagem só sai quando ele reconectar.</Trans>
            </p>
          )}
          {channel && existingConversation?.channelConfigId && existingConversation.channelConfigId !== channel._id && (
            <p className="mt-1.5 text-xs text-text-muted">
              <Trans>A conversa existente passará a sair por este número.</Trans>
            </p>
          )}
        </div>

        {/* 3. Lead */}
        {preview && preview.phoneValid && (
          <div className="text-sm">
            {existingConversation ? (
              <p className="flex items-start gap-2 rounded-lg bg-brand-500/10 border border-brand-500/20 px-3 py-2 text-text-secondary">
                <MessageSquarePlus size={15} className="mt-0.5 shrink-0 text-brand-400" />
                <span>
                  {/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições) */}
                  Já existe conversa com este número
                  {existingConversation.archived ? " (arquivada — será reaberta)" : ""}.
                  {preview.lead && (
                    <>
                      {" "}Lead «{preview.lead.title}»
                      {preview.lead.boardName ? ` (${preview.lead.boardName} › ${preview.lead.stageName ?? "—"})` : ""}.
                    </>
                  )}
                  {/* eslint-enable lingui/no-unlocalized-strings */}
                </span>
              </p>
            ) : preview.lead ? (
              <p className="text-text-secondary">
                {/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições) */}
                Vai para o lead <strong className="text-text-primary">«{preview.lead.title}»</strong>
                {preview.lead.boardName && (
                  <span className="text-text-muted">
                    {" "}({preview.lead.boardName} › {preview.lead.stageName ?? "—"})
                  </span>
                )}
                {preview.lead.archived && <span className="text-semantic-warning"> · lead arquivado</span>}
                {/* eslint-enable lingui/no-unlocalized-strings */}
              </p>
            ) : preview.defaultBoard ? (
              <div className="rounded-lg border border-border">
                <button
                  type="button"
                  onClick={() => setPipelineOpen((o) => !o)}
                  aria-expanded={pipelineOpen}
                  className="w-full min-h-11 flex items-center gap-2 px-3 py-2 text-left"
                >
                  <span className="flex-1 min-w-0">
                    <span className="block text-text-secondary">
                      <Trans>Funil e etapa: <strong className="text-text-primary">{funilEtapa}</strong></Trans>
                    </span>
                    <span className="block text-xs text-text-muted">
                      <Trans>Um lead novo será criado e atribuído a você</Trans>
                    </span>
                  </span>
                  <ChevronDown
                    size={16}
                    className={cn("shrink-0 text-text-muted transition-transform", pipelineOpen && "rotate-180")}
                  />
                </button>
                {pipelineOpen && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 px-3 pb-3">
                    <select
                      value={effectiveBoardId ?? ""}
                      onChange={(e) => {
                        setBoardId(e.target.value as Id<"boards">);
                        setStageId(null);
                      }}
                      className={fieldClass}
                      aria-label={tr`Funil`}
                    >
                      {((boards ?? []) as Array<{ _id: Id<"boards">; name: string }>).map((b) => (
                        <option key={b._id} value={b._id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={resolvedStage?.id ?? ""}
                      onChange={(e) => setStageId(e.target.value as Id<"stages">)}
                      className={fieldClass}
                      aria-label={tr`Etapa`}
                      disabled={stages === undefined}
                    >
                      {((stages ?? []) as Array<{ _id: Id<"stages">; name: string }>).map((s) => (
                        <option key={s._id} value={s._id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* 3b. Idioma (tradução automática) */}
        {translationSettings.moduleEnabled && channel && preview?.phoneValid && !isMeta && (
          <div>
            <Select
              label={tr`Idioma da conversa (opcional)`}
              value={language}
              onValueChange={(v) => {
                setLanguage(v);
                setLanguageTouched(true);
              }}
              options={[
                { value: "", label: tr`Detectar pela resposta do lead` },
                ...languageSelectOptions().filter((o) => !sameLanguage(o.value, translationSettings.teamLanguage)),
              ]}
            />
            {suggestionForeign && languageSuggestion && (
              <p className="mt-1.5 text-xs text-text-muted">
                {contactPreferredLanguage ? (
                  <Trans>Sugerido: {idiomaSugerido}, pelo contato. A primeira mensagem sai traduzida.</Trans>
                ) : (
                  <Trans>Sugerido: {idiomaSugerido}, pelo número. A primeira mensagem sai traduzida.</Trans>
                )}
              </p>
            )}
          </div>
        )}

        {/* 4. Mensagem */}
        {channel && preview?.phoneValid && (
          isMeta ? (
            <p className="text-xs text-text-muted rounded-lg bg-surface-raised border border-border px-3 py-2">
              <Trans>Canal oficial: a conversa será aberta, mas a primeira mensagem precisa ser um template — envie pelo
              campo de mensagem da conversa.</Trans>
            </p>
          ) : (
            <div>
              <label htmlFor="new-conv-message" className={sectionLabel}>
                <Trans>Primeira mensagem (opcional)</Trans>
              </label>
              <textarea
                id="new-conv-message"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={3}
                maxLength={4096}
                // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                placeholder="Olá! Aqui é da equipe…"
                className={cn(fieldClass, "h-auto py-2.5 resize-none")}
              />
            </div>
          )
        )}

        {/* 5. Opt-out */}
        {optedOut && preview?.phoneValid && (
          <div className="rounded-lg border border-semantic-warning/30 bg-semantic-warning/10 p-3 space-y-2">
            <p className="flex items-start gap-2 text-sm text-semantic-warning">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <Trans>Este número pediu para não receber mensagens. Enviar mesmo assim é responsabilidade da equipe.</Trans>
            </p>
            <Checkbox
              id="new-conv-optout-ack"
              checked={optOutAck}
              onChange={(e) => setOptOutAck(e.target.checked)}
              label={tr`Entendo e quero continuar`}
            />
          </div>
        )}

        {blockers.length > 0 && (
          <ul className="text-sm text-semantic-error space-y-0.5">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
        {error && <p className="text-sm text-semantic-error">{error}</p>}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onClose} className="h-11 sm:h-10">
            <Trans>Cancelar</Trans>
          </Button>
          <Button type="submit" disabled={!canSubmit} className="h-11 sm:h-10">
            {submitting ? <Loader2 size={16} className="animate-spin" /> : <MessageSquarePlus size={16} />}
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Linha de status da checagem do número no WhatsApp (bridge). */
function NumberCheckLine({
  loading,
  result,
  forContact,
}: {
  loading: boolean;
  result: NumberCheckResult | null;
  forContact: boolean;
}) {
  if (loading) {
    return (
      <p className="mt-1.5 flex items-center gap-1.5 text-xs text-text-muted" role="status">
        <Loader2 size={12} className="animate-spin" /> <Trans>Verificando no WhatsApp…</Trans>
      </p>
    );
  }
  if (!result) return null;
  if (result.status === "on_whatsapp") {
    return (
      <p className="mt-1.5 flex items-start gap-1.5 text-xs text-semantic-success" role="status">
        <CheckCircle2 size={13} className="mt-px shrink-0" />
        <span>
          {/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições) */}
          Tem WhatsApp
          {result.changed && (
            <>
              {forContact ? " — número atualizado para " : " — registrado como "}
              <strong className="font-semibold">{result.phoneDisplay}</strong>
              {isBrWithoutNinth(result.canonicalPhone) ? " (sem o 9)" : ""}
            </>
          )}
          {/* eslint-enable lingui/no-unlocalized-strings */}
          {result.ambiguous && (
            <span className="text-text-muted">
              {" "}
              {result.changed ? (
                <Trans>— o WhatsApp aceitou as duas grafias (com e sem o 9); usando a que já é contato aqui</Trans>
              ) : (
                <Trans>— o WhatsApp aceitou as duas grafias (com e sem o 9); usando a digitada</Trans>
              )}
            </span>
          )}
        </span>
      </p>
    );
  }
  if (result.status === "not_on_whatsapp") {
    return (
      <p className="mt-1.5 flex items-start gap-1.5 text-xs text-semantic-error" role="alert">
        <X size={13} className="mt-px shrink-0" />
        {NOT_ON_WHATSAPP_ERROR}
      </p>
    );
  }
  if (result.reason === "meta") {
    return <p className="mt-1.5 text-xs text-text-muted"><Trans>Número oficial: não dá para verificar antes de enviar.</Trans></p>;
  }
  return (
    <p className="mt-1.5 flex items-start gap-1.5 text-xs text-semantic-warning" role="status">
      <AlertTriangle size={13} className="mt-px shrink-0" />
      <Trans>Não foi possível verificar agora — a conversa será criada sem confirmação</Trans>
    </p>
  );
}
