/**
 * Apaga o VÍNCULO (`teamMembers`) de uma pessoa convidada por engano numa org e removida em seguida
 * (`removeTeamMember` → `removedAt`). A conta fica: `users`, `authAccounts`, sessões e as linhas de
 * `teamMembers` dela em OUTRAS orgs não são lidas nem escritas. Depois disto a pessoa não tem ligação
 * nenhuma com a org; um convite novo (`inviteHumanMember` → `internalUpsertInvitedMember`) não acha
 * linha por usuário nem por e-mail e cria uma nova.
 *
 * Uso: só para o vínculo que NÃO deixou rastro operacional. Membro que trabalhou na org (lead, tarefa,
 * conversa, repasse, mensagem, evento, número, chave de API…) segue com a remoção normal; a linha
 * removida é o que dá nome a esse histórico.
 *
 * Recusa (`ok:false`, nada escrito) se a linha não existe, é de outra org, é IA, não foi removida
 * (`isMembershipRevoked`) ou tem rastro. Rastro é procurado por índice:
 *  - índice exato do membro: leads/tarefas/conversas/eventos atribuídos, chave de API, thread do
 *    copiloto, vínculo do Telegram, recurso-pessoa da agenda, dono de item do catálogo, contadores por
 *    pessoa (`metricsMemberDaily`: linha com o id = trabalhou, e é o vínculo removido que dá nome a ela),
 *    lead que recebeu (`leadAssignments.memberId`). NÃO barram, por não terem índice: `leadAssignments.assignedBy` (quem só atribuiu) e
 *    `leads.closedOwnerId`. Podem apontar para um vínculo purgado: quem lê tolera `db.get` nulo;
 *  - tabelas que crescem, só na JANELA em que a pessoa podia agir: `_creationTime`/`createdAt` entre a
 *    criação da linha (−1 min) e `removedAt` + 1 h (o id não existia antes; removido não autentica depois). Mensagens,
 *    comentários, repasses, mensagens agendadas, arquivos, contatos, documentos, opt-outs, transferências;
 *    repasses aceitos/resolvidos por `resolvedAt` na mesma janela; tarefas por `updatedAt ≥ criação`
 *    (pega `createdBy` e `assigneeIds`, que não têm índice);
 *  - tabelas de configuração (pequenas), varridas inteiras pelo índice da org.
 * Cada varredura lê no máximo `SCAN_CAP` docs e o total fica em `READ_BUDGET`: passou disso, a tabela entra
 * como `unverified` e a função recusa (fail-closed). A comparação procura o id do membro em QUALQUER campo
 * do documento (aninhados e listas inclusive), então campo novo com o id já entra sem mexer aqui.
 *
 * Apaga junto (b): notificações do membro e o "visto" do sino, vínculos de push (porta
 * `revokePushLinksForMember`), códigos de vínculo do Telegram, preferências de notificação, progresso do
 * onboarding, contador de envio de agente, visões salvas PESSOAIS (compartilhada = rastro), layouts e
 * páginas PESSOAIS do Painel/Relatórios (padrão ou página da conta salva por ele = rastro) e a foto do
 * membro (`deleteBlobIfUnreferenced` + `deleteFileRow`). Fica (c): `auditLogs`, `activities`, `agentRuns`,
 * `metricsDaily` e carimbos de autoria em conversas (`aiTeamNotes.byMemberId`, `botSuspicion.clearedBy`):
 * os leitores resolvem membro ausente como "Desconhecido"/"Unknown" (`batchGet`).
 *
 * Execução real grava UM `auditLogs` (`teamMember`/`delete`, `actorType:"system"`,
 * `metadata.purge:true, reason:"mistaken_invite"`, sem nome completo nem e-mail). Sem webhook: o
 * `teamMember.removed` já saiu na remoção. Idempotente: a segunda chamada acha a auditoria da purga e
 * devolve `alreadyPurged:true`.
 *
 *   npx convex run opsMemberPurge:internalPurgeMistakenMember '{"organizationId":"…","teamMemberId":"…"}'
 *   npx convex run opsMemberPurge:internalPurgeMistakenMember '{"organizationId":"…","teamMemberId":"…","dryRun":false}'
 * (PROD: `--prod`, sempre depois do dry run.)
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isMembershipRevoked } from "./lib/auth";
import { revokePushLinksForMember } from "./lib/pushStore";
import { deleteBlobIfUnreferenced } from "./lib/fileRefs";
import { deleteFileRow } from "./lib/storageUsage";

/** Docs lidos por varredura; mais que isso = `unverified`. */
const SCAN_CAP = 2000;
/** Docs lidos no total pelas varreduras (folga para o teto de 32k leituras da transação). */
const READ_BUDGET = 12000;
/** Linhas efêmeras por tabela; mais que isso recusa (vínculo de 10 min não chega perto). */
const EPHEMERAL_CAP = 500;
/** Folga depois de `removedAt` para escrita que termina logo depois da remoção. */
const GRACE_MS = 60 * 60 * 1000;

type RangeQ = {
  eq(field: string, value: unknown): RangeQ;
  gte(field: string, value: unknown): RangeQ;
  lte(field: string, value: unknown): RangeQ;
};
type LooseRow = Record<string, unknown> & { _id: string };
type LooseDb = {
  query(table: string): {
    withIndex(index: string, range: (q: RangeQ) => RangeQ): { take(n: number): Promise<LooseRow[]> };
  };
};

/**
 * Como cada tabela é varrida.
 * - `org`: tudo da org (tabela pequena de configuração).
 * - `creation`: `_creationTime` na janela [criação do membro, fim].
 * - `field`: campo do índice ≥ criação do membro (e ≤ fim se `upper`).
 */
type Scan =
  | { table: string; index: string; mode: "org" }
  | { table: string; index: string; mode: "creation" }
  | { table: string; index: string; mode: "field"; field: string; upper: boolean };

// (a) Onde um id de membro em qualquer campo é rastro que impede a purga.
const SCANS: Scan[] = [
  // Configuração da org (pequenas).
  { table: "teamMembers", index: "by_organization", mode: "org" }, // invitedBy/removedBy de OUTROS
  { table: "channelConfigs", index: "by_organization", mode: "org" }, // ownerMemberIds, acks
  { table: "apiKeys", index: "by_organization", mode: "org" }, // createdBy (teamMemberId tem índice próprio)
  { table: "departments", index: "by_organization", mode: "org" }, // memberIds
  { table: "forms", index: "by_organization", mode: "org" }, // notifyMemberIds, assignedTo, createdBy
  { table: "formExperiments", index: "by_organization", mode: "org" },
  { table: "quickReplies", index: "by_organization", mode: "org" },
  { table: "taskProjects", index: "by_organization", mode: "org" },
  { table: "savedViews", index: "by_organization", mode: "org" }, // pessoal = (b), compartilhada = (a)
  { table: "orgSecrets", index: "by_organization", mode: "org" },
  { table: "onboardingSessions", index: "by_organization", mode: "org" },
  { table: "dashboardLayouts", index: "by_organization", mode: "org" }, // pessoal = (b), da conta = (a) por updatedBy
  { table: "agentEvals", index: "by_organization", mode: "org" },
  { table: "metaConnections", index: "by_organization", mode: "org" },
  { table: "eventFeedSettings", index: "by_organization", mode: "org" },
  { table: "groupChats", index: "by_organization", mode: "org" }, // monitoredBy
  { table: "groupPosts", index: "by_organization", mode: "org" }, // createdBy, pausedBy
  { table: "campaigns", index: "by_organization", mode: "org" }, // createdBy, pausedBy, actorId, acks
  { table: "exportJobs", index: "by_organization", mode: "org" },
  { table: "importJobs", index: "by_organization", mode: "org" },
  { table: "pendingActions", index: "by_organization_and_status", mode: "org" },
  { table: "ignoredChats", index: "by_organization_and_channel_config", mode: "org" }, // setBy
  { table: "calendarEvents", index: "by_organization", mode: "org" }, // attendees, createdBy (sem índice)
  { table: "schedSettings", index: "by_organization", mode: "org" },
  { table: "schedExceptions", index: "by_organization", mode: "org" },
  { table: "schedClosureRuns", index: "by_organization_and_created", mode: "org" },
  { table: "schedAppointments", index: "by_organization", mode: "org" }, // createdBy, approvedBy
  { table: "schedConflicts", index: "by_organization_and_status_and_created", mode: "org" }, // resolvedBy
  { table: "schedInterpretations", index: "by_organization_and_created", mode: "org" }, // answeredBy
  { table: "catalogItemFlags", index: "by_organization_and_status", mode: "org" }, // createdBy, assignedTo, resolvedBy
  // Tabelas que crescem: só a janela em que a pessoa podia agir.
  { table: "messages", index: "by_organization", mode: "creation" }, // senderId, mentionedUserIds
  { table: "taskComments", index: "by_organization", mode: "creation" }, // authorId, mentionedUserIds
  { table: "handoffs", index: "by_organization", mode: "creation" }, // fromMemberId, toMemberId
  { table: "handoffs", index: "by_organization_and_resolved", mode: "field", field: "resolvedAt", upper: true }, // acceptedBy, resolvedBy
  { table: "scheduledMessages", index: "by_organization", mode: "creation" },
  { table: "files", index: "by_organization", mode: "creation" }, // uploadedBy (a foto do membro é (b))
  { table: "contacts", index: "by_organization", mode: "creation" }, // createdByMemberId
  { table: "leadDocuments", index: "by_organization", mode: "creation" },
  { table: "optOuts", index: "by_organization", mode: "creation" },
  { table: "conversationTransfers", index: "by_organization_and_created", mode: "field", field: "createdAt", upper: true },
  { table: "schedCustomerNotices", index: "by_organization_and_created", mode: "field", field: "createdAt", upper: true },
  // Suporte: chamado aberto pelo membro tem `lastMessageAt` ≥ criação dele; mensagens por `createdAt`.
  { table: "supportTickets", index: "by_organization_and_last_message", mode: "field", field: "lastMessageAt", upper: false }, // createdByMemberId
  { table: "supportTicketMessages", index: "by_organization_and_created", mode: "field", field: "createdAt", upper: true }, // authorMemberId
  // Tarefas: `createdBy`/`assigneeIds` sem índice; toda escrita sobe `updatedAt`.
  { table: "tasks", index: "by_organization_and_updated", mode: "field", field: "updatedAt", upper: false },
];

/** O id aparece em algum campo (aninhado/lista), fora o `_id` do próprio doc. */
function mentionsId(value: unknown, id: string, depth = 0): boolean {
  if (depth > 12) return false;
  if (typeof value === "string") return value === id;
  if (Array.isArray(value)) return value.some((x) => mentionsId(x, id, depth + 1));
  if (value && typeof value === "object" && !(value instanceof ArrayBuffer)) {
    for (const [k, x] of Object.entries(value)) {
      if (k === "_id") continue;
      if (mentionsId(x, id, depth + 1)) return true;
    }
  }
  return false;
}

function maskName(name: string): string {
  const first = name.trim().charAt(0);
  return first ? `${first.toUpperCase()}***` : "***";
}

const countValidator = v.object({ table: v.string(), count: v.number() });

const resultValidator = v.object({
  ok: v.boolean(),
  dryRun: v.boolean(),
  /** Motivo da recusa: not_found | wrong_organization | not_human | not_removed | has_footprint. */
  reason: v.optional(v.string()),
  alreadyPurged: v.boolean(),
  deleted: v.boolean(),
  member: v.optional(
    v.object({
      nameMasked: v.string(),
      role: v.string(),
      removedAt: v.union(v.number(), v.null()),
      legacyInactive: v.boolean(),
      hasOtherOrgMemberships: v.boolean(),
    }),
  ),
  /** Rastro que impede (contagem limitada ao que foi lido). */
  blocking: v.array(countValidator),
  /** Varreduras que estouraram o teto: sem prova de que não há rastro (recusa). */
  unverified: v.array(v.string()),
  /** (b) Real: apagadas. Dry run: as que seriam. */
  ephemeral: v.array(countValidator),
  /** (c) Histórico que fica (ids pendentes; leitores mostram "Desconhecido"). Cota inferior. */
  history: v.object({ auditLogsAsActor: v.number(), auditLogsAboutMember: v.number(), activitiesAsActor: v.number() }),
});

type Result = {
  ok: boolean;
  dryRun: boolean;
  reason?: string;
  alreadyPurged: boolean;
  deleted: boolean;
  member?: {
    nameMasked: string;
    role: string;
    removedAt: number | null;
    legacyInactive: boolean;
    hasOtherOrgMemberships: boolean;
  };
  blocking: { table: string; count: number }[];
  unverified: string[];
  ephemeral: { table: string; count: number }[];
  history: { auditLogsAsActor: number; auditLogsAboutMember: number; activitiesAsActor: number };
};

const EMPTY_HISTORY = { auditLogsAsActor: 0, auditLogsAboutMember: 0, activitiesAsActor: 0 };

function refuse(dryRun: boolean, reason: string, extra: Partial<Result> = {}): Result {
  return {
    ok: false,
    dryRun,
    reason,
    alreadyPurged: false,
    deleted: false,
    blocking: [],
    unverified: [],
    ephemeral: [],
    history: EMPTY_HISTORY,
    ...extra,
  };
}

/** Auditoria de uma purga anterior deste id nesta org (idempotência). */
async function findPurgeAudit(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  teamMemberId: Id<"teamMembers">,
): Promise<boolean> {
  const rows = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "teamMember").eq("entityId", teamMemberId))
    .order("desc")
    .take(50);
  return rows.some((r) => r.organizationId === organizationId && r.action === "delete" && r.metadata?.purge === true);
}

export const internalPurgeMistakenMember = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    dryRun: v.optional(v.boolean()),
  },
  returns: resultValidator,
  handler: async (ctx, args): Promise<Result> => {
    const dryRun = args.dryRun !== false;
    const now = Date.now();
    const memberIdStr: string = args.teamMemberId;

    const member = await ctx.db.get(args.teamMemberId);
    if (!member) {
      if (await findPurgeAudit(ctx, args.organizationId, args.teamMemberId)) {
        return { ...refuse(dryRun, "not_found"), ok: true, reason: undefined, alreadyPurged: true };
      }
      return refuse(dryRun, "not_found");
    }
    // Mesma resposta da linha ausente: não confirma a existência do id em outra org.
    if (member.organizationId !== args.organizationId) return refuse(dryRun, "not_found");
    if (member.type !== "human") return refuse(dryRun, "not_human");
    if (!isMembershipRevoked(member)) return refuse(dryRun, "not_removed");

    // Só para informar: a conta segue útil em outras orgs (nada lá é lido além disto).
    let hasOtherOrgMemberships = false;
    if (member.userId) {
      const userId = member.userId;
      const rows = await ctx.db
        .query("teamMembers")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .take(50);
      hasOtherOrgMemberships = rows.some((r) => r.organizationId !== args.organizationId);
    }
    const memberInfo = {
      nameMasked: maskName(member.name),
      role: member.role,
      removedAt: member.removedAt ?? null,
      legacyInactive: member.removedAt === undefined,
      hasOtherOrgMemberships,
    };

    // Folga de 1 min para trás: `createdAt`/`updatedAt` vêm de `Date.now()` do escritor e
    // `_creationTime` é carimbado na gravação; nunca deixar escapar a escrita do mesmo instante.
    const t0 = member._creationTime - 60_000;
    // Legado `inactive` sem `removedAt`: não se sabe quando saiu, a janela fica aberta.
    const t1 = member.removedAt !== undefined ? member.removedAt + GRACE_MS : Number.MAX_SAFE_INTEGER;

    const blocking = new Map<string, number>();
    const unverified: string[] = [];
    const bump = (table: string, n = 1) => blocking.set(table, (blocking.get(table) ?? 0) + n);

    // ── (a) Índice exato do membro ──
    const exact: Array<[string, () => Promise<unknown[]>]> = [
      ["leads", () => ctx.db.query("leads").withIndex("by_organization_and_assigned", (q) => q.eq("organizationId", args.organizationId).eq("assignedTo", args.teamMemberId)).take(1)],
      ["tasks", () => ctx.db.query("tasks").withIndex("by_organization_and_assigned", (q) => q.eq("organizationId", args.organizationId).eq("assignedTo", args.teamMemberId)).take(1)],
      ["conversations", () => ctx.db.query("conversations").withIndex("by_organization_and_assigned_and_archived_and_last_message", (q) => q.eq("organizationId", args.organizationId).eq("assignedTo", args.teamMemberId)).take(1)],
      ["calendarEvents", () => ctx.db.query("calendarEvents").withIndex("by_organization_and_assigned", (q) => q.eq("organizationId", args.organizationId).eq("assignedTo", args.teamMemberId)).take(1)],
      ["apiKeys", () => ctx.db.query("apiKeys").withIndex("by_team_member", (q) => q.eq("teamMemberId", args.teamMemberId)).take(1)],
      ["copilotThreads", () => ctx.db.query("copilotThreads").withIndex("by_organization_and_member", (q) => q.eq("organizationId", args.organizationId).eq("memberId", args.teamMemberId)).take(1)],
      // Telegram: `telegramDeliveries`/`telegramRelayBuffer` apontam para o vínculo; quem vinculou o bot fica.
      ["telegramLinks", () => ctx.db.query("telegramLinks").withIndex("by_member_and_status", (q) => q.eq("teamMemberId", args.teamMemberId)).take(1)],
      // Recurso-pessoa da agenda: serviços, exceções, alocações e conflitos apontam para ele.
      ["schedResources", () => ctx.db.query("schedResources").withIndex("by_team_member", (q) => q.eq("teamMemberId", args.teamMemberId)).take(1)],
      ["agentProfileTexts", () => ctx.db.query("agentProfileTexts").withIndex("by_member", (q) => q.eq("teamMemberId", args.teamMemberId)).take(1)],
      // Dono de item do catálogo: sem ele, item de gestão ou privado ficaria sem quem o veja.
      ["catalogItems", () => ctx.db.query("catalogItems").withIndex("by_organization_and_owner_and_scope_and_sort_name", (q) => q.eq("organizationId", args.organizationId).eq("ownerMemberId", args.teamMemberId)).take(1)],
      // Contadores por pessoa (histórico): por índice exato, porque a tabela cresce todo dia e estouraria `SCAN_CAP`.
      ["metricsMemberDaily", () => ctx.db.query("metricsMemberDaily").withIndex("by_organization_and_member_and_day", (q) => q.eq("organizationId", args.organizationId).eq("memberKey", args.teamMemberId)).take(1)],
      ["leadAssignments", () => ctx.db.query("leadAssignments").withIndex("by_organization_and_member_and_assigned_at", (q) => q.eq("organizationId", args.organizationId).eq("memberId", args.teamMemberId)).take(1)],
    ];
    for (const [table, read] of exact) {
      const rows = await read();
      if (rows.length > 0) bump(table, rows.length);
    }

    // A própria org (criador, aceites em `settings`).
    const org = await ctx.db.get(args.organizationId);
    if (org && mentionsId(org, memberIdStr)) bump("organizations");

    // ── (a) Varreduras ──
    const db = ctx.db as unknown as LooseDb;
    const personalViews: Id<"savedViews">[] = [];
    const personalLayouts: Id<"dashboardLayouts">[] = [];
    const avatarFileId = member.avatarFileId;
    let budget = READ_BUDGET;
    for (const scan of SCANS) {
      const label = scan.mode === "field" ? `${scan.table}.${scan.field}` : scan.table;
      if (budget <= 0) {
        unverified.push(label);
        continue;
      }
      const cap = Math.min(SCAN_CAP, budget);
      const rows = await db
        .query(scan.table)
        .withIndex(scan.index, (q) => {
          const base = q.eq("organizationId", args.organizationId);
          if (scan.mode === "org") return base;
          if (scan.mode === "creation") return base.gte("_creationTime", t0).lte("_creationTime", t1);
          const lower = base.gte(scan.field, t0);
          return scan.upper ? lower.lte(scan.field, t1) : lower;
        })
        .take(cap + 1);
      budget -= rows.length;
      if (rows.length > cap) {
        unverified.push(label);
        continue;
      }
      for (const row of rows) {
        if (scan.table === "teamMembers" && row._id === memberIdStr) continue;
        if (!mentionsId(row, memberIdStr)) continue;
        // Foto do próprio membro: sai junto (b).
        if (scan.table === "files" && row._id === avatarFileId) continue;
        if (scan.table === "savedViews" && row.createdBy === memberIdStr && row.isShared === false) {
          personalViews.push(row._id as Id<"savedViews">);
          continue;
        }
        if (scan.table === "dashboardLayouts" && row.memberId === memberIdStr) {
          personalLayouts.push(row._id as Id<"dashboardLayouts">);
          continue;
        }
        bump(scan.table);
      }
    }

    // ── (b) Linhas efêmeras do membro ──
    const ephemeralCounts: { table: string; count: number }[] = [];
    let ephemeralOverflow = false;
    const take = async <T>(table: string, read: (n: number) => Promise<T[]>): Promise<T[]> => {
      const rows = await read(EPHEMERAL_CAP + 1);
      if (rows.length > EPHEMERAL_CAP) {
        ephemeralOverflow = true;
        unverified.push(table);
      }
      if (rows.length > 0) ephemeralCounts.push({ table, count: rows.length });
      return rows.slice(0, EPHEMERAL_CAP);
    };
    const notifications = await take("notifications", (n) =>
      ctx.db.query("notifications").withIndex("by_member_and_created", (q) => q.eq("memberId", args.teamMemberId)).take(n),
    );
    const seen = await take("notificationSeen", (n) =>
      ctx.db.query("notificationSeen").withIndex("by_member", (q) => q.eq("memberId", args.teamMemberId)).take(n),
    );
    const pushLinks = await take("pushSubscriptionMembers", (n) =>
      ctx.db.query("pushSubscriptionMembers").withIndex("by_member", (q) => q.eq("teamMemberId", args.teamMemberId)).take(n),
    );
    const linkCodes = await take("telegramLinkCodes", (n) =>
      ctx.db.query("telegramLinkCodes").withIndex("by_member", (q) => q.eq("teamMemberId", args.teamMemberId)).take(n),
    );
    const prefs = await take("notificationPreferences", (n) =>
      ctx.db.query("notificationPreferences").withIndex("by_member", (q) => q.eq("teamMemberId", args.teamMemberId)).take(n),
    );
    const progress = await take("onboardingProgress", (n) =>
      ctx.db
        .query("onboardingProgress")
        .withIndex("by_organization_and_member", (q) => q.eq("organizationId", args.organizationId).eq("teamMemberId", args.teamMemberId))
        .take(n),
    );
    const counters = await take("agentSendCounters", (n) =>
      ctx.db
        .query("agentSendCounters")
        .withIndex("by_organization_and_member", (q) => q.eq("organizationId", args.organizationId).eq("memberId", args.teamMemberId))
        .take(n),
    );
    if (personalViews.length > 0) ephemeralCounts.push({ table: "savedViews", count: personalViews.length });
    if (personalLayouts.length > 0) ephemeralCounts.push({ table: "dashboardLayouts", count: personalLayouts.length });
    let avatar: Doc<"files"> | null = null;
    if (avatarFileId) {
      const file = await ctx.db.get(avatarFileId);
      if (file && file.organizationId === args.organizationId && file.fileType === "member_avatar") {
        avatar = file;
        ephemeralCounts.push({ table: "files", count: 1 });
      }
    }

    // ── (c) Histórico que fica (só contagem) ──
    const auditAsActor = await ctx.db
      .query("auditLogs")
      .withIndex("by_organization_and_actor", (q) => q.eq("organizationId", args.organizationId).eq("actorId", args.teamMemberId))
      .take(200);
    const auditAbout = await ctx.db
      .query("auditLogs")
      .withIndex("by_entity", (q) => q.eq("entityType", "teamMember").eq("entityId", memberIdStr))
      .take(200);
    const activitiesInWindow = await ctx.db
      .query("activities")
      .withIndex("by_organization_and_created", (q) =>
        q.eq("organizationId", args.organizationId).gte("createdAt", t0).lte("createdAt", t1),
      )
      .take(SCAN_CAP);
    const history = {
      auditLogsAsActor: auditAsActor.length,
      auditLogsAboutMember: auditAbout.filter((r) => r.organizationId === args.organizationId).length,
      activitiesAsActor: activitiesInWindow.filter((a) => a.actorId === args.teamMemberId).length,
    };

    const blockingList = [...blocking.entries()].map(([table, count]) => ({ table, count }));
    const base = {
      dryRun,
      alreadyPurged: false,
      member: memberInfo,
      blocking: blockingList,
      unverified,
      ephemeral: ephemeralCounts,
      history,
    };
    if (blockingList.length > 0 || unverified.length > 0 || ephemeralOverflow) {
      return { ...base, ok: false, reason: "has_footprint", deleted: false };
    }
    if (dryRun) return { ...base, ok: true, deleted: false };

    // ── Execução real ──
    for (const row of notifications) await ctx.db.delete(row._id);
    for (const row of seen) await ctx.db.delete(row._id);
    if (pushLinks.length > 0) await revokePushLinksForMember(ctx, args.teamMemberId);
    for (const row of linkCodes) await ctx.db.delete(row._id);
    for (const row of prefs) await ctx.db.delete(row._id);
    for (const row of progress) await ctx.db.delete(row._id);
    for (const row of counters) await ctx.db.delete(row._id);
    for (const id of personalViews) await ctx.db.delete(id);
    for (const id of personalLayouts) await ctx.db.delete(id);
    if (avatar) {
      await deleteBlobIfUnreferenced(ctx, avatar);
      await deleteFileRow(ctx, avatar);
    }
    await ctx.db.delete(args.teamMemberId);

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "teamMember",
      entityId: memberIdStr,
      action: "delete",
      actorType: "system",
      metadata: {
        purge: true,
        reason: "mistaken_invite",
        role: member.role,
        nameMasked: memberInfo.nameMasked,
        ephemeral: ephemeralCounts,
      },
      description: "Apagou o vínculo de membro convidado por engano (ops; a conta da pessoa não foi alterada)",
      severity: "high",
      createdAt: now,
    });
    console.log(
      JSON.stringify({ op: "purgeMistakenMember", organizationId: args.organizationId, ephemeral: ephemeralCounts }),
    );
    return { ...base, ok: true, deleted: true };
  },
});
