import { useState, type ReactNode } from "react";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Pencil, Trash2 } from "lucide-react";
import { SIZE_CLASS } from "@/components/cards/CardGrid";
import { loneMediumIndex } from "@/components/cards/layout";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { sizesOf, type LayoutItem } from "@/lib/layoutDraft";
import { cn } from "@/lib/utils";
import { CUSTOM_CARD_ID, type CardSize } from "../../../convex/lib/widgetCatalog";

export interface EditGridProps {
  /** Só os cartões que a tela desenha, na ordem do rascunho, escondidos inclusive. */
  items: readonly LayoutItem[];
  /** Celular: linhas compactas, sem gráfico. Senão, o cartão no lugar dele. */
  list: boolean;
  titleOf: (item: LayoutItem) => string;
  /** Uma linha sob o nome (no Painel do celular, a aba em que o cartão aparece). */
  captionOf?: (item: LayoutItem) => string;
  /** O cartão com os números, ou o que o substitui enquanto não foi salvo. */
  renderCard: (item: LayoutItem) => ReactNode;
  onMove: (key: string, overKey: string) => void;
  onStep: (key: string, step: 1 | -1) => void;
  onHide: (key: string, hidden: boolean) => void;
  onResize: (key: string, size: CardSize) => void;
  /** Reabre os 3 passos do cartão criado. Ausente = esta tela não os oferece. */
  onEditCard?: (key: string) => void;
  /** Tira de vez um cartão criado; os prontos só se escondem. */
  onRemoveCard: (key: string) => void;
  /** O espaço que sobra no fim da grade do computador. */
  addTile: ReactNode;
}

const STEP_OF: Record<string, 1 | -1 | undefined> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * Setas andam na ORDEM da página, uma posição por vez: por geometria, cartões de larguras diferentes fariam a
 * seta pular vizinhos. Os centros se alinham para a colisão por centro cair no cartão pedido.
 */
const orderCoordinates: KeyboardCoordinateGetter = (event, { context: { active, over, collisionRect, droppableRects } }) => {
  const step = STEP_OF[event.code];
  if (!step || !active || !collisionRect) return undefined;
  event.preventDefault();
  const order = (active.data.current?.sortable as { items: UniqueIdentifier[] } | undefined)?.items ?? [];
  const next = order[order.indexOf(over?.id ?? active.id) + step];
  const rect = next === undefined ? undefined : droppableRects.get(next);
  if (!rect) return undefined;
  return { x: rect.left + (rect.width - collisionRect.width) / 2, y: rect.top + (rect.height - collisionRect.height) / 2 };
};

const collision: CollisionDetection = (args) => {
  const under = args.pointerCoordinates ? pointerWithin(args) : [];
  return under.length > 0 ? under : closestCenter(args);
};

/** Nada se desloca durante o arrasto: os cartões têm tamanhos diferentes, e a marca mostra onde ele entra. */
const stayPut = () => null;

export function EditGrid(props: EditGridProps) {
  const { items, list, titleOf, onMove, addTile } = props;
  const [dragged, setDragged] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: orderCoordinates })
  );
  const total = items.length;
  const nameOf = (id: UniqueIdentifier) => {
    const item = items.find((i) => i.key === id);
    return item ? titleOf(item) : "";
  };
  const placeOf = (id: UniqueIdentifier) => items.findIndex((i) => i.key === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const name = nameOf(active.id);
      const place = placeOf(active.id);
      return t`${name}: movendo a partir da posição ${place} de ${total}.`;
    },
    onDragOver: ({ active, over }) => {
      const name = nameOf(active.id);
      const place = over ? placeOf(over.id) : 0;
      return place > 0 ? t`${name}: posição ${place} de ${total}.` : t`${name}: fora da página.`;
    },
    onDragEnd: ({ active, over }) => {
      const name = nameOf(active.id);
      const place = placeOf(over?.id ?? active.id);
      return t`${name}: ficou na posição ${place} de ${total}.`;
    },
    onDragCancel: ({ active }) => {
      const name = nameOf(active.id);
      const place = placeOf(active.id);
      return t`Movimento cancelado. ${name} continua na posição ${place} de ${total}.`;
    },
  };
  const lone = loneMediumIndex(items.map((i) => i.size)) !== null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: t`Para mover o cartão, aperte espaço. Use as setas para escolher a posição, espaço para soltar e Esc para cancelar.`,
        },
      }}
      onDragStart={({ active }) => setDragged(String(active.id))}
      onDragCancel={() => setDragged(null)}
      onDragEnd={({ active, over }) => {
        setDragged(null);
        if (over && over.id !== active.id) onMove(String(active.id), String(over.id));
      }}
    >
      <SortableContext items={items.map((i) => i.key)} strategy={stayPut}>
        <ul aria-label={t`Cartões da página`} className={list ? "flex flex-col gap-2" : "grid grid-cols-4 gap-4"}>
          {items.map((item, index) => (
            <EditItem key={item.key} {...props} item={item} index={index} />
          ))}
          {!list && <li className={lone ? "col-span-2" : "col-span-4"}>{addTile}</li>}
        </ul>
      </SortableContext>
      <DragOverlay dropAnimation={null} style={{ width: "auto", height: "auto" }}>
        {dragged !== null && (
          <div className="flex w-fit max-w-xs items-center gap-2 rounded-card border border-brand-500 bg-surface-overlay px-3 py-2.5 text-sm font-semibold text-text-primary shadow-elevated">
            <GripVertical size={18} className="shrink-0 text-text-muted" aria-hidden="true" />
            {nameOf(dragged)}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function sizeName(size: CardSize): string {
  if (size === "P") return t`Pequeno`;
  return size === "M" ? t`Médio` : t`Grande`;
}
function sizeLetter(size: CardSize): string {
  if (size === "P") return t({ message: "P", context: "tamanho do cartão: pequeno" });
  return size === "M" ? t({ message: "M", context: "tamanho do cartão: médio" }) : t({ message: "G", context: "tamanho do cartão: grande" });
}

type EditItemProps = EditGridProps & { item: LayoutItem; index: number };

function EditItem({ item, index, items, list, titleOf, captionOf, renderCard, onStep, onHide, onResize, onEditCard, onRemoveCard }: EditItemProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging, isOver, activeIndex } = useSortable({
    id: item.key,
    attributes: { roleDescription: t`cartão que pode ser movido` },
  });
  const [sizing, setSizing] = useState(false);
  const title = titleOf(item);
  const caption = captionOf?.(item);
  const sizes = sizesOf(item);
  const created = item.widgetId === CUSTOM_CARD_ID;
  const current = sizeName(item.size);

  const handle = (
    <button
      ref={setActivatorNodeRef}
      type="button"
      {...attributes}
      {...listeners}
      aria-label={t`Arrastar ${title}`}
      className="flex h-11 w-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-field text-text-muted hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 active:cursor-grabbing"
    >
      <GripVertical size={18} aria-hidden="true" />
    </button>
  );
  // `aria-disabled` em vez de `disabled`: na ponta da lista o botão não perde o foco de quem está movendo.
  const arrow = (step: 1 | -1) => {
    const blocked = items[index + step] === undefined;
    return (
      <Button
        variant="ghost"
        iconOnly
        className={cn("min-h-11 min-w-11 text-text-secondary", blocked && "opacity-40")}
        aria-label={step < 0 ? t`Subir ${title}` : t`Descer ${title}`}
        aria-disabled={blocked || undefined}
        onClick={() => !blocked && onStep(item.key, step)}
      >
        {step < 0 ? <ArrowUp size={18} aria-hidden="true" /> : <ArrowDown size={18} aria-hidden="true" />}
      </Button>
    );
  };
  const visibility = (
    <span className="flex h-11 items-center px-1.5">
      <Switch hideLabel label={t`Mostrar ${title}`} checked={!item.hidden} onCheckedChange={(on) => onHide(item.key, !on)} />
    </span>
  );
  const sizePicker = (
    <SegmentedControl
      ariaLabel={t`Tamanho de ${title}`}
      value={item.size}
      onValueChange={(v) => onResize(item.key, v as CardSize)}
      iconOnly={!list}
      options={sizes.map((size) => ({ value: size, label: sizeName(size), icon: list ? undefined : <span aria-hidden="true">{sizeLetter(size)}</span> }))}
    />
  );
  const ownActions = created && (
    <div className="flex items-center">
      {onEditCard && (
        <Button variant="ghost" iconOnly className="min-h-11 min-w-11 text-text-secondary" aria-label={t`Editar ${title}`} onClick={() => onEditCard(item.key)}>
          <Pencil size={18} aria-hidden="true" />
        </Button>
      )}
      <Button variant="ghost" iconOnly className="min-h-11 min-w-11 text-text-secondary" aria-label={t`Excluir ${title}`} onClick={() => onRemoveCard(item.key)}>
        <Trash2 size={18} aria-hidden="true" />
      </Button>
    </div>
  );
  const target = isOver && activeIndex !== index;
  const after = target && activeIndex < index;
  const frame = cn(
    "relative min-w-0 rounded-card border border-border bg-surface-raised",
    isDragging && "opacity-40",
    target && "border-brand-500",
    target &&
      "before:pointer-events-none before:absolute before:z-10 before:rounded-full before:bg-brand-500 before:content-['']",
    target && (list ? "before:inset-x-0 before:h-1" : "before:inset-y-0 before:w-1"),
    target && (list ? (after ? "before:-bottom-2" : "before:-top-2") : after ? "before:-right-2.5" : "before:-left-2.5")
  );

  if (list) {
    const name = <span className={cn("block break-words text-sm font-semibold", item.hidden ? "text-text-muted" : "text-text-primary")}>{title}</span>;
    const detail = caption && <span className="block text-xs text-text-muted">{caption}</span>;
    return (
      <li ref={setNodeRef} data-card={item.key} className={frame}>
        {/* No celular não há alça: quem move são as setas. */}
        <div className="flex min-h-[52px] items-center pl-3">
          {sizes.length > 1 || created ? (
            <button
              type="button"
              aria-expanded={sizing}
              onClick={() => setSizing((open) => !open)}
              className="min-h-11 min-w-0 flex-1 rounded-field py-1.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
            >
              {name}
              {detail}
              <span className="flex items-center gap-1 text-xs text-text-muted">
                <span className="sr-only">
                  <Trans>Tamanho:</Trans>{" "}
                </span>
                {current}
                <ChevronDown size={14} className={cn(sizing && "rotate-180")} aria-hidden="true" />
              </span>
            </button>
          ) : (
            <div className="min-w-0 flex-1 py-1.5">
              {name}
              {detail}
            </div>
          )}
          {arrow(-1)}
          {arrow(1)}
          {visibility}
        </div>
        {sizing && (
          <div className="flex items-center justify-between gap-2 px-3 pb-3">
            {ownActions}
            <div className="ml-auto">{sizePicker}</div>
          </div>
        )}
      </li>
    );
  }
  return (
    <li ref={setNodeRef} data-card={item.key} data-size={item.size} className={cn(frame, "flex flex-col", SIZE_CLASS[item.size])}>
      <div className="flex flex-wrap items-center gap-y-1 rounded-t-card border-b border-border-subtle bg-surface-sunken px-1 py-1">
        {handle}
        {sizes.length > 1 && sizePicker}
        {ownActions}
        <div className="ml-auto flex items-center">
          {/* No cartão P não cabem: ali quem move é a alça (arrasto, ou espaço e setas do teclado). */}
          {item.size !== "P" && arrow(-1)}
          {item.size !== "P" && arrow(1)}
          {visibility}
        </div>
      </div>
      {/* `inert`: o número continua à vista, mas nenhum link do cartão leva para fora no meio da edição. */}
      <div inert className={cn("min-w-0 flex-1 [&>div>section]:border-0 [&>section]:rounded-t-none [&>section]:border-0", item.hidden && "opacity-60")}>
        {renderCard(item)}
      </div>
    </li>
  );
}
