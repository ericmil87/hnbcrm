import { useEffect, useRef, useState } from "react";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useAction } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { toast } from "sonner";
import { AlertTriangle, AudioLines, Send, SlidersHorizontal, Type } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { AudioPlayer } from "@/components/inbox/AudioPlayer";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import { simulatedVoiceView, simulatorTransportArg, type SimulatedVoice } from "@/lib/voiceTest";
import { AttendantChatView } from "./AttendantChatView";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  SIM_GROUP,
  SIM_KINDS,
  SIM_TRANSPORT_OPTIONS,
  type SimKind,
  type SimTransport,
  type SimTurn,
} from "./attendantSimulatorTypes";

type SimSchedState = FunctionArgs<typeof api.attendant.simulateAttendant>["schedState"];

// ── Chat simulado do Atendente IA (sandbox: não toca o WhatsApp nem os dados do CRM) ──

export interface AttendantSimulatorViewProps {
  variant: "inline" | "modal";
  transcript: SimTurn[];
  busy: boolean;
  input: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  suggestions?: string[];
  /** Clique numa pergunta sugerida: envia na hora. */
  onSuggestion: (text: string) => void;
  onAdjustPersona?: () => void;
  kind?: SimKind;
  onKindChange?: (kind: SimKind) => void;
  groupMode?: boolean;
  onGroupModeChange?: (value: boolean) => void;
  senderName?: string;
  onSenderNameChange?: (value: string) => void;
  metaEnabled?: boolean;
  transport?: SimTransport;
  onTransportChange?: (value: SimTransport) => void;
  /** Teste da resposta em áudio: as respostas também saem com a voz configurada. */
  voiceMode?: boolean;
  onVoiceModeChange?: (value: boolean) => void;
}

/** Bloco da voz dentro da bolha da IA (áudio gerado ou por que iria em texto). */
export function SimulatedVoiceBlock({ voice }: { voice: SimulatedVoice }) {
  const view = simulatedVoiceView(voice);
  const Icon = view.tone === "audio" ? AudioLines : view.tone === "text" ? Type : AlertTriangle;
  return (
    <div className="mt-2 space-y-1.5 border-t border-ai-500/30 pt-2" data-testid="sim-voice">
      <p
        className={cn(
          "flex items-center gap-1.5 text-caption font-medium",
          view.tone === "error" ? "text-semantic-warning" : "text-text-secondary",
        )}
      >
        <Icon size={13} aria-hidden="true" />
        {view.title}
      </p>
      {voice.mode === "audio" && <AudioPlayer src={voice.url} isVoiceNote className="max-w-full" />}
      {view.detail && <p className="text-caption text-text-muted">{view.detail}</p>}
      {voice.mode === "audio" && voice.textAfter && (
        <div className="rounded-field bg-surface-raised/60 px-2 py-1.5">
          <p className="text-caption font-medium text-text-muted"><Trans>Por escrito logo depois do áudio:</Trans></p>
          <p className="whitespace-pre-wrap text-xs text-text-primary">{voice.textAfter}</p>
        </div>
      )}
      {view.warning && <p className="text-caption text-semantic-warning">{view.warning}</p>}
    </div>
  );
}

/** Parte apresentacional do simulador (sem Convex). */
export function AttendantSimulatorView({
  variant,
  transcript,
  busy,
  input,
  onInputChange,
  onSend,
  suggestions,
  onSuggestion,
  onAdjustPersona,
  kind = "text",
  onKindChange,
  groupMode = false,
  onGroupModeChange,
  senderName = "",
  onSenderNameChange,
  metaEnabled = false,
  transport = "meta",
  onTransportChange,
  voiceMode = false,
  onVoiceModeChange,
}: AttendantSimulatorViewProps) {
  const advanced = variant === "modal";
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript.length, busy]);
  const plainTextChannel = transport === "instagram" || transport === "messenger";

  return (
    <div className="space-y-3">
      <p className="text-xs text-text-muted">
        {advanced
          ? <Trans>Sandbox: nada aqui toca o WhatsApp nem altera dados do CRM. Escreva como se fosse o cliente. Os três botões ao lado do campo trocam o tipo de mensagem: nota de voz (o texto vira a transcrição), imagem (o texto vira a descrição que a leitura de imagens produziria) e arquivo (só o nome chega à IA, como acontece com um PDF de verdade).</Trans>
          : <Trans>Teste sem risco: nada aqui chega a um cliente de verdade nem altera seus dados. Escreva como se fosse o cliente.</Trans>}
      </p>

      {advanced && onGroupModeChange && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken p-2.5">
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-text-primary">
            <input
              type="checkbox"
              checked={groupMode}
              onChange={(e) => onGroupModeChange(e.target.checked)}
              className="h-4 w-4 accent-brand-600"
            />
            <Trans>Simular dentro de um grupo</Trans>
          </label>
          {groupMode && (
            <>
              <input
                value={senderName}
                onChange={(e) => onSenderNameChange?.(e.target.value)}
                placeholder={tr`Quem está falando`}
                aria-label={tr`Nome do membro que está falando`}
                className="w-40 rounded-field border border-border-strong bg-surface-raised px-2.5 py-1.5 text-xs text-text-primary focus:border-brand-500 focus:outline-none"
              />
              <span className="text-caption text-text-muted">
                <Trans>Usa as regras da sala: sem dado de outro cliente, sem confirmar pagamento, assunto
                individual vai para o privado.</Trans>
              </span>
            </>
          )}
        </div>
      )}

      {advanced && onVoiceModeChange && (
        <div className="space-y-1 rounded-lg bg-surface-sunken p-2.5">
          <Checkbox
            id="sim-voice-mode"
            label={tr`Ouvir as respostas em áudio`}
            checked={voiceMode}
            onChange={(e) => onVoiceModeChange(e.target.checked)}
            containerClassName="min-h-11 items-center text-xs text-text-primary"
          />
          {voiceMode && (
            <p className="text-caption text-text-muted">
              <Trans>Usa a voz e o aviso de Responder em áudio, com as mesmas regras do atendimento: a IA só responde em
              áudio quando o cliente manda áudio (use o botão do microfone), e valores, links, Pix, endereços e
              telefones vão por escrito. Mostra o que ela mandaria respondendo sozinha, no WhatsApp por QR code.</Trans>
            </p>
          )}
        </div>
      )}

      {advanced && metaEnabled && onTransportChange && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="sim-transport" className="text-xs text-text-muted">
            <Trans>Canal simulado</Trans>
          </label>
          <Select
            className="w-auto"
            id="sim-transport"
            value={transport}
            onValueChange={(v) => onTransportChange(v as SimTransport)}
            options={SIM_TRANSPORT_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
          />
          {plainTextChannel && (
            <span className="text-caption text-text-muted">
              <Trans>Neste canal a resposta sai em texto puro, sem a formatação do WhatsApp (negrito,
              itálico, listas com marcadores).</Trans>
            </span>
          )}
        </div>
      )}

      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label={tr`Conversa simulada`}
        className={cn(
          "space-y-2 overflow-y-auto rounded-lg bg-surface-sunken p-3",
          variant === "inline" ? "h-72 supports-[height:100dvh]:h-[min(18rem,45dvh)]" : "h-72",
        )}
      >
        {transcript.length === 0 && (
          // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
          <p className="py-8 text-center text-sm text-text-muted">Ex.: "Oi, queria saber os preços"</p>
        )}
        {transcript.map((m, i) => (
          <div key={i} className={cn("flex", m.role === "customer" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm",
                m.role === "customer"
                  ? "bg-brand-600 text-white"
                  : "border border-ai-500/30 bg-ai-600/20 text-text-primary",
              )}
            >
              {(() => {
                const meta = SIM_KINDS.find((k) => m[k.kind]);
                if (!meta) return null;
                return (
                  <span className="mb-1 flex items-center gap-1 text-caption opacity-80">
                    <meta.Icon size={11} /> {meta.label}
                  </span>
                );
              })()}
              {m.content}
              {m.voice && <SimulatedVoiceBlock voice={m.voice} />}
              {m.actions && m.actions.length > 0 && (
                <div className="mt-2 border-t border-ai-500/30 pt-2">
                  <p className="mb-1 text-caption font-medium text-text-muted"><Trans>A IA faria:</Trans></p>
                  {m.actions.map((a, j) => (
                    <p key={j} className="text-xs text-ai-300">
                      {/* O backend manda rótulo humano com os VALORES; o formato legado name(args) cai no nome limpo. */}
                      ⚙ {a.includes("(") && a.endsWith(")") ? a.split("(")[0] : a}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex justify-start">
            <div className="flex items-center gap-2 rounded-xl bg-ai-600/10 px-3 py-2 text-xs text-text-muted">
              <Spinner size="sm" />
              <span><Trans>Pensando…</Trans></span>
            </div>
          </div>
        )}
      </div>

      {suggestions && suggestions.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-text-muted"><Trans>Pergunte algo que um cliente perguntaria</Trans></p>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <Button
                key={s}
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => onSuggestion(s)}
                className="h-auto min-h-8 whitespace-normal py-1.5 text-left"
              >
                {s}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="flex gap-2">
        {advanced &&
          onKindChange &&
          SIM_KINDS.map(({ kind: k, Icon, hint }) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              aria-label={hint}
              onClick={() => onKindChange(kind === k ? "text" : k)}
              className={cn(
                "rounded-field border px-3 transition-colors coarse:min-h-11 coarse:min-w-11",
                kind === k
                  ? "border-brand-600 bg-brand-600 text-white"
                  : "border-border-strong bg-surface-raised text-text-muted hover:text-text-primary",
              )}
            >
              <Icon size={15} />
            </button>
          ))}
        <input
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSend();
          }}
          aria-label={tr`Mensagem do cliente`}
          placeholder={SIM_KINDS.find((k) => k.kind === kind)?.placeholder ?? tr`Mensagem do cliente...`}
          className="min-w-0 flex-1 rounded-field border border-border-strong bg-surface-raised px-3.5 py-2.5 text-sm text-text-primary focus:border-brand-500 focus:outline-none coarse:min-h-11"
        />
        <Button iconOnly aria-label={tr`Enviar mensagem`} onClick={onSend} disabled={busy || !input.trim()}>
          <Send size={15} />
        </Button>
      </div>

      {onAdjustPersona && (
        <Button variant="ghost" size="sm" onClick={onAdjustPersona}>
          <SlidersHorizontal size={14} />
          <Trans>Ajustar jeito de atender</Trans>
        </Button>
      )}
    </div>
  );
}

interface AttendantSimulatorBaseProps {
  organizationId: Id<"organizations">;
  agentMemberId: Id<"teamMembers">;
  /** Perguntas prontas (3 por segmento, de `segmentTemplate(key).simulatorPrompts`). */
  suggestions?: string[];
  onAdjustPersona?: () => void;
  /** Dispara uma vez, na primeira resposta da IA. */
  onFirstReply?: () => void;
  /** Org com Meta oficial: libera a troca de canal simulado (só `modal`). */
  metaEnabled?: boolean;
  /** Abre já testando a resposta em áudio (nota de voz como padrão, WhatsApp por QR code). */
  voiceMode?: boolean;
}

/**
 * `chat` (opcional, aditivo): teste com cara de WhatsApp ocupando a altura do pai (tela dedicada da
 * conversa `/comecar`). Erros aparecem na conversa (não em toast) e há "Recomeçar teste".
 * `inline` e `modal` seguem exatamente como antes.
 */
export type AttendantSimulatorProps = AttendantSimulatorBaseProps &
  (
    | { variant: "inline"; onClose?: undefined }
    | { variant: "modal"; onClose: () => void }
    | {
        variant: "chat";
        onClose?: undefined;
        /** Nome do atendente no cabeçalho e nas respostas. */
        attendantName: string;
        /** Sair do teste. */
        onExit: () => void;
        exitLabel?: string;
        /** Ação principal depois do teste ("Está bom, conectar o WhatsApp"). */
        primaryAction?: { label: string; onClick: () => void };
      }
  );

export function AttendantSimulator(props: AttendantSimulatorProps) {
  const {
    organizationId,
    agentMemberId,
    suggestions,
    variant,
    onAdjustPersona,
    onFirstReply,
    onClose,
    metaEnabled = false,
    voiceMode: initialVoiceMode = false,
  } = props;
  const simulate = useAction(api.attendant.simulateAttendant);
  const [transcript, setTranscript] = useState<SimTurn[]>([]);
  // Ofertas da agenda que a simulação deixou: o servidor não guarda nada, então voltam na próxima fala (senão nenhuma reserva simulada conclui).
  const schedState = useRef<SimSchedState>(undefined);
  const restart = () => {
    setTranscript([]);
    schedState.current = undefined;
  };
  const [input, setInput] = useState("");
  const [voiceMode, setVoiceMode] = useState(initialVoiceMode);
  const [kind, setKind] = useState<SimKind>(initialVoiceMode ? "audio" : "text");
  const [groupMode, setGroupMode] = useState(false);
  const [senderName, setSenderName] = useState("Eric");
  const [busy, setBusy] = useState(false);
  const [transport, setTransport] = useState<SimTransport>(initialVoiceMode ? "bridge" : "meta");
  const [chatError, setChatError] = useState<string | null>(null);
  const firstReplyFired = useRef(false);
  // `chat`: o erro fica na conversa; os demais seguem com o toast de sempre.
  const showError = (message: string) => (variant === "chat" ? setChatError(message) : toast.error(message));

  const send = async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || busy) return;
    if (override === undefined) setInput("");
    const next: SimTurn[] = [
      ...transcript,
      {
        role: "customer",
        content: text,
        audio: kind === "audio",
        image: kind === "image",
        file: kind === "file",
        ...(groupMode && senderName.trim() ? { senderName: senderName.trim() } : {}),
      },
    ];
    setTranscript(next);
    setChatError(null);
    setBusy(true);
    try {
      const result = await simulate({
        organizationId,
        agentMemberId,
        transcript: next.map(({ role, content, audio, image, file, senderName: from }) => ({
          role,
          content,
          audio,
          image,
          file,
          senderName: from,
        })),
        ...(groupMode ? { group: SIM_GROUP } : schedState.current ? { schedState: schedState.current } : {}),
        ...(() => {
          const transportArg = simulatorTransportArg({ voiceOn: voiceMode, metaEnabled, transport });
          return transportArg ? { transport: transportArg } : {};
        })(),
        ...(voiceMode
          ? {
              voice: true,
              // Produção fala o aviso só no primeiro áudio de cada conversa.
              voiceNoticeSpoken: transcript.some((t) => t.voice?.mode === "audio" && t.voice.noticeIncluded),
            }
          : {}),
      });
      if (result.error) {
        showError(result.error);
      } else if (result.reply) {
        schedState.current = "schedState" in result ? result.schedState : undefined;
        setTranscript((prev) => [
          ...prev,
          { role: "agent", content: result.reply!, actions: result.actions, ...(result.voice ? { voice: result.voice } : {}) },
        ]);
        if (!firstReplyFired.current) {
          firstReplyFired.current = true;
          onFirstReply?.();
        }
      }
    } catch (e) {
      showError(e instanceof Error ? e.message : tr`Não foi possível simular.`);
    } finally {
      setBusy(false);
    }
  };

  if (props.variant === "chat") {
    return (
      <AttendantChatView
        attendantName={props.attendantName}
        transcript={transcript}
        busy={busy}
        input={input}
        onInputChange={setInput}
        onSend={() => void send()}
        suggestions={suggestions}
        onSuggestion={(s) => void send(s)}
        onReset={() => {
          restart();
          setChatError(null);
          setInput("");
        }}
        onExit={props.onExit}
        exitLabel={props.exitLabel}
        primaryAction={props.primaryAction}
        error={chatError}
      />
    );
  }

  const view = (
    <AttendantSimulatorView
      variant={variant === "modal" ? "modal" : "inline"}
      transcript={transcript}
      busy={busy}
      input={input}
      onInputChange={setInput}
      onSend={() => void send()}
      suggestions={suggestions}
      onSuggestion={(s) => void send(s)}
      onAdjustPersona={onAdjustPersona}
      kind={kind}
      onKindChange={setKind}
      groupMode={groupMode}
      onGroupModeChange={(v) => {
        setGroupMode(v);
        restart();
      }}
      senderName={senderName}
      onSenderNameChange={setSenderName}
      metaEnabled={metaEnabled}
      transport={transport}
      onTransportChange={(v) => {
        setTransport(v);
        restart();
      }}
      voiceMode={voiceMode}
      onVoiceModeChange={(v) => {
        setVoiceMode(v);
        // Voz só sai quando o cliente manda áudio, no WhatsApp por QR code: já deixa assim.
        if (v) {
          setKind("audio");
          setTransport("bridge");
        }
      }}
    />
  );

  if (variant === "modal") {
    return (
      <Modal
        open
        onClose={onClose}
        title={
          groupMode
            ? tr`Simulador — testar num grupo`
            : voiceMode
              ? tr`Simulador — testar conversa com voz`
              : tr`Simulador — testar o Atendente IA`
        }
      >
        {view}
      </Modal>
    );
  }
  return <div className="rounded-card border border-border bg-surface-raised p-4">{view}</div>;
}
