import { useCallback, useRef, useState, type RefObject } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { AiInstructionPopover } from "@/components/inbox/AiDraftCard";
import { ContactRelationSheet, RelationSheetRow } from "@/components/contacts/ContactRelationSheet";
import { IgnoreChatDialog } from "@/components/privateContacts/IgnoreChatDialog";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { PRIVATE_CONTACTS_COPY } from "@/lib/privateContactsUi";
import { useContactRelationChange } from "@/components/contacts/useContactRelationChange";
import { useNeedsRelationGuard } from "@/components/contacts/useNeedsRelationGuard";
import { mutationErrorMessage } from "@/lib/errors";
import type { ContactRelation, RelationSheetMode } from "@/lib/contactRelationUi";
import { track } from "@/lib/analytics";

interface UseConversationAiControlsArgs {
  conversationId: Id<"conversations">;
  contactName: string;
  relation: ContactRelation | undefined;
  /** `contacts:edit`: o diálogo `needs_relation` oferece "Virar lead". */
  canEditContact: boolean;
  /**
   * "Tirar do CRM" (módulo Contatos fora do CRM): `available` = módulo ligado, WhatsApp 1 a 1 e `inbox:reply`
   * (`canOfferIgnore`). Sem ele nem a linha da folha nem o item do ⋮ existem. `onDone`: a conversa some, volta à lista.
   */
  ignore?: { organizationId: Id<"organizations">; available: boolean; onDone?: () => void };
}

export type ConversationAiControls = ReturnType<typeof useConversationAiControls>;

/**
 * Ações da IA e do tipo de contato de uma conversa, compartilhadas pelo botão
 * da IA (`AiControlMenu`) e pelo menu ⋮ (`ConversationActionsMenu`): assumir,
 * devolver à IA e pedir sugestão (com instrução opcional), "Virar lead" e a
 * folha "Quem é <Nome>?". `overlays` deve ser renderizado uma vez por quem
 * chama (popovers de instrução, folha de tipos e o diálogo `needs_relation`).
 */
export function useConversationAiControls({
  conversationId,
  contactName,
  relation,
  canEditContact,
  ignore,
}: UseConversationAiControlsArgs) {
  const assume = useMutation(api.conversations.assumeConversation);
  const requestDraft = useMutation(api.attendant.requestAiDraft);
  const returnToAi = useMutation(api.attendant.returnToAi);
  const relationChange = useContactRelationChange();
  const guard = useNeedsRelationGuard(canEditContact);

  const fallbackAnchor = useRef<HTMLElement | null>(null);
  const [instruction, setInstruction] = useState<{ kind: "return" | "ask"; anchor: RefObject<HTMLElement | null> } | null>(
    null
  );
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [sheetMode, setSheetMode] = useState<{ open: boolean; mode: RelationSheetMode }>({ open: false, mode: "change" });

  const handleAssume = () => {
    toast.promise(assume({ conversationId }), {
      loading: "Assumindo…",
      success: "Conversa assumida. IA pausada",
      error: (e) => mutationErrorMessage(e, "Não foi possível assumir a conversa. Tente de novo."),
    });
  };

  const submitReturn = (text?: string) => {
    setInstruction(null);
    return guard
      .run(
        { conversationId, name: contactName, confirmLabel: "Virar lead e devolver à IA" },
        () => returnToAi({ conversationId, ...(text ? { instruction: text } : {}) }),
        {
          loading: "Devolvendo…",
          success: "Conversa devolvida à IA",
          error: "Não foi possível devolver à IA. Tente de novo.",
        }
      )
      .then((ok) => {
        if (ok) track("conversation_returned_to_ai", { with_instruction: !!text });
        return ok;
      });
  };

  const submitAsk = (text?: string) => {
    setInstruction(null);
    void guard
      .run(
        { conversationId, name: contactName, confirmLabel: "Virar lead e pedir sugestão" },
        () => requestDraft({ conversationId, ...(text ? { instruction: text } : {}) }),
        {
          loading: "Pedindo à IA…",
          success: "Pedido enviado. A IA vai propor uma resposta",
          error: "Não foi possível pedir a sugestão. Tente de novo.",
        }
      )
      .then((ok) => {
        if (ok) track("ai_draft_requested");
      });
  };

  const turnLead = () => void relationChange.turnLead({ conversationId }, contactName, relation);
  const selectRelation = (next: ContactRelation) => void relationChange.apply({ conversationId }, next, contactName, relation);

  /** "Não é cliente…" (e o deep link `marcar`) abrem em `notCustomer`; "Trocar tipo…"/⋮ em `change`. */
  const openRelationSheet = useCallback((mode: RelationSheetMode) => setSheetMode({ open: true, mode }), []);

  const overlays = (
    <>
      <AiInstructionPopover
        open={instruction?.kind === "return"}
        anchor={instruction?.anchor ?? fallbackAnchor}
        title="Devolver a conversa à IA"
        placeholder='Instrução para a IA (opcional): responda o que ela precisa — ex. "o Pix é financeiro@empresa.com e o valor é R$ 150" — ou peça uma ação: "faça follow-up amanhã"'
        submitLabel="Devolver"
        onSubmit={submitReturn}
        onClose={() => setInstruction(null)}
      />
      <AiInstructionPopover
        open={instruction?.kind === "ask"}
        anchor={instruction?.anchor ?? fallbackAnchor}
        title="Pedir uma sugestão de resposta"
        placeholder="Instrução para a IA (opcional): ex. responda a última dúvida e proponha uma call"
        submitLabel="Pedir"
        onSubmit={submitAsk}
        onClose={() => setInstruction(null)}
      />
      <ContactRelationSheet
        open={sheetMode.open}
        onClose={() => setSheetMode((s) => ({ ...s, open: false }))}
        name={contactName}
        current={relation}
        mode={sheetMode.mode}
        onSelect={selectRelation}
        extraRow={
          ignore?.available ? (
            <RelationSheetRow
              icon={OutOfCrmIcon}
              label={PRIVATE_CONTACTS_COPY.action}
              phrase={PRIVATE_CONTACTS_COPY.rowPhrase}
              tone="danger"
              onClick={() => {
                setSheetMode((s) => ({ ...s, open: false }));
                setIgnoreOpen(true);
              }}
            />
          ) : undefined
        }
      />
      {ignore?.available && (
        <IgnoreChatDialog
          organizationId={ignore.organizationId}
          target={ignoreOpen ? { conversationId } : null}
          name={contactName}
          onClose={() => setIgnoreOpen(false)}
          onDone={ignore.onDone}
        />
      )}
      {guard.dialog}
    </>
  );

  return {
    assume: handleAssume,
    /** Abre "Devolver a conversa à IA" ancorado em `anchor` (botão da IA ou ⋮). */
    openReturn: (anchor: RefObject<HTMLElement | null>) => setInstruction({ kind: "return", anchor }),
    openAsk: (anchor: RefObject<HTMLElement | null>) => setInstruction({ kind: "ask", anchor }),
    /** Devolve à IA sem instrução (ex.: "É uma pessoa — devolver para a IA"). */
    returnNow: () => submitReturn(),
    turnLead,
    openRelationSheet,
    /** "Tirar do CRM…" do ⋮: abre a confirmação direto (ausente sem o módulo ou fora de WhatsApp 1 a 1). */
    openIgnore: ignore?.available ? () => setIgnoreOpen(true) : undefined,
    overlays,
  };
}
