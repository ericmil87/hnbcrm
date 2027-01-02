import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Plano (B7): teste vencido vira `read_only`, avisos D-7/D-3/D-1 e pausa das campanhas.
// Só age em orgs `trial`; 12:00 UTC = 09:00 BRT. Paginado (a próxima página se agenda).
crons.daily("billing trial tick", { hourUTC: 12, minuteUTC: 0 }, internal.billingCron.internalBillingTick, {});

// Lembrete de cada task é agendado por `runAfter` (create, snooze, mudança de
// prazo em updateTask/internalUpdateTask e instância nova da recorrência); o
// cron é só resgate de um agendamento perdido, por índice — 1 h basta.
crons.interval("process overdue reminders", { hours: 1 }, internal.tasks.processOverdueReminders);
crons.interval("process recurring tasks", { hours: 1 }, internal.tasks.processRecurringTasks);

// Resumo diário por e-mail (C1): de hora em hora, só age nas orgs cuja hora LOCAL é 08h
// (carimbo `lastDailyDigestDate` por data local; antes: fixo 11:00 UTC = 08:00 BRT).
crons.cron("send daily digest", "0 * * * *", internal.email.sendDailyDigest, {});

crons.interval("mark abandoned form partials", { minutes: 10 }, internal.formPartials.internalMarkAbandoned);

// Publicações programadas em grupo: rede de segurança para a que perdeu o
// agendamento (o worker normal se auto-reagenda; isto é só o resgate).
crons.interval("group posts watchdog", { hours: 1 }, internal.groupPostWorker.internalWatchdog, {});

// Digest diário por grupo (F4): o cron roda de hora em hora e só age nos
// grupos cujo `ai.dailyDigestAt` bate com a hora local da org.
crons.interval("group daily digests", { hours: 1 }, internal.groupAgent.internalRunGroupDigests, {});

// Follow-ups da IA: resgata quem perdeu o `runAt` (deploy, restore) e encerra
// o que ficou preso em `queued`. A promessa da feature é que nada vence em
// silêncio — este cron é a rede de segurança disso.
crons.interval("ai follow-ups watchdog", { hours: 1 }, internal.attendantFollowUp.internalWatchdog, {});

// Fila da IA: fecha o item que ficou `processing` (action do turno morreu) ou
// `pending` sem agendamento. Sem isto um item preso calava a IA naquela conversa
// para sempre (PROD, 14/12/2026). Custo de uma execução sem zumbi (o normal):
// 1 chamada, 2 faixas de índice vazias, 0 documento lido, 0 escrita; 288/dia =
// 8.640 chamadas/mês por deployment (menos de 1% da franquia de 1 M).
// Por que 5 min e não mais: o resgate só vale para inbound com menos de 30 min,
// e o item só é dado como morto 12 min depois do claim, que pode acontecer até
// 11 min depois da mensagem (espera de áudio): 11 + 12 + 5 = 28 min. Com 10 min
// esse caso já passa da janela. `cronsDisabled()` dentro do handler.
// Ver convex/lib/aiQueueZombies.ts.
crons.interval("ai queue watchdog", { minutes: 5 }, internal.opsAiQueue.internalSweepZombies, {});

// Blobs de export vivem 7 dias (exportJobs.expiresAt); a limpeza roda de hora em hora.
crons.interval("cleanup expired exports", { hours: 1 }, internal.exports.internalCleanupExpired, {});

// Feed de eventos (`eventFeed`): retenção de 7 dias, apagada em lotes de 500 (a função se re-agenda se sobrar).
crons.interval("cleanup event feed", { hours: 1 }, internal.eventFeed.internalCleanupEventFeed, {});

// Mídia de grupo não baixada (v0.62): o descriptor cifrado vive 14 dias — a
// CDN do WhatsApp não guarda o blob para sempre. 06:00 UTC = 03:00 BRT.
crons.daily(
  "expire deferred group media",
  { hourUTC: 6, minuteUTC: 0 },
  internal.groupMedia.internalExpireDeferredMedia,
  {}
);

// Códigos de confirmação de e-mail vencidos (vivem 10 min; a limpeza é só higiene). 07:00 UTC.
crons.daily("prune email verification codes", { hourUTC: 7, minuteUTC: 0 }, internal.emailVerification.internalPruneEmailVerificationCodes, {});

// Áudio das respostas do chat do onboarding (P4.2b): vive 7 dias; depois blob + linha de `files` somem. 07:15 UTC.
crons.daily("expire onboarding reply audio", { hourUTC: 7, minuteUTC: 15 }, internal.onboardingChat.internalExpireOnboardingAudio, {});

// Saúde dos canais bridge (T02): sonda GET /session/status de cada número e
// notifica na transição (connected → fora do ar, só se persistir entre duas
// execuções). Teto de 50 canais por execução, o resto segue por cursor.
crons.interval("channel health", { minutes: 15 }, internal.channelHealth.internalChannelHealthTick, {});

// Instagram/Messenger (Meta Messaging, D8): token de Página não expira, então não há
// refresh; em vez disso `debug_token` diário (válido? escopo de mensagens? acesso a
// dados perto de expirar?) + purga de `metaSentMids`/states/pending antigos.
// 09:30 UTC = 06:30 BRT. Paginado por cursor; ver metaMessaging.internalHealthTick.
crons.daily("meta messaging health", { hourUTC: 9, minuteUTC: 30 }, internal.metaMessaging.internalHealthTick, {});

// Onboarding v2 (P2.4): apaga janelas de rate limit vencidas (> 2 dias); se houver mais de
// um lote, a própria função se reagenda. 08:00 UTC = 05:00 BRT.
crons.daily(
  "onboarding rate limit prune",
  { hourUTC: 8, minuteUTC: 0 },
  internal.onboardingBudget.internalPruneOnboardingRateLimits,
  { dryRun: false }
);

// Chamados de suporte: apaga anexo salvo e nunca usado em mensagem (> 24 h), lote de 100 por
// execução (reagenda se houver mais). Blob só pela porta `lib/fileRefs.ts`.
crons.interval(
  "support orphan attachments",
  { hours: 1 },
  internal.support.internalSweepOrphanAttachments,
  { dryRun: false }
);

// Catálogo: apaga foto e anexo enviados e nunca salvos num item (> 24 h). Só lê arquivo de org com o módulo ligado.
// 08:10 UTC = 05:10 BRT. `cronsDisabled()` dentro do handler.
crons.daily("catalog loose uploads", { hourUTC: 8, minuteUTC: 10 }, internal.catalogCleanup.internalSweepLooseUploads, {});

// Retenção (perf Convex I/O, fase 4a): apaga notificações lidas, fila/runs de
// IA terminais, parciais abandonados e auditoria `low` além da janela.
// 07:30 UTC = 04:30 BRT, depois do "expire deferred group media" (06:00 UTC).
// Paginado e com teto diário — ver convex/retention.ts.
crons.daily("data retention", { hourUTC: 7, minuteUTC: 30 }, internal.retention.internalRunRetention, {});

// Telegram (F0): rede de segurança da revogação — vínculo ativo de membro
// removido vira `revoked` (o processador e `removeTeamMember` já cortam na hora).
// `fromCron` ativa a trava CRONS_DISABLED; paginado por cursor.
crons.daily(
  "telegram revoke removed members",
  { hourUTC: 7, minuteUTC: 45 },
  internal.telegram.internalRevokeForRemovedMembers,
  { dryRun: false, fromCron: true }
);

// Telegram F2 (D11): relatórios da manhã/fim do dia na hora LOCAL de cada
// org. De hora em hora no minuto 5; carimbo por data local no vínculo antes
// de agendar (idempotente). `cronsDisabled()` dentro do handler.
crons.cron("telegram reports", "5 * * * *", internal.telegramReports.internalReportsTick, {});

// Billing B6: retoma campanhas pausadas por franquia de envios (`pauseCode` plan_quota)
// quando vira o mes (UTC). Idempotente: se um dia falhar, o seguinte recupera.
crons.daily(
  "resume plan quota campaigns",
  { hourUTC: 0, minuteUTC: 10 },
  internal.campaignWorker.internalResumePlanQuotaCampaigns,
  {}
);

// Campanhas: snapshot do público parado (campanha em `scheduled` sem
// `snapshotAt` e sem progresso há 30 min, ex.: estouro de limite do Convex num
// lote) vira pausa `snapshot_failed` com motivo legível; Retomar continua do
// cursor salvo. `cronsDisabled()` dentro do handler.
crons.interval(
  "pause stalled campaign snapshots",
  { minutes: 15 },
  internal.campaignWorker.internalPauseStalledSnapshots,
  {}
);

// Sentinela de plataforma (alertas por e-mail ao dono, env PLATFORM_ALERT_EMAIL):
// sondas externas (OpenRouter, Whisper, LibreTranslate, Asaas) a cada 15 min e
// varredura de filas (saída/transcrição presas, erros de IA, webhook do Asaas,
// canais caídos) a cada 30 min. Sem a env ou com CRONS_DISABLED, saem sem I/O.
crons.interval("platform sentinel probes", { minutes: 15 }, internal.platformSentinel.internalProbeTick, {});
crons.interval("platform sentinel scan", { minutes: 30 }, internal.platformSentinel.internalScanTick, {});

// Painel /admin: cadastros de hoje/ontem recontados de `users._creationTime` (30 min) e a
// fotografia diária (orgs por status, pagantes, MRR, totais), paginada, às 06:20 UTC (03:20 SP).
// `cronsDisabled()` dentro dos handlers.
crons.interval("platform stats signups", { minutes: 30 }, internal.platformStats.internalRefreshTodayCounters, {});
crons.daily("platform stats snapshot", { hourUTC: 6, minuteUTC: 20 }, internal.platformStats.internalRefreshPlatformSnapshot, { fromCron: true });
// "Uso por funcionalidade" (/admin): lotes de 15 orgs, se reagenda por cursor; agregado da frota ao fim.
crons.daily("platform feature usage", { hourUTC: 7, minuteUTC: 10 }, internal.platformFeatureUsage.internalRefreshFeatureUsage, { fromCron: true });

// Agenda v2 (A4): pendência "sem desfecho". De hora em hora: marca `outcomePendingSince` nos agendamentos
// ativos que já acabaram (só pela porta; NUNCA muda status) e, na hora local configurada (8h), avisa a
// equipe 1x por dia local. Só orgs com o módulo `scheduling`; paginado por cursor; `cronsDisabled()` dentro.
crons.interval("scheduling outcome pending", { hours: 1 }, internal.schedulingJobs.internalOutcomePendingTick, {});

// Webhooks de saída: worker de entrega que sumiu (action morreu) é reagendado; histórico e corpos
// guardados por 7 dias. `cronsDisabled()` dentro dos handlers.
crons.interval("webhook deliveries sweep", { minutes: 15 }, internal.webhookDeliveries.internalSweepStaleWorkers, {});
crons.daily("webhook deliveries retention", { hourUTC: 6, minuteUTC: 40 }, internal.webhookDeliveries.internalPurgeOldDeliveries, {});

// Anexos do Copiloto do painel (`copilotUploads`) com mais de 30 min: rede de segurança do descarte
// agendado no upload (restore de backup, falha repetida, action morta). `cronsDisabled()` dentro.
crons.interval("copilot uploads sweep", { hours: 1 }, internal.copilotAttachments.internalSweepStaleUploads, {});

export default crons;
