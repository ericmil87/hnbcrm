// "Uso por funcionalidade" (painel /admin): avaliador PURO dos fatos de uma org. Os fatos são
// lidos por `platformFeatureUsage.ts` (só índices, `take` limitado, medidores já existentes);
// aqui só se decide "em uso", volume e último uso. Catálogo: `lib/platformFeatureCatalog.ts`.
import { FEATURES } from "./platformFeatureCatalog";

/** Teto das contagens (`take(cap + 1)`) em tabelas de documentos PEQUENOS. Tabelas de documentos grandes só têm existência (`Exists`). */
export const LIGHT_CAP = 25;

/** Contagem limitada: `n` é no máximo o teto; `capped` = havia mais ("n+"). */
export interface Counted {
  n: number;
  capped: boolean;
  /** Criação/uso do mais recente, quando a leitura já o traz de graça. */
  lastAt?: number | null;
}

/** Só existência (tabelas de documentos grandes: `first()`, sem volume). `lastAt` = criação do mais recente. */
export interface Exists {
  exists: boolean;
  lastAt?: number | null;
}

export const counted = (rows: number, cap: number, lastAt?: number | null): Counted => ({
  n: Math.min(rows, cap),
  capped: rows > cap,
  ...(lastAt !== undefined ? { lastAt } : {}),
});

export interface OrgFeatureFacts {
  aiActive: boolean;
  attendantActive: boolean;
  visionOn: boolean;
  voiceReplyOn: boolean;
  groupAgentOn: boolean;
  modules: { scheduling: boolean; translation: boolean; memberScope: boolean; units: boolean; departments: boolean; attribution: boolean; central: boolean; catalog: boolean };
  whatsappConnected: Counted;
  whatsappBridgeConnected: Counted;
  whatsappMetaConnected: Counted;
  instagramConnected: Counted;
  messengerConnected: Counted;
  attendants: { total: number; autopilot: number; suggest: number; classify: number };
  humans: Counted;
  lastAttendantRunAt: number | null;
  lastVisionRunAt: number | null;
  lastCopilotRunAt: number | null;
  aiAttendancesMonth: number;
  /** Mês UTC anterior (o dia 1 ainda não tem medidor do mês novo). */
  aiAttendancesPrevMonth: number;
  campaignSendsMonth: number;
  campaignSendsPrevMonth: number;
  latestCampaignAt: number | null;
  followUpsDone: Counted;
  followUpsPending: boolean;
  monitoredGroups: Exists;
  activeGroupPosts: Exists;
  appointments: Exists;
  aiAppointmentAt: number | null;
  /** `resolveSchedSettings(doc).ai.book` (padrão "propose"). */
  aiBookingMode: "off" | "propose" | "auto";
  tasks: Exists;
  projects: Exists;
  formsPublished: Exists;
  lastFormSubmissionAt: number | null;
  lastImportAt: number | null;
  apiKeysActive: Counted;
  apiLastUsedAt: number | null;
  webhooksActive: Counted;
  webhookLastAt: number | null;
  telegramLinked: Counted;
  pushDevices: Counted;
}

export interface FeatureResult {
  key: string;
  inUse: boolean;
  volume?: number;
  capped?: boolean;
  lastUsedAt?: number;
}

type Extra = { volume?: number; capped?: boolean; lastUsedAt?: number | null };
function make(key: string, inUse: boolean, extra: Extra = {}): FeatureResult {
  const r: FeatureResult = { key, inUse };
  if (extra.volume !== undefined) r.volume = extra.volume;
  if (extra.capped) r.capped = true;
  if (extra.lastUsedAt !== undefined && extra.lastUsedAt !== null) r.lastUsedAt = extra.lastUsedAt;
  return r;
}
const cnt = (c: Counted): Extra => ({ volume: c.n, capped: c.capped, lastUsedAt: c.lastAt });
const ex = (c: Exists): Extra => ({ lastUsedAt: c.lastAt });

/** Resultado de TODAS as chaves do catálogo, na ordem dele. Pura. */
export function evaluateOrgFeatures(x: OrgFeatureFacts): FeatureResult[] {
  const hasAttendant = x.attendantActive && x.attendants.total > 0;
  const m = x.modules;
  const byKey: Record<string, FeatureResult> = {};
  const put = (key: string, inUse: boolean, extra?: Extra) => {
    byKey[key] = make(key, inUse, extra);
  };

  put("whatsapp_connected", x.whatsappConnected.n > 0, cnt(x.whatsappConnected));
  put("whatsapp_bridge", x.whatsappBridgeConnected.n > 0, cnt(x.whatsappBridgeConnected));
  put("whatsapp_official_api", x.whatsappMetaConnected.n > 0, cnt(x.whatsappMetaConnected));
  put("instagram_connected", x.instagramConnected.n > 0, cnt(x.instagramConnected));
  put("messenger_connected", x.messengerConnected.n > 0, cnt(x.messengerConnected));

  put("ai_attendant", hasAttendant, { volume: x.attendants.total, lastUsedAt: x.lastAttendantRunAt });
  put("ai_mode_autopilot", hasAttendant && x.attendants.autopilot > 0, { volume: x.attendants.autopilot });
  put("ai_mode_suggest", hasAttendant && x.attendants.suggest > 0, { volume: x.attendants.suggest });
  put("ai_mode_classify", hasAttendant && x.attendants.classify > 0, { volume: x.attendants.classify });
  put("ai_attendances_month", x.aiAttendancesMonth > 0 || x.aiAttendancesPrevMonth > 0, { volume: x.aiAttendancesMonth });
  put("ai_followups", x.followUpsDone.n > 0 || x.followUpsPending, cnt(x.followUpsDone));
  put("ai_vision", x.aiActive && x.visionOn, { lastUsedAt: x.lastVisionRunAt });
  put("ai_voice_reply", hasAttendant && x.voiceReplyOn);
  put("ai_group_agent", x.aiActive && x.groupAgentOn);
  put("ai_copilot", x.lastCopilotRunAt !== null, { lastUsedAt: x.lastCopilotRunAt });

  put("campaigns", x.latestCampaignAt !== null || x.campaignSendsMonth > 0 || x.campaignSendsPrevMonth > 0, { volume: x.campaignSendsMonth, lastUsedAt: x.latestCampaignAt });
  put("whatsapp_groups", x.monitoredGroups.exists, ex(x.monitoredGroups));
  put("group_posts", x.activeGroupPosts.exists, ex(x.activeGroupPosts));

  put("agenda_module", m.scheduling);
  put("agenda_appointments", x.appointments.exists, ex(x.appointments));
  put("agenda_ai_booking_on", m.scheduling && hasAttendant && x.aiBookingMode !== "off");
  put("agenda_ai_booked", x.aiAppointmentAt !== null, { lastUsedAt: x.aiAppointmentAt });

  put("tasks", x.tasks.exists, ex(x.tasks));
  put("task_projects", x.projects.exists, ex(x.projects));
  put("forms_published", x.formsPublished.exists, ex(x.formsPublished));
  put("forms_submissions", x.lastFormSubmissionAt !== null, { lastUsedAt: x.lastFormSubmissionAt });
  put("import_used", x.lastImportAt !== null, { lastUsedAt: x.lastImportAt });

  put("api_keys", x.apiKeysActive.n > 0, cnt(x.apiKeysActive));
  put("api_used", x.apiLastUsedAt !== null, { lastUsedAt: x.apiLastUsedAt });
  put("webhooks_outgoing", x.webhooksActive.n > 0, { ...cnt(x.webhooksActive), lastUsedAt: x.webhookLastAt });
  put("telegram_linked", x.telegramLinked.n > 0, cnt(x.telegramLinked));
  put("push_subscribed", x.pushDevices.n > 0, cnt(x.pushDevices));

  put("translation", m.translation);
  put("member_scope", m.memberScope);
  put("units", m.units);
  put("departments", m.departments);
  put("attribution", m.attribution);
  put("central", m.central);
  put("team_multi", x.humans.n > 1, { volume: x.humans.n, capped: x.humans.capped });
  put("catalog_module", m.catalog);

  return FEATURES.map((spec) => byKey[spec.key] ?? make(spec.key, false));
}

/** Acumulador da frota (alinhado a `FEATURES`): orgs em uso e soma do volume exato. */
export interface FleetAccEntry {
  orgs: number;
  volume: number;
}
export const emptyFleetAcc = (): FleetAccEntry[] => FEATURES.map(() => ({ orgs: 0, volume: 0 }));

/** Soma o resultado de UMA org não demo no acumulador (volume só nas chaves de `fleetVolume`). */
export function addToFleetAcc(acc: FleetAccEntry[], results: readonly FeatureResult[]): FleetAccEntry[] {
  const out = FEATURES.map((_, i) => ({ ...(acc[i] ?? { orgs: 0, volume: 0 }) }));
  FEATURES.forEach((spec, i) => {
    const r = results[i];
    if (!r || r.key !== spec.key) return;
    if (r.inUse) out[i].orgs += 1;
    if (spec.fleetVolume && r.volume !== undefined && r.volume > 0) out[i].volume += r.volume;
  });
  return out;
}
