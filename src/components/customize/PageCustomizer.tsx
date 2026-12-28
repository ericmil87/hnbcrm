/**
 * O modo Personalizar de uma página (Painel ou Relatórios), na própria tela. Tudo muda num rascunho; o servidor
 * só é chamado em Salvar e em Restaurar padrão. Ver docs/architecture/dashboard.md, "Modo Personalizar".
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { useBlocker } from "react-router";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LayoutTemplate, Plus, RotateCcw } from "lucide-react";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardSlot } from "@/components/cards/CardGrid";
import { getCardComponent, type CardProps } from "@/components/cards/registry";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageHeader } from "@/components/ui/PageHeader";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { mutationErrorMessage } from "@/lib/errors";
import {
  addCard,
  applyTemplate,
  cardIdentity,
  copyLayout,
  galleryGroups,
  keepIrreplaceable,
  moveStep,
  moveTo,
  pageFull,
  sameLayout,
  setHidden,
  setSize,
  templateChoices,
  templateInUse,
  type DashboardSurface,
  type GalleryCard,
  type LayoutItem,
  type TemplateChoice,
} from "@/lib/layoutDraft";
import { cn } from "@/lib/utils";
import { api } from "../../../convex/_generated/api";
import { isWidgetId, MAX_CARDS_PER_PAGE, type CardConfig, type TemplateRole, type TemplateSegment, type WidgetId } from "../../../convex/lib/widgetCatalog";
import { CardGallery } from "./CardGallery";
import { EditGrid } from "./EditGrid";
import { TemplatePicker } from "./TemplatePicker";
import { useLayoutQuery, type LayoutPage } from "./useLayoutQuery";

/** Para quem se salva. No Painel o padrão da conta é um por papel; em Relatórios (`team`), um só. */
export type CustomizeTarget = "mine" | "team" | TemplateRole;

export interface PageCustomizerProps {
  surface: DashboardSurface;
  /** A página como `get` a entrega agora (assinada: pode mudar durante a edição). */
  page: LayoutPage;
  pageTitle: string;
  canSeeTeam: boolean;
  /** `mine` primeiro; os demais só para quem o servidor deixa salvar. */
  targets: readonly CustomizeTarget[];
  /** O que os cartões à vista já usam: período, filtros e palavras. */
  card: Omit<CardProps, "widgetId" | "size" | "config">;
  /** `cardIdentity` dos cartões que já estavam na tela: só eles são montados, para nada novo ser lido. */
  live: ReadonlySet<string>;
  /** O cartão se aplica à conta e a quem vê (ou não) a equipe? Os outros ficam no rascunho sem aparecer. */
  applies: (item: LayoutItem, canSeeTeam: boolean) => boolean;
  /** Pode entrar pela galeria? `forAccount` = no padrão de outras pessoas, e não na página de quem edita. `undefined` = ainda conferindo o que a conta tem. */
  offers: ((widgetId: WidgetId, canSeeTeam: boolean, forAccount: boolean) => boolean) | undefined;
  /** O ramo da conta, para dizer qual modelo está em uso. */
  segment?: TemplateSegment;
  captionOf?: (item: LayoutItem) => string;
  onGalleryOpen?: () => void;
  onExit: () => void;
}

const NONE: ReadonlySet<string> = new Set();
/** Os cartões salvos num destino ou, sem nada salvo, os do modelo que vale para ele. */
const savedItems = (page: LayoutPage, target: CustomizeTarget): LayoutItem[] =>
  target === "mine" ? page.items : (page.orgItems ?? page.orgTemplateItems ?? page.templateItems);

/**
 * Cada destino parte do que está salvo nele: quem escolhe "Padrão da equipe" vê e edita o padrão da equipe, não a
 * própria página. O padrão do outro papel é lido só quando a pessoa o escolhe.
 */
export function PageCustomizer(props: PageCustomizerProps) {
  const { surface, page, canSeeTeam, targets, card } = props;
  const [target, setTarget] = useState<CustomizeTarget>("mine");
  const [live] = useState(props.live);
  const ownRole: TemplateRole = canSeeTeam ? "gestor" : "atendente";
  const otherRole = (target === "gestor" || target === "atendente") && target !== ownRole ? target : null;
  const other = useLayoutQuery(card.organizationId, surface, otherRole);

  const read = other instanceof Error ? null : other?.pages[0];
  // Uma falha passageira da leitura não desmonta a edição em curso.
  const [kept, setKept] = useState<{ role: TemplateRole; page: LayoutPage } | null>(null);
  if (otherRole && read && kept?.page !== read) setKept({ role: otherRole, page: read });

  if (!otherRole) return <Editor key="own" {...props} live={live} role={ownRole} ownRole={ownRole} target={target} onTargetChange={setTarget} />;
  const found = read ?? (kept?.role === otherRole ? kept.page : read);
  if (!found) {
    return (
      <div className="max-w-7xl space-y-4">
        <PageHeader title={t`Personalizar`} subtitle={props.pageTitle} />
        <TargetPicker targets={targets} value={target} onChange={setTarget} />
        {found === null ? (
          <p role="alert" className="text-sm text-text-muted">
            <Trans>Não foi possível carregar este padrão.</Trans>
          </p>
        ) : (
          <Skeleton variant="card" className="h-64" />
        )}
      </div>
    );
  }
  const items = savedItems(found, otherRole);
  return (
    <Editor key={otherRole} {...props} live={NONE} page={{ ...found, items }} canSeeTeam={otherRole === "gestor"} role={otherRole} ownRole={ownRole} target={target} onTargetChange={setTarget} />
  );
}

function TargetPicker({ targets, value, onChange }: { targets: readonly CustomizeTarget[]; value: CustomizeTarget; onChange: (target: CustomizeTarget) => void }) {
  if (targets.length < 2) return null;
  const label = (target: CustomizeTarget) => {
    if (target === "mine") return t`Só para mim`;
    if (target === "team") return t`Padrão da equipe`;
    return target === "gestor" ? t`Gestão` : t`Atendentes`;
  };
  return (
    <SegmentedControl
      ariaLabel={t`Para quem é esta página`}
      value={value}
      onValueChange={(v) => onChange(targets.find((target) => target === v) ?? value)}
      options={targets.map((target) => ({ value: target, label: label(target) }))}
    />
  );
}

function reachText(target: CustomizeTarget): string {
  if (target === "mine") return t`Só você vê estas mudanças.`;
  if (target === "team") return t`Vale para toda pessoa da conta que vê Relatórios e ainda não personalizou esta página. Quem já personalizou não perde nada.`;
  return target === "gestor"
    ? t`Vale para administradores e gerentes que ainda não personalizaram o próprio Painel. Quem já personalizou não perde nada.`
    : t`Vale para quem atende e vê só os próprios números, se ainda não personalizou o próprio Painel. Quem já personalizou não perde nada.`;
}

type EditorProps = PageCustomizerProps & {
  /** De qual papel são os cartões em edição. */
  role: TemplateRole;
  ownRole: TemplateRole;
  target: CustomizeTarget;
  onTargetChange: (target: CustomizeTarget) => void;
};

const UNDO_TOAST = "page-card-undo";

type Question = { kind: "discard"; go: () => void } | { kind: "save" } | { kind: "restore" };

function Editor({ surface, page, pageTitle, canSeeTeam, targets, card, live, applies, offers, segment, captionOf, onGalleryOpen, onExit, role, ownRole, target, onTargetChange }: EditorProps) {
  // A versão de que o rascunho partiu: `page` segue mudando se outra aba salvar.
  const [opened, setOpened] = useState(page);
  const [draft, setDraft] = useState<LayoutItem[]>(page.items);
  const [question, setQuestion] = useState<Question | null>(null);
  const [panel, setPanel] = useState<"gallery" | "templates" | null>(null);
  const [busy, setBusy] = useState<"save" | "restore" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const list = !useMediaQuery("(min-width: 768px)");
  const rootRef = useRef<HTMLDivElement>(null);

  const saveMine = useMutation(api.dashboardLayouts.saveMine);
  const saveOrgDefault = useMutation(api.dashboardLayouts.saveOrgDefault);
  const resetMine = useMutation(api.dashboardLayouts.resetMine);
  const resetOrgDefault = useMutation(api.dashboardLayouts.resetOrgDefault);

  const mine = target === "mine";
  const stampOf = (p: LayoutPage) => (mine ? p.updatedAt : p.orgUpdatedAt);
  const base = savedItems(opened, target);
  const edited = !sameLayout(draft, base);
  const outdated = busy === null && stampOf(page) !== stampOf(opened);
  const { labels, organizationId } = card;

  // Página própria não tem padrão: a pessoal não restaura nada, e a da conta só desfaz o ajuste pessoal.
  const hasDefault = mine ? page.kind !== "member" : page.kind === "builtin";
  const stored = stampOf(opened) !== undefined;

  // ── Sair com mudança ──
  const blocker = useBlocker(edited);
  const leaving = useRef(false);
  useEffect(() => {
    if (!edited) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edited]);
  const leave = (go: () => void) => (edited ? setQuestion({ kind: "discard", go }) : go());
  const blocked = blocker.state === "blocked";
  useEffect(() => {
    if (blocked) leaving.current = false;
  }, [blocked]);

  useEffect(() => rootRef.current?.focus({ preventScroll: true }), []);

  // No celular o aviso com "Desfazer" fica sobre os botões da confirmação, e fora daqui não desfaz nada.
  const asking = blocked || question !== null;
  useEffect(() => {
    if (asking) toast.dismiss(UNDO_TOAST);
  }, [asking]);
  useEffect(() => () => void toast.dismiss(UNDO_TOAST), []);

  const titleOf = (item: LayoutItem): string => {
    if (item.config?.title) return item.config.title;
    return isWidgetId(item.widgetId) ? cardCopy(item.widgetId, labels).title : item.widgetId;
  };
  const visible = (item: LayoutItem) => getCardComponent(item.widgetId) !== null && applies(item, canSeeTeam);
  const shown = draft.filter(visible);

  const change = (next: LayoutItem[], said: string) => {
    setDraft(next);
    setStatus(said);
    setError(null);
  };
  /** Troca a página inteira: o "Desfazer" do último cartão adicionado já não diz respeito a ela. */
  const replaceAll = (next: LayoutItem[]) => {
    toast.dismiss(UNDO_TOAST);
    change(next, t`Os cartões da página mudaram.`);
  };
  const nameOf = (key: string) => {
    const item = draft.find((i) => i.key === key);
    return item ? titleOf(item) : "";
  };
  const roomFor = (adding: boolean) => {
    const full = pageFull(draft, adding);
    const max = MAX_CARDS_PER_PAGE;
    if (full === "visible") toast.error(t`Esta página já tem ${max} cartões. Esconda algum para adicionar outro.`);
    if (full === "stored") toast.error(t`Esta página já guarda o máximo de cartões, contando os escondidos.`);
    return full === null;
  };

  const step = (key: string, by: 1 | -1) => {
    const next = moveStep(draft, shown, key, by);
    const name = nameOf(key);
    const place = shown.findIndex((i) => i.key === key) + 1 + by;
    const total = shown.length;
    change(next, t`${name}: posição ${place} de ${total}.`);
    requestAnimationFrame(() => rootRef.current?.querySelector(`[data-card="${CSS.escape(key)}"]`)?.scrollIntoView?.({ block: "nearest" }));
  };
  const hide = (key: string, hidden: boolean) => {
    if (!hidden && !roomFor(false)) return;
    const name = nameOf(key);
    change(setHidden(draft, key, hidden), hidden ? t`${name}: escondido.` : t`${name}: à mostra.`);
  };

  const add = ({ widgetId, key: existing }: GalleryCard) => {
    if (!roomFor(existing === undefined)) return;
    const name = cardCopy(widgetId, labels).title;
    if (existing !== undefined) {
      change(setHidden(draft, existing, false), "");
      toast.success(t`"${name}" voltou para a página`, { id: UNDO_TOAST, action: { label: t`Desfazer`, onClick: () => setDraft((d) => setHidden(d, existing, true)) } });
      return;
    }
    const added = addCard(draft, widgetId);
    change(added.items, "");
    toast.success(t`"${name}" entrou no fim da página`, { id: UNDO_TOAST, action: { label: t`Desfazer`, onClick: () => setDraft((d) => d.filter((i) => i.key !== added.key)) } });
  };

  const choices = templateChoices({ surface, pageKey: page.pageKey, role }, { own: segment, applies: visible });
  const inUse = templateInUse(choices, draft, visible);
  const pickTemplate = (choice: TemplateChoice) => {
    replaceAll(applyTemplate(draft, choice.items));
    setPanel(null);
  };

  const run = async (kind: "save" | "restore", call: () => Promise<unknown>, done: string) => {
    setBusy(kind);
    setError(null);
    try {
      await call();
    } catch (e) {
      setError(mutationErrorMessage(e, kind === "save" ? t`Não foi possível salvar a página.` : t`Não foi possível restaurar o padrão.`));
      setBusy(null);
      return;
    }
    toast.success(done);
    onExit();
  };
  const where = { organizationId, surface, ...(page.pageKey !== undefined ? { pageKey: page.pageKey } : {}) };
  const orgWhere = { ...where, ...(target === "gestor" || target === "atendente" ? { role: target } : {}) };
  const save = () => {
    // `base` pode ter ganho cartões em outra aba depois que o rascunho começou ("Manter a minha").
    const body = { items: keepIrreplaceable(draft, base), expectedUpdatedAt: stampOf(opened) ?? 0 };
    void run(
      "save",
      () => (mine ? saveMine({ ...where, ...body }) : saveOrgDefault({ ...orgWhere, ...body })),
      mine ? t`Página salva para você` : t`Página salva como padrão da equipe`
    );
  };
  const restore = () => {
    // Nada gravado: o padrão é a versão de que o rascunho partiu.
    if (!stored) return replaceAll(base);
    void run("restore", () => (mine ? resetMine(where) : resetOrgDefault(orgWhere)), t`Padrão restaurado`);
  };

  const openGallery = () => {
    if (busy !== null) return;
    onGalleryOpen?.();
    setPanel("gallery");
  };
  const renderCard = (item: LayoutItem): ReactNode => {
    const { widgetId, size, config } = item;
    if (!isWidgetId(widgetId)) return null;
    const Card = getCardComponent(widgetId);
    if (Card && !item.hidden && live.has(cardIdentity(item))) {
      const slot = <CardSlot {...card} Card={Card} widgetId={widgetId} size={size} config={config as (CardConfig & { title?: string }) | undefined} />;
      // As frases do dia não têm moldura: sem o respiro, encostariam na borda.
      return widgetId === "day_summary" || widgetId === "my_day_summary" ? <div className="p-4 md:p-5">{slot}</div> : slot;
    }
    return (
      <div className="flex min-h-28 flex-col justify-center p-4 md:p-5">
        <p className="break-words text-base font-semibold text-text-primary">{titleOf(item)}</p>
        <p className="mt-0.5 text-sm text-text-muted">{item.hidden ? t`Escondido` : mine ? t`Os números aparecem depois de salvar.` : t`Os números aparecem para quem usa este padrão.`}</p>
      </div>
    );
  };

  // O caminho para o que a pessoa montou para si virar o padrão.
  const fromMine = copyLayout(opened.items, base);
  const copyable = !mine && role === ownRole && opened.source === "member" && !sameLayout(fromMine, draft);
  const restorable = hasDefault && (stored || edited);
  return (
    <div ref={rootRef} tabIndex={-1} role="region" aria-label={t`Personalizar`} className="max-w-7xl space-y-4 outline-none">
      <PageHeader title={t`Personalizar`} subtitle={pageTitle} />
      <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top)+0.5rem)] z-20 space-y-2 rounded-card border border-border bg-surface-raised p-2 shadow-elevated md:top-[4.5rem]">
        <div className="flex items-center gap-2">
          {hasDefault && (
            <Button
              variant="ghost"
              className={cn("min-h-11 min-w-11 px-2 md:px-4", !restorable && "opacity-50")}
              aria-disabled={!restorable || undefined}
              aria-busy={busy === "restore" || undefined}
              onClick={() => restorable && busy === null && setQuestion({ kind: "restore" })}
            >
              {busy === "restore" ? <Spinner size="sm" /> : <RotateCcw size={18} aria-hidden="true" />}
              <span className="sr-only md:not-sr-only">
                <Trans>Restaurar padrão</Trans>
              </span>
            </Button>
          )}
          {!list && (
            <Button variant="ghost" className="min-h-11" onClick={openGallery}>
              <Plus size={18} aria-hidden="true" />
              <Trans>Adicionar cartão</Trans>
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" className="min-h-11" disabled={busy !== null} onClick={() => leave(onExit)}>
              <Trans>Cancelar</Trans>
            </Button>
            {/* `aria-disabled`: se o servidor recusar, o foco continua aqui para tentar de novo. */}
            <Button
              className={cn("min-h-11", (!edited || busy !== null) && "opacity-50")}
              aria-disabled={!edited || busy !== null || undefined}
              aria-busy={busy === "save" || undefined}
              onClick={() => edited && busy === null && (mine ? save() : setQuestion({ kind: "save" }))}
            >
              {busy === "save" && <Spinner size="sm" className="border-current border-t-transparent" />}
              <Trans>Salvar</Trans>
            </Button>
          </div>
        </div>
        {error && (
          <p role="alert" className="px-2 pb-1 text-sm text-semantic-error">
            {error}
          </p>
        )}
        {outdated && (
          <div role="status" className="flex flex-wrap items-center gap-x-3 px-2 text-sm text-text-secondary">
            <p>{mine ? t`Esta página mudou em outra aba.` : t`O padrão desta página mudou enquanto você editava.`}</p>
            <Button
              variant="ghost"
              className="min-h-11"
              onClick={() => {
                setOpened(page);
                replaceAll(savedItems(page, target));
              }}
            >
              <Trans>Ver a versão nova</Trans>
            </Button>
            <Button
              variant="ghost"
              className="min-h-11"
              onClick={() => {
                setOpened(page);
                setError(null);
              }}
            >
              <Trans>Manter a minha</Trans>
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <TargetPicker
          targets={targets}
          value={target}
          onChange={(next) => {
            if (busy !== null || next === target) return;
            const audience = next === "gestor" || next === "atendente" ? next : ownRole;
            leave(() => {
              if (audience === role) {
                setOpened(page);
                replaceAll(savedItems(page, next));
              }
              onTargetChange(next);
            });
          }}
        />
        <p className="max-w-2xl text-sm text-text-muted">{reachText(target)}</p>
        {copyable && (
          <Button variant="ghost" className="min-h-11" onClick={() => busy === null && leave(() => replaceAll(fromMine))}>
            <Trans>Copiar da minha página</Trans>
          </Button>
        )}
      </div>

      {shown.length === 0 && (
        <p className="text-sm text-text-muted">
          <Trans>Esta página ainda não tem cartões.</Trans>
        </p>
      )}
      <div inert={busy !== null}>
        <EditGrid
          items={shown}
          list={list}
          titleOf={titleOf}
          captionOf={list ? captionOf : undefined}
          renderCard={renderCard}
          onMove={(key, over) => change(moveTo(draft, key, over), "")}
          onStep={step}
          onHide={hide}
          onResize={(key, size) => change(setSize(draft, key, size), "")}
          addTile={
            <button
              type="button"
              onClick={openGallery}
              className="flex h-full min-h-28 w-full items-center justify-center gap-2 rounded-card border-2 border-dashed border-border-strong text-sm font-semibold text-brand-500 hover:bg-brand-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Plus size={18} aria-hidden="true" />
              <Trans>Adicionar cartão</Trans>
            </button>
          }
        />
      </div>
      {choices.length > 0 && (
        <Button variant="secondary" className="min-h-11 w-full md:w-auto" disabled={busy !== null} onClick={() => setPanel("templates")}>
          <LayoutTemplate size={18} aria-hidden="true" />
          <Trans>Usar outro modelo</Trans>
        </Button>
      )}
      {list && (
        <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom)+0.5rem)] z-10 rounded-full bg-surface-base">
          <Button size="lg" className="w-full shadow-elevated" onClick={openGallery}>
            <Plus size={18} aria-hidden="true" />
            <Trans>Adicionar cartão</Trans>
          </Button>
        </div>
      )}
      <p role="status" className="sr-only">
        {status}
      </p>

      <CardGallery
        open={panel === "gallery"}
        onClose={() => setPanel(null)}
        groups={offers && galleryGroups(draft, surface, (id) => getCardComponent(id) !== null && offers(id, canSeeTeam, !mine))}
        labels={labels}
        onAdd={add}
      />
      <TemplatePicker open={panel === "templates"} onClose={() => setPanel(null)} choices={choices} current={inUse} labels={labels} onPick={pickTemplate} />

      <ConfirmDialog
        open={blocked || question?.kind === "discard"}
        onClose={() => {
          setQuestion(null);
          // O diálogo também fecha depois de confirmar: aí a navegação já está solta e não pode voltar a travar.
          if (!leaving.current) blocker.reset?.();
        }}
        onConfirm={() => {
          if (blocker.state === "blocked") {
            leaving.current = true;
            blocker.proceed();
            // A navegação pode ser para esta mesma rota: sem isto a edição continuaria aberta.
            onExit();
          } else if (question?.kind === "discard") question.go();
        }}
        title={t`Descartar as mudanças desta página?`}
        description={t`O que você mudou e não salvou será perdido.`}
        confirmLabel={t`Descartar`}
        cancelLabel={t`Continuar editando`}
        variant="danger"
      />
      <ConfirmDialog
        open={question?.kind === "save"}
        onClose={() => setQuestion(null)}
        onConfirm={save}
        title={t`Salvar como padrão da equipe?`}
        description={reachText(target)}
        confirmLabel={t`Salvar padrão`}
      >
        {opened.orgUpdatedAt !== undefined && (
          <p className="text-sm text-text-secondary">
            <Trans>Substitui o padrão atual.</Trans>
          </p>
        )}
        {opened.source === "member" && role === ownRole && (
          <p className="text-sm text-text-secondary">
            <Trans>Você já personalizou a sua página: ela continua como está.</Trans>
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={question?.kind === "restore"}
        onClose={() => setQuestion(null)}
        onConfirm={restore}
        title={t`Restaurar o padrão?`}
        description={
          mine
            ? t`Os seus ajustes nesta página são apagados e ela volta ao padrão da equipe ou, se não houver, ao modelo do seu ramo.`
            : t`O padrão salvo pela conta é apagado. Quem ainda não personalizou volta a ver o modelo do seu ramo.`
        }
        confirmLabel={t`Restaurar`}
        variant="danger"
      />
    </div>
  );
}
