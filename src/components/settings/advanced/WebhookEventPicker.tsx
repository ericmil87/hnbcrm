import { Checkbox } from "@/components/ui/Checkbox";
import {
  WEBHOOK_EVENT_AREAS,
  WEBHOOK_EVENTS,
  WEBHOOK_WILDCARD,
  unknownSubscribedEvents,
  type WebhookEventArea,
  type WebhookEventDef,
} from "../../../../convex/lib/webhookEvents";

const AREAS = Object.keys(WEBHOOK_EVENT_AREAS) as WebhookEventArea[];

/**
 * Seletor de eventos do webhook, lido do catálogo único (`convex/lib/webhookEvents.ts`). Nomes que a inscrição já tinha
 * e que não existem no catálogo aparecem marcados e continuam salvos até alguém desmarcar.
 */
export function WebhookEventPicker({ value, onChange }: { value: string[]; onChange: (events: string[]) => void }) {
  const selected = new Set(value);
  const all = selected.has(WEBHOOK_WILDCARD);
  const unknown = unknownSubscribedEvents(value);

  const toggle = (name: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(name);
    else next.delete(name);
    onChange([...next]);
  };
  const toggleArea = (area: WebhookEventArea, on: boolean) => {
    const next = new Set(selected);
    for (const e of WEBHOOK_EVENTS) if (e.area === area) (on ? next.add(e.name) : next.delete(e.name));
    onChange([...next]);
  };

  return (
    <div className="space-y-3">
      <span className="block text-sm font-medium text-text-primary">Eventos</span>
      <Checkbox
        label="Todos os eventos (*)"
        description="Inclui os eventos que forem criados depois."
        checked={all}
        onChange={(e) => toggle(WEBHOOK_WILDCARD, e.target.checked)}
      />
      {unknown.length > 0 && (
        <div className="rounded-lg border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-secondary">
          <p className="mb-2">Estes nomes não existem e nunca disparam. Desmarque para remover:</p>
          <div className="flex flex-col gap-1.5">
            {unknown.map((name) => (
              <Checkbox key={name} id={`wh-unknown-${name}`} label={<code className="font-mono text-xs">{name}</code>} checked onChange={() => toggle(name, false)} />
            ))}
          </div>
        </div>
      )}
      {!all && (
        <div className="max-h-80 space-y-3 overflow-y-auto rounded-lg border border-border p-3">
          {AREAS.map((area) => {
            const events = WEBHOOK_EVENTS.filter((e) => e.area === area);
            if (events.length === 0) return null;
            const allInArea = events.every((e) => selected.has(e.name));
            return (
              <fieldset key={area} className="space-y-1.5">
                <legend className="flex w-full items-center justify-between text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {WEBHOOK_EVENT_AREAS[area].label}
                  <button
                    type="button"
                    className="text-xs font-medium normal-case tracking-normal text-brand-500 hover:text-brand-400"
                    onClick={() => toggleArea(area, !allInArea)}
                  >
                    {allInArea ? "Desmarcar todos" : "Marcar todos"}
                  </button>
                </legend>
                {events.map((event) => {
                  const def = event as WebhookEventDef;
                  return (
                    <Checkbox
                      key={def.name}
                      id={`wh-event-${def.name}`}
                      label={<code className="font-mono text-xs">{def.name}</code>}
                      description={def.description}
                      checked={selected.has(def.name)}
                      onChange={(e) => toggle(def.name, e.target.checked)}
                    />
                  );
                })}
              </fieldset>
            );
          })}
        </div>
      )}
    </div>
  );
}
