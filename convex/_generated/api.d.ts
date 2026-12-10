/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as activities from "../activities.js";
import type * as adSpend from "../adSpend.js";
import type * as agentEvals from "../agentEvals.js";
import type * as agentRuns from "../agentRuns.js";
import type * as aiDiagnostics from "../aiDiagnostics.js";
import type * as aiSettings from "../aiSettings.js";
import type * as aiSpend from "../aiSpend.js";
import type * as apiKeys from "../apiKeys.js";
import type * as appVersion from "../appVersion.js";
import type * as attendant from "../attendant.js";
import type * as attendantAgenda from "../attendantAgenda.js";
import type * as attendantAgendaFetch from "../attendantAgendaFetch.js";
import type * as attendantDraft from "../attendantDraft.js";
import type * as attendantFollowUp from "../attendantFollowUp.js";
import type * as auditLogs from "../auditLogs.js";
import type * as auth from "../auth.js";
import type * as authEmailTemplates from "../authEmailTemplates.js";
import type * as authEmails from "../authEmails.js";
import type * as authEntry from "../authEntry.js";
import type * as authHelpers from "../authHelpers.js";
import type * as billing from "../billing.js";
import type * as billingAdjust from "../billingAdjust.js";
import type * as billingAsaas from "../billingAsaas.js";
import type * as billingCron from "../billingCron.js";
import type * as billingHttp from "../billingHttp.js";
import type * as billingUnsub from "../billingUnsub.js";
import type * as boards from "../boards.js";
import type * as bridge from "../bridge.js";
import type * as calendar from "../calendar.js";
import type * as campaignWorker from "../campaignWorker.js";
import type * as campaigns from "../campaigns.js";
import type * as campaignsInternal from "../campaignsInternal.js";
import type * as centralAnalytics from "../centralAnalytics.js";
import type * as channelConfigs from "../channelConfigs.js";
import type * as channelHealth from "../channelHealth.js";
import type * as contactAvatar from "../contactAvatar.js";
import type * as contacts from "../contacts.js";
import type * as conversationRouting from "../conversationRouting.js";
import type * as conversations from "../conversations.js";
import type * as copilot from "../copilot.js";
import type * as copilotHttp from "../copilotHttp.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as demoSim from "../demoSim.js";
import type * as departments from "../departments.js";
import type * as email from "../email.js";
import type * as emailTemplates from "../emailTemplates.js";
import type * as emailVerification from "../emailVerification.js";
import type * as embedScript from "../embedScript.js";
import type * as exports from "../exports.js";
import type * as fieldDefinitions from "../fieldDefinitions.js";
import type * as files from "../files.js";
import type * as formExperiments from "../formExperiments.js";
import type * as formPartials from "../formPartials.js";
import type * as formSubmissions from "../formSubmissions.js";
import type * as forms from "../forms.js";
import type * as groupAgent from "../groupAgent.js";
import type * as groupAvatar from "../groupAvatar.js";
import type * as groupChats from "../groupChats.js";
import type * as groupMedia from "../groupMedia.js";
import type * as groupMediaCleanup from "../groupMediaCleanup.js";
import type * as groupPostWorker from "../groupPostWorker.js";
import type * as groupPosts from "../groupPosts.js";
import type * as groupsInternal from "../groupsInternal.js";
import type * as handoffs from "../handoffs.js";
import type * as hnbcrmLeads from "../hnbcrmLeads.js";
import type * as http from "../http.js";
import type * as importRun from "../importRun.js";
import type * as imports from "../imports.js";
import type * as inboundLeadWelcome from "../inboundLeadWelcome.js";
import type * as leadSources from "../leadSources.js";
import type * as leads from "../leads.js";
import type * as lib_agentKnowledge from "../lib/agentKnowledge.js";
import type * as lib_agentPersonas from "../lib/agentPersonas.js";
import type * as lib_agentProfileTexts from "../lib/agentProfileTexts.js";
import type * as lib_agentRoutes from "../lib/agentRoutes.js";
import type * as lib_agentSchedule from "../lib/agentSchedule.js";
import type * as lib_agentSecurity from "../lib/agentSecurity.js";
import type * as lib_agentTools from "../lib/agentTools.js";
import type * as lib_aiDraftOps from "../lib/aiDraftOps.js";
import type * as lib_aiSpend from "../lib/aiSpend.js";
import type * as lib_aiStateQueue from "../lib/aiStateQueue.js";
import type * as lib_aiStateReasons from "../lib/aiStateReasons.js";
import type * as lib_appUrl from "../lib/appUrl.js";
import type * as lib_asaasAdjust from "../lib/asaasAdjust.js";
import type * as lib_asaasApi from "../lib/asaasApi.js";
import type * as lib_asaasAudit from "../lib/asaasAudit.js";
import type * as lib_asaasCheckout from "../lib/asaasCheckout.js";
import type * as lib_asaasDescription from "../lib/asaasDescription.js";
import type * as lib_asaasLifecycle from "../lib/asaasLifecycle.js";
import type * as lib_attendanceLedger from "../lib/attendanceLedger.js";
import type * as lib_attendanceUsage from "../lib/attendanceUsage.js";
import type * as lib_attendantClassify from "../lib/attendantClassify.js";
import type * as lib_attendantConfigOps from "../lib/attendantConfigOps.js";
import type * as lib_attendantDraft from "../lib/attendantDraft.js";
import type * as lib_attendantSeed from "../lib/attendantSeed.js";
import type * as lib_auditDescription from "../lib/auditDescription.js";
import type * as lib_auditText from "../lib/auditText.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_avatarFetch from "../lib/avatarFetch.js";
import type * as lib_batchGet from "../lib/batchGet.js";
import type * as lib_billingInvoices from "../lib/billingInvoices.js";
import type * as lib_billingMath from "../lib/billingMath.js";
import type * as lib_billingNotify from "../lib/billingNotify.js";
import type * as lib_billingPeriod from "../lib/billingPeriod.js";
import type * as lib_billingUnsub from "../lib/billingUnsub.js";
import type * as lib_billingViews from "../lib/billingViews.js";
import type * as lib_boardOps from "../lib/boardOps.js";
import type * as lib_botGuard from "../lib/botGuard.js";
import type * as lib_botGuardOps from "../lib/botGuardOps.js";
import type * as lib_brDocument from "../lib/brDocument.js";
import type * as lib_bridgeAvatar from "../lib/bridgeAvatar.js";
import type * as lib_bridgeGateway from "../lib/bridgeGateway.js";
import type * as lib_bridgeGroups from "../lib/bridgeGroups.js";
import type * as lib_bridgeHistory from "../lib/bridgeHistory.js";
import type * as lib_bridgeMedia from "../lib/bridgeMedia.js";
import type * as lib_bridgeMediaDownload from "../lib/bridgeMediaDownload.js";
import type * as lib_bridgeMessageMutations from "../lib/bridgeMessageMutations.js";
import type * as lib_bridgeNumberCheck from "../lib/bridgeNumberCheck.js";
import type * as lib_bridgeParse from "../lib/bridgeParse.js";
import type * as lib_bridgePresence from "../lib/bridgePresence.js";
import type * as lib_bridgeRateFreeze from "../lib/bridgeRateFreeze.js";
import type * as lib_bridgeSend from "../lib/bridgeSend.js";
import type * as lib_bridgeSendError from "../lib/bridgeSendError.js";
import type * as lib_bridgeSession from "../lib/bridgeSession.js";
import type * as lib_bridgeSnapshot from "../lib/bridgeSnapshot.js";
import type * as lib_calendarCore from "../lib/calendarCore.js";
import type * as lib_calendarRules from "../lib/calendarRules.js";
import type * as lib_campaignAudience from "../lib/campaignAudience.js";
import type * as lib_campaignAuth from "../lib/campaignAuth.js";
import type * as lib_campaignContext from "../lib/campaignContext.js";
import type * as lib_campaignHooks from "../lib/campaignHooks.js";
import type * as lib_campaignPacing from "../lib/campaignPacing.js";
import type * as lib_campaignRender from "../lib/campaignRender.js";
import type * as lib_cardCheckout from "../lib/cardCheckout.js";
import type * as lib_centralDashboard from "../lib/centralDashboard.js";
import type * as lib_cepLookup from "../lib/cepLookup.js";
import type * as lib_channelHealthSignals from "../lib/channelHealthSignals.js";
import type * as lib_channelReconnectCore from "../lib/channelReconnectCore.js";
import type * as lib_channelResolve from "../lib/channelResolve.js";
import type * as lib_channelTransport from "../lib/channelTransport.js";
import type * as lib_chatText from "../lib/chatText.js";
import type * as lib_checkoutItems from "../lib/checkoutItems.js";
import type * as lib_checkoutLink from "../lib/checkoutLink.js";
import type * as lib_checkoutLock from "../lib/checkoutLock.js";
import type * as lib_checkoutPricing from "../lib/checkoutPricing.js";
import type * as lib_contactAvatar from "../lib/contactAvatar.js";
import type * as lib_contactAvatarOps from "../lib/contactAvatarOps.js";
import type * as lib_contactRelation from "../lib/contactRelation.js";
import type * as lib_contactRelationFilter from "../lib/contactRelationFilter.js";
import type * as lib_contactRelationGuard from "../lib/contactRelationGuard.js";
import type * as lib_contactRelationOps from "../lib/contactRelationOps.js";
import type * as lib_contactSearchRank from "../lib/contactSearchRank.js";
import type * as lib_contactTextSearch from "../lib/contactTextSearch.js";
import type * as lib_conversationAiMode from "../lib/conversationAiMode.js";
import type * as lib_conversationHolder from "../lib/conversationHolder.js";
import type * as lib_conversationListFields from "../lib/conversationListFields.js";
import type * as lib_conversationRuntime from "../lib/conversationRuntime.js";
import type * as lib_conversationTiming from "../lib/conversationTiming.js";
import type * as lib_conversationTransfer from "../lib/conversationTransfer.js";
import type * as lib_copilotAttendantTools from "../lib/copilotAttendantTools.js";
import type * as lib_copilotConfigPreview from "../lib/copilotConfigPreview.js";
import type * as lib_copilotConfigTools from "../lib/copilotConfigTools.js";
import type * as lib_copilotDates from "../lib/copilotDates.js";
import type * as lib_copilotPendingActions from "../lib/copilotPendingActions.js";
import type * as lib_copilotTurn from "../lib/copilotTurn.js";
import type * as lib_cronGuard from "../lib/cronGuard.js";
import type * as lib_csv from "../lib/csv.js";
import type * as lib_cursor from "../lib/cursor.js";
import type * as lib_disclosure from "../lib/disclosure.js";
import type * as lib_emailAddress from "../lib/emailAddress.js";
import type * as lib_emailVerification from "../lib/emailVerification.js";
import type * as lib_entitlements from "../lib/entitlements.js";
import type * as lib_entitlementsOps from "../lib/entitlementsOps.js";
import type * as lib_executiveReport from "../lib/executiveReport.js";
import type * as lib_exportColumns from "../lib/exportColumns.js";
import type * as lib_exportSanitize from "../lib/exportSanitize.js";
import type * as lib_externalAgenda from "../lib/externalAgenda.js";
import type * as lib_fileQuotas from "../lib/fileQuotas.js";
import type * as lib_fileRefs from "../lib/fileRefs.js";
import type * as lib_fileValidation from "../lib/fileValidation.js";
import type * as lib_followUpNote from "../lib/followUpNote.js";
import type * as lib_followUpOps from "../lib/followUpOps.js";
import type * as lib_followUpSettings from "../lib/followUpSettings.js";
import type * as lib_formFieldTypes from "../lib/formFieldTypes.js";
import type * as lib_groqTranscription from "../lib/groqTranscription.js";
import type * as lib_groupAgentCore from "../lib/groupAgentCore.js";
import type * as lib_groupAuth from "../lib/groupAuth.js";
import type * as lib_groupAvatar from "../lib/groupAvatar.js";
import type * as lib_groupAvatarOps from "../lib/groupAvatarOps.js";
import type * as lib_groupChatCore from "../lib/groupChatCore.js";
import type * as lib_groupCopilotTools from "../lib/groupCopilotTools.js";
import type * as lib_groupGuard from "../lib/groupGuard.js";
import type * as lib_groupMediaPolicy from "../lib/groupMediaPolicy.js";
import type * as lib_groupMemberLead from "../lib/groupMemberLead.js";
import type * as lib_groupMemberSearch from "../lib/groupMemberSearch.js";
import type * as lib_groupParticipantsStore from "../lib/groupParticipantsStore.js";
import type * as lib_groupPostCore from "../lib/groupPostCore.js";
import type * as lib_groupPostOps from "../lib/groupPostOps.js";
import type * as lib_groupPostPrompt from "../lib/groupPostPrompt.js";
import type * as lib_groupPostSchedule from "../lib/groupPostSchedule.js";
import type * as lib_handoffKeywords from "../lib/handoffKeywords.js";
import type * as lib_historyStamp from "../lib/historyStamp.js";
import type * as lib_hnbcrmLeads from "../lib/hnbcrmLeads.js";
import type * as lib_htmlExtract from "../lib/htmlExtract.js";
import type * as lib_imageSize from "../lib/imageSize.js";
import type * as lib_importJobOps from "../lib/importJobOps.js";
import type * as lib_importKeys from "../lib/importKeys.js";
import type * as lib_importMapping from "../lib/importMapping.js";
import type * as lib_inboundLeadWelcome from "../lib/inboundLeadWelcome.js";
import type * as lib_inboundLeadWelcomeHooks from "../lib/inboundLeadWelcomeHooks.js";
import type * as lib_inboundRouting from "../lib/inboundRouting.js";
import type * as lib_inboxLimits from "../lib/inboxLimits.js";
import type * as lib_inboxScope from "../lib/inboxScope.js";
import type * as lib_languageDetect from "../lib/languageDetect.js";
import type * as lib_languages from "../lib/languages.js";
import type * as lib_leadArchive from "../lib/leadArchive.js";
import type * as lib_leadAttribution from "../lib/leadAttribution.js";
import type * as lib_leadCascade from "../lib/leadCascade.js";
import type * as lib_leadChannel from "../lib/leadChannel.js";
import type * as lib_leadRef from "../lib/leadRef.js";
import type * as lib_leadStageMove from "../lib/leadStageMove.js";
import type * as lib_llm_index from "../lib/llm/index.js";
import type * as lib_llm_openaiCompatible from "../lib/llm/openaiCompatible.js";
import type * as lib_llm_registry from "../lib/llm/registry.js";
import type * as lib_llm_sanitize from "../lib/llm/sanitize.js";
import type * as lib_llm_types from "../lib/llm/types.js";
import type * as lib_llmOutputGuard from "../lib/llmOutputGuard.js";
import type * as lib_lockExpiry from "../lib/lockExpiry.js";
import type * as lib_mediaEnrichment from "../lib/mediaEnrichment.js";
import type * as lib_memberScope from "../lib/memberScope.js";
import type * as lib_memberScopeDb from "../lib/memberScopeDb.js";
import type * as lib_memberScopeRest from "../lib/memberScopeRest.js";
import type * as lib_messageRetry from "../lib/messageRetry.js";
import type * as lib_messageSearch from "../lib/messageSearch.js";
import type * as lib_metaAvatar from "../lib/metaAvatar.js";
import type * as lib_metaAvatarOps from "../lib/metaAvatarOps.js";
import type * as lib_metaDispatch from "../lib/metaDispatch.js";
import type * as lib_metaGraph from "../lib/metaGraph.js";
import type * as lib_metaHealth from "../lib/metaHealth.js";
import type * as lib_metaIdentity from "../lib/metaIdentity.js";
import type * as lib_metaInbound from "../lib/metaInbound.js";
import type * as lib_metaMessagingParse from "../lib/metaMessagingParse.js";
import type * as lib_metaOAuth from "../lib/metaOAuth.js";
import type * as lib_metaSend from "../lib/metaSend.js";
import type * as lib_metaSignedRequest from "../lib/metaSignedRequest.js";
import type * as lib_metaWhatsappAudio from "../lib/metaWhatsappAudio.js";
import type * as lib_notificationChannels from "../lib/notificationChannels.js";
import type * as lib_notificationCopy from "../lib/notificationCopy.js";
import type * as lib_notificationGroups from "../lib/notificationGroups.js";
import type * as lib_notificationPolicy from "../lib/notificationPolicy.js";
import type * as lib_notificationPrefs from "../lib/notificationPrefs.js";
import type * as lib_notificationResolve from "../lib/notificationResolve.js";
import type * as lib_notificationTargets from "../lib/notificationTargets.js";
import type * as lib_notify from "../lib/notify.js";
import type * as lib_oggOpus from "../lib/oggOpus.js";
import type * as lib_onboardingApply from "../lib/onboardingApply.js";
import type * as lib_onboardingBlocks from "../lib/onboardingBlocks.js";
import type * as lib_onboardingBudget from "../lib/onboardingBudget.js";
import type * as lib_onboardingChannelDefaults from "../lib/onboardingChannelDefaults.js";
import type * as lib_onboardingDraft from "../lib/onboardingDraft.js";
import type * as lib_onboardingDraftFilter from "../lib/onboardingDraftFilter.js";
import type * as lib_onboardingFunnel from "../lib/onboardingFunnel.js";
import type * as lib_onboardingInterviewer from "../lib/onboardingInterviewer.js";
import type * as lib_onboardingLimits from "../lib/onboardingLimits.js";
import type * as lib_onboardingModels from "../lib/onboardingModels.js";
import type * as lib_onboardingRestart from "../lib/onboardingRestart.js";
import type * as lib_onboardingRoadmap from "../lib/onboardingRoadmap.js";
import type * as lib_onboardingSetupContext from "../lib/onboardingSetupContext.js";
import type * as lib_onboardingStatus from "../lib/onboardingStatus.js";
import type * as lib_onboardingTemplates from "../lib/onboardingTemplates.js";
import type * as lib_onboardingTurn from "../lib/onboardingTurn.js";
import type * as lib_orgModules from "../lib/orgModules.js";
import type * as lib_orgModulesOps from "../lib/orgModulesOps.js";
import type * as lib_orgPhone from "../lib/orgPhone.js";
import type * as lib_orgSlug from "../lib/orgSlug.js";
import type * as lib_outboundDispatch from "../lib/outboundDispatch.js";
import type * as lib_outboundSideEffects from "../lib/outboundSideEffects.js";
import type * as lib_pairingErrors from "../lib/pairingErrors.js";
import type * as lib_pairingQuota from "../lib/pairingQuota.js";
import type * as lib_passwordResetConfig from "../lib/passwordResetConfig.js";
import type * as lib_pdfEmbeddedJpeg from "../lib/pdfEmbeddedJpeg.js";
import type * as lib_pdfExtract from "../lib/pdfExtract.js";
import type * as lib_pdfRead from "../lib/pdfRead.js";
import type * as lib_permissions from "../lib/permissions.js";
import type * as lib_phone from "../lib/phone.js";
import type * as lib_planChange from "../lib/planChange.js";
import type * as lib_plans from "../lib/plans.js";
import type * as lib_platformAdmin from "../lib/platformAdmin.js";
import type * as lib_platformAlert from "../lib/platformAlert.js";
import type * as lib_platformLlmFailure from "../lib/platformLlmFailure.js";
import type * as lib_platformPresence from "../lib/platformPresence.js";
import type * as lib_platformSentinel from "../lib/platformSentinel.js";
import type * as lib_platformStats from "../lib/platformStats.js";
import type * as lib_promptDateTime from "../lib/promptDateTime.js";
import type * as lib_promptEnvelope from "../lib/promptEnvelope.js";
import type * as lib_promptTimeAnchor from "../lib/promptTimeAnchor.js";
import type * as lib_prorata from "../lib/prorata.js";
import type * as lib_pushStore from "../lib/pushStore.js";
import type * as lib_quickReplyOps from "../lib/quickReplyOps.js";
import type * as lib_readOnly from "../lib/readOnly.js";
import type * as lib_refund from "../lib/refund.js";
import type * as lib_safeFetch from "../lib/safeFetch.js";
import type * as lib_safeFetchNode from "../lib/safeFetchNode.js";
import type * as lib_schedAgendaReads from "../lib/schedAgendaReads.js";
import type * as lib_schedAiChangeOps from "../lib/schedAiChangeOps.js";
import type * as lib_schedAiOps from "../lib/schedAiOps.js";
import type * as lib_schedAiState from "../lib/schedAiState.js";
import type * as lib_schedApprovalNotify from "../lib/schedApprovalNotify.js";
import type * as lib_schedAttendantTools from "../lib/schedAttendantTools.js";
import type * as lib_schedAvailability from "../lib/schedAvailability.js";
import type * as lib_schedBookingEffects from "../lib/schedBookingEffects.js";
import type * as lib_schedBookingOps from "../lib/schedBookingOps.js";
import type * as lib_schedCandidates from "../lib/schedCandidates.js";
import type * as lib_schedClaimGuard from "../lib/schedClaimGuard.js";
import type * as lib_schedClaimJudge from "../lib/schedClaimJudge.js";
import type * as lib_schedClaimJudgeRun from "../lib/schedClaimJudgeRun.js";
import type * as lib_schedClaimState from "../lib/schedClaimState.js";
import type * as lib_schedConfigOps from "../lib/schedConfigOps.js";
import type * as lib_schedConfirmParser from "../lib/schedConfirmParser.js";
import type * as lib_schedConflictNotify from "../lib/schedConflictNotify.js";
import type * as lib_schedConstants from "../lib/schedConstants.js";
import type * as lib_schedCopilotOps from "../lib/schedCopilotOps.js";
import type * as lib_schedCopilotTools from "../lib/schedCopilotTools.js";
import type * as lib_schedCustomerNotice from "../lib/schedCustomerNotice.js";
import type * as lib_schedCustomerNoticeOps from "../lib/schedCustomerNoticeOps.js";
import type * as lib_schedCustomerNoticeQueue from "../lib/schedCustomerNoticeQueue.js";
import type * as lib_schedExceptionOps from "../lib/schedExceptionOps.js";
import type * as lib_schedGaps from "../lib/schedGaps.js";
import type * as lib_schedIntent from "../lib/schedIntent.js";
import type * as lib_schedInterpretOps from "../lib/schedInterpretOps.js";
import type * as lib_schedInterpretPure from "../lib/schedInterpretPure.js";
import type * as lib_schedOfferShown from "../lib/schedOfferShown.js";
import type * as lib_schedOffers from "../lib/schedOffers.js";
import type * as lib_schedOutcomeNotice from "../lib/schedOutcomeNotice.js";
import type * as lib_schedParty from "../lib/schedParty.js";
import type * as lib_schedProfessionalNotify from "../lib/schedProfessionalNotify.js";
import type * as lib_schedRead from "../lib/schedRead.js";
import type * as lib_schedRelativeDates from "../lib/schedRelativeDates.js";
import type * as lib_schedReminder from "../lib/schedReminder.js";
import type * as lib_schedReminderOps from "../lib/schedReminderOps.js";
import type * as lib_schedRestView from "../lib/schedRestView.js";
import type * as lib_schedRules from "../lib/schedRules.js";
import type * as lib_schedSafeText from "../lib/schedSafeText.js";
import type * as lib_schedScore from "../lib/schedScore.js";
import type * as lib_schedSearch from "../lib/schedSearch.js";
import type * as lib_schedSettingsDefaults from "../lib/schedSettingsDefaults.js";
import type * as lib_schedStatus from "../lib/schedStatus.js";
import type * as lib_schedTemplates from "../lib/schedTemplates.js";
import type * as lib_schedTime from "../lib/schedTime.js";
import type * as lib_schedTimeText from "../lib/schedTimeText.js";
import type * as lib_schedViews from "../lib/schedViews.js";
import type * as lib_searchFold from "../lib/searchFold.js";
import type * as lib_searchText from "../lib/searchText.js";
import type * as lib_secretCrypto from "../lib/secretCrypto.js";
import type * as lib_signInCheck from "../lib/signInCheck.js";
import type * as lib_startConversation from "../lib/startConversation.js";
import type * as lib_storageUsage from "../lib/storageUsage.js";
import type * as lib_subscriptionDescription from "../lib/subscriptionDescription.js";
import type * as lib_supportOps from "../lib/supportOps.js";
import type * as lib_supportTickets from "../lib/supportTickets.js";
import type * as lib_taskOps from "../lib/taskOps.js";
import type * as lib_taskSearchText from "../lib/taskSearchText.js";
import type * as lib_teamMessageClassify from "../lib/teamMessageClassify.js";
import type * as lib_telegramActions from "../lib/telegramActions.js";
import type * as lib_telegramApi from "../lib/telegramApi.js";
import type * as lib_telegramAssistant from "../lib/telegramAssistant.js";
import type * as lib_telegramCommands from "../lib/telegramCommands.js";
import type * as lib_telegramContext from "../lib/telegramContext.js";
import type * as lib_telegramCore from "../lib/telegramCore.js";
import type * as lib_telegramDrafts from "../lib/telegramDrafts.js";
import type * as lib_telegramFormat from "../lib/telegramFormat.js";
import type * as lib_telegramLinks from "../lib/telegramLinks.js";
import type * as lib_telegramMedia from "../lib/telegramMedia.js";
import type * as lib_telegramNotifications from "../lib/telegramNotifications.js";
import type * as lib_telegramOnboarding from "../lib/telegramOnboarding.js";
import type * as lib_telegramPacing from "../lib/telegramPacing.js";
import type * as lib_telegramQuota from "../lib/telegramQuota.js";
import type * as lib_telegramRelay from "../lib/telegramRelay.js";
import type * as lib_terms from "../lib/terms.js";
import type * as lib_transcriptionPolicy from "../lib/transcriptionPolicy.js";
import type * as lib_translationCore from "../lib/translationCore.js";
import type * as lib_translationGate from "../lib/translationGate.js";
import type * as lib_translationLang from "../lib/translationLang.js";
import type * as lib_translationOps from "../lib/translationOps.js";
import type * as lib_translationText from "../lib/translationText.js";
import type * as lib_tts from "../lib/tts.js";
import type * as lib_uiTheme from "../lib/uiTheme.js";
import type * as lib_unreadFields from "../lib/unreadFields.js";
import type * as lib_untrustedText from "../lib/untrustedText.js";
import type * as lib_usageMeter from "../lib/usageMeter.js";
import type * as lib_voiceNoteConvert from "../lib/voiceNoteConvert.js";
import type * as lib_voicePreview from "../lib/voicePreview.js";
import type * as lib_voicePreviewOps from "../lib/voicePreviewOps.js";
import type * as lib_webPush from "../lib/webPush.js";
import type * as lib_webhookDispatch from "../lib/webhookDispatch.js";
import type * as lib_whatsappCheck from "../lib/whatsappCheck.js";
import type * as lib_whatsappDispatch from "../lib/whatsappDispatch.js";
import type * as lib_whatsappParse from "../lib/whatsappParse.js";
import type * as lib_whatsappPricing from "../lib/whatsappPricing.js";
import type * as lib_whatsappText from "../lib/whatsappText.js";
import type * as lib_wizardDeferral from "../lib/wizardDeferral.js";
import type * as llmsTxt from "../llmsTxt.js";
import type * as messageRetry from "../messageRetry.js";
import type * as metaAvatar from "../metaAvatar.js";
import type * as metaMessaging from "../metaMessaging.js";
import type * as nodeActions from "../nodeActions.js";
import type * as notificationPreferences from "../notificationPreferences.js";
import type * as notifications from "../notifications.js";
import type * as onboarding from "../onboarding.js";
import type * as onboardingBudget from "../onboardingBudget.js";
import type * as onboardingChat from "../onboardingChat.js";
import type * as onboardingExtract from "../onboardingExtract.js";
import type * as onboardingHttp from "../onboardingHttp.js";
import type * as onboardingSeed from "../onboardingSeed.js";
import type * as onboardingSessions from "../onboardingSessions.js";
import type * as onboardingSources from "../onboardingSources.js";
import type * as openapiScheduling from "../openapiScheduling.js";
import type * as openapiSpec from "../openapiSpec.js";
import type * as opsAgendaTimezone from "../opsAgendaTimezone.js";
import type * as opsAgentProfile from "../opsAgentProfile.js";
import type * as opsAnonymous from "../opsAnonymous.js";
import type * as opsAttendant from "../opsAttendant.js";
import type * as opsBilling from "../opsBilling.js";
import type * as opsBridgeNumbers from "../opsBridgeNumbers.js";
import type * as opsBridgeReparse from "../opsBridgeReparse.js";
import type * as opsCalendar from "../opsCalendar.js";
import type * as opsContactAvatar from "../opsContactAvatar.js";
import type * as opsContactRelation from "../opsContactRelation.js";
import type * as opsMemberScope from "../opsMemberScope.js";
import type * as opsMeta from "../opsMeta.js";
import type * as opsMigration from "../opsMigration.js";
import type * as opsPlatformAdmin from "../opsPlatformAdmin.js";
import type * as opsPromptReplay from "../opsPromptReplay.js";
import type * as opsPurge from "../opsPurge.js";
import type * as opsSchedChangeTools from "../opsSchedChangeTools.js";
import type * as opsSchedPresenceConfirm from "../opsSchedPresenceConfirm.js";
import type * as opsSearchFold from "../opsSearchFold.js";
import type * as opsTasks from "../opsTasks.js";
import type * as opsTelegram from "../opsTelegram.js";
import type * as opsTranscription from "../opsTranscription.js";
import type * as opsUnreadIndex from "../opsUnreadIndex.js";
import type * as optOuts from "../optOuts.js";
import type * as orgModules from "../orgModules.js";
import type * as orgSecrets from "../orgSecrets.js";
import type * as organizations from "../organizations.js";
import type * as passwordReset from "../passwordReset.js";
import type * as pdfRead from "../pdfRead.js";
import type * as pdfReadState from "../pdfReadState.js";
import type * as phoneContactsImport from "../phoneContactsImport.js";
import type * as platformAdmin from "../platformAdmin.js";
import type * as platformAlerts from "../platformAlerts.js";
import type * as platformPresence from "../platformPresence.js";
import type * as platformSentinel from "../platformSentinel.js";
import type * as platformStats from "../platformStats.js";
import type * as push from "../push.js";
import type * as pushNode from "../pushNode.js";
import type * as quickReplies from "../quickReplies.js";
import type * as retention from "../retention.js";
import type * as router from "../router.js";
import type * as savedViews from "../savedViews.js";
import type * as scheduledMessages from "../scheduledMessages.js";
import type * as scheduling from "../scheduling.js";
import type * as schedulingAi from "../schedulingAi.js";
import type * as schedulingConfig from "../schedulingConfig.js";
import type * as schedulingCustomerNotices from "../schedulingCustomerNotices.js";
import type * as schedulingExceptions from "../schedulingExceptions.js";
import type * as schedulingInterpret from "../schedulingInterpret.js";
import type * as schedulingJobs from "../schedulingJobs.js";
import type * as schedulingMutations from "../schedulingMutations.js";
import type * as schedulingReminders from "../schedulingReminders.js";
import type * as schedulingRest from "../schedulingRest.js";
import type * as schemaPlatform from "../schemaPlatform.js";
import type * as schemaSupport from "../schemaSupport.js";
import type * as seed from "../seed.js";
import type * as startConversation from "../startConversation.js";
import type * as support from "../support.js";
import type * as supportAdmin from "../supportAdmin.js";
import type * as taskComments from "../taskComments.js";
import type * as taskLabels from "../taskLabels.js";
import type * as taskProjects from "../taskProjects.js";
import type * as tasks from "../tasks.js";
import type * as teamMembers from "../teamMembers.js";
import type * as telegram from "../telegram.js";
import type * as telegramCommands from "../telegramCommands.js";
import type * as telegramCopilot from "../telegramCopilot.js";
import type * as telegramFiles from "../telegramFiles.js";
import type * as telegramHttp from "../telegramHttp.js";
import type * as telegramQuota from "../telegramQuota.js";
import type * as telegramReconnect from "../telegramReconnect.js";
import type * as telegramReports from "../telegramReports.js";
import type * as terms from "../terms.js";
import type * as testReset from "../testReset.js";
import type * as transcription from "../transcription.js";
import type * as transcriptionRouting from "../transcriptionRouting.js";
import type * as translation from "../translation.js";
import type * as units from "../units.js";
import type * as vision from "../vision.js";
import type * as voiceReply from "../voiceReply.js";
import type * as voiceReplyNode from "../voiceReplyNode.js";
import type * as webhookTrigger from "../webhookTrigger.js";
import type * as webhooks from "../webhooks.js";
import type * as whatsapp from "../whatsapp.js";
import type * as whatsappTemplates from "../whatsappTemplates.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  activities: typeof activities;
  adSpend: typeof adSpend;
  agentEvals: typeof agentEvals;
  agentRuns: typeof agentRuns;
  aiDiagnostics: typeof aiDiagnostics;
  aiSettings: typeof aiSettings;
  aiSpend: typeof aiSpend;
  apiKeys: typeof apiKeys;
  appVersion: typeof appVersion;
  attendant: typeof attendant;
  attendantAgenda: typeof attendantAgenda;
  attendantAgendaFetch: typeof attendantAgendaFetch;
  attendantDraft: typeof attendantDraft;
  attendantFollowUp: typeof attendantFollowUp;
  auditLogs: typeof auditLogs;
  auth: typeof auth;
  authEmailTemplates: typeof authEmailTemplates;
  authEmails: typeof authEmails;
  authEntry: typeof authEntry;
  authHelpers: typeof authHelpers;
  billing: typeof billing;
  billingAdjust: typeof billingAdjust;
  billingAsaas: typeof billingAsaas;
  billingCron: typeof billingCron;
  billingHttp: typeof billingHttp;
  billingUnsub: typeof billingUnsub;
  boards: typeof boards;
  bridge: typeof bridge;
  calendar: typeof calendar;
  campaignWorker: typeof campaignWorker;
  campaigns: typeof campaigns;
  campaignsInternal: typeof campaignsInternal;
  centralAnalytics: typeof centralAnalytics;
  channelConfigs: typeof channelConfigs;
  channelHealth: typeof channelHealth;
  contactAvatar: typeof contactAvatar;
  contacts: typeof contacts;
  conversationRouting: typeof conversationRouting;
  conversations: typeof conversations;
  copilot: typeof copilot;
  copilotHttp: typeof copilotHttp;
  crons: typeof crons;
  dashboard: typeof dashboard;
  demoSim: typeof demoSim;
  departments: typeof departments;
  email: typeof email;
  emailTemplates: typeof emailTemplates;
  emailVerification: typeof emailVerification;
  embedScript: typeof embedScript;
  exports: typeof exports;
  fieldDefinitions: typeof fieldDefinitions;
  files: typeof files;
  formExperiments: typeof formExperiments;
  formPartials: typeof formPartials;
  formSubmissions: typeof formSubmissions;
  forms: typeof forms;
  groupAgent: typeof groupAgent;
  groupAvatar: typeof groupAvatar;
  groupChats: typeof groupChats;
  groupMedia: typeof groupMedia;
  groupMediaCleanup: typeof groupMediaCleanup;
  groupPostWorker: typeof groupPostWorker;
  groupPosts: typeof groupPosts;
  groupsInternal: typeof groupsInternal;
  handoffs: typeof handoffs;
  hnbcrmLeads: typeof hnbcrmLeads;
  http: typeof http;
  importRun: typeof importRun;
  imports: typeof imports;
  inboundLeadWelcome: typeof inboundLeadWelcome;
  leadSources: typeof leadSources;
  leads: typeof leads;
  "lib/agentKnowledge": typeof lib_agentKnowledge;
  "lib/agentPersonas": typeof lib_agentPersonas;
  "lib/agentProfileTexts": typeof lib_agentProfileTexts;
  "lib/agentRoutes": typeof lib_agentRoutes;
  "lib/agentSchedule": typeof lib_agentSchedule;
  "lib/agentSecurity": typeof lib_agentSecurity;
  "lib/agentTools": typeof lib_agentTools;
  "lib/aiDraftOps": typeof lib_aiDraftOps;
  "lib/aiSpend": typeof lib_aiSpend;
  "lib/aiStateQueue": typeof lib_aiStateQueue;
  "lib/aiStateReasons": typeof lib_aiStateReasons;
  "lib/appUrl": typeof lib_appUrl;
  "lib/asaasAdjust": typeof lib_asaasAdjust;
  "lib/asaasApi": typeof lib_asaasApi;
  "lib/asaasAudit": typeof lib_asaasAudit;
  "lib/asaasCheckout": typeof lib_asaasCheckout;
  "lib/asaasDescription": typeof lib_asaasDescription;
  "lib/asaasLifecycle": typeof lib_asaasLifecycle;
  "lib/attendanceLedger": typeof lib_attendanceLedger;
  "lib/attendanceUsage": typeof lib_attendanceUsage;
  "lib/attendantClassify": typeof lib_attendantClassify;
  "lib/attendantConfigOps": typeof lib_attendantConfigOps;
  "lib/attendantDraft": typeof lib_attendantDraft;
  "lib/attendantSeed": typeof lib_attendantSeed;
  "lib/auditDescription": typeof lib_auditDescription;
  "lib/auditText": typeof lib_auditText;
  "lib/auth": typeof lib_auth;
  "lib/avatarFetch": typeof lib_avatarFetch;
  "lib/batchGet": typeof lib_batchGet;
  "lib/billingInvoices": typeof lib_billingInvoices;
  "lib/billingMath": typeof lib_billingMath;
  "lib/billingNotify": typeof lib_billingNotify;
  "lib/billingPeriod": typeof lib_billingPeriod;
  "lib/billingUnsub": typeof lib_billingUnsub;
  "lib/billingViews": typeof lib_billingViews;
  "lib/boardOps": typeof lib_boardOps;
  "lib/botGuard": typeof lib_botGuard;
  "lib/botGuardOps": typeof lib_botGuardOps;
  "lib/brDocument": typeof lib_brDocument;
  "lib/bridgeAvatar": typeof lib_bridgeAvatar;
  "lib/bridgeGateway": typeof lib_bridgeGateway;
  "lib/bridgeGroups": typeof lib_bridgeGroups;
  "lib/bridgeHistory": typeof lib_bridgeHistory;
  "lib/bridgeMedia": typeof lib_bridgeMedia;
  "lib/bridgeMediaDownload": typeof lib_bridgeMediaDownload;
  "lib/bridgeMessageMutations": typeof lib_bridgeMessageMutations;
  "lib/bridgeNumberCheck": typeof lib_bridgeNumberCheck;
  "lib/bridgeParse": typeof lib_bridgeParse;
  "lib/bridgePresence": typeof lib_bridgePresence;
  "lib/bridgeRateFreeze": typeof lib_bridgeRateFreeze;
  "lib/bridgeSend": typeof lib_bridgeSend;
  "lib/bridgeSendError": typeof lib_bridgeSendError;
  "lib/bridgeSession": typeof lib_bridgeSession;
  "lib/bridgeSnapshot": typeof lib_bridgeSnapshot;
  "lib/calendarCore": typeof lib_calendarCore;
  "lib/calendarRules": typeof lib_calendarRules;
  "lib/campaignAudience": typeof lib_campaignAudience;
  "lib/campaignAuth": typeof lib_campaignAuth;
  "lib/campaignContext": typeof lib_campaignContext;
  "lib/campaignHooks": typeof lib_campaignHooks;
  "lib/campaignPacing": typeof lib_campaignPacing;
  "lib/campaignRender": typeof lib_campaignRender;
  "lib/cardCheckout": typeof lib_cardCheckout;
  "lib/centralDashboard": typeof lib_centralDashboard;
  "lib/cepLookup": typeof lib_cepLookup;
  "lib/channelHealthSignals": typeof lib_channelHealthSignals;
  "lib/channelReconnectCore": typeof lib_channelReconnectCore;
  "lib/channelResolve": typeof lib_channelResolve;
  "lib/channelTransport": typeof lib_channelTransport;
  "lib/chatText": typeof lib_chatText;
  "lib/checkoutItems": typeof lib_checkoutItems;
  "lib/checkoutLink": typeof lib_checkoutLink;
  "lib/checkoutLock": typeof lib_checkoutLock;
  "lib/checkoutPricing": typeof lib_checkoutPricing;
  "lib/contactAvatar": typeof lib_contactAvatar;
  "lib/contactAvatarOps": typeof lib_contactAvatarOps;
  "lib/contactRelation": typeof lib_contactRelation;
  "lib/contactRelationFilter": typeof lib_contactRelationFilter;
  "lib/contactRelationGuard": typeof lib_contactRelationGuard;
  "lib/contactRelationOps": typeof lib_contactRelationOps;
  "lib/contactSearchRank": typeof lib_contactSearchRank;
  "lib/contactTextSearch": typeof lib_contactTextSearch;
  "lib/conversationAiMode": typeof lib_conversationAiMode;
  "lib/conversationHolder": typeof lib_conversationHolder;
  "lib/conversationListFields": typeof lib_conversationListFields;
  "lib/conversationRuntime": typeof lib_conversationRuntime;
  "lib/conversationTiming": typeof lib_conversationTiming;
  "lib/conversationTransfer": typeof lib_conversationTransfer;
  "lib/copilotAttendantTools": typeof lib_copilotAttendantTools;
  "lib/copilotConfigPreview": typeof lib_copilotConfigPreview;
  "lib/copilotConfigTools": typeof lib_copilotConfigTools;
  "lib/copilotDates": typeof lib_copilotDates;
  "lib/copilotPendingActions": typeof lib_copilotPendingActions;
  "lib/copilotTurn": typeof lib_copilotTurn;
  "lib/cronGuard": typeof lib_cronGuard;
  "lib/csv": typeof lib_csv;
  "lib/cursor": typeof lib_cursor;
  "lib/disclosure": typeof lib_disclosure;
  "lib/emailAddress": typeof lib_emailAddress;
  "lib/emailVerification": typeof lib_emailVerification;
  "lib/entitlements": typeof lib_entitlements;
  "lib/entitlementsOps": typeof lib_entitlementsOps;
  "lib/executiveReport": typeof lib_executiveReport;
  "lib/exportColumns": typeof lib_exportColumns;
  "lib/exportSanitize": typeof lib_exportSanitize;
  "lib/externalAgenda": typeof lib_externalAgenda;
  "lib/fileQuotas": typeof lib_fileQuotas;
  "lib/fileRefs": typeof lib_fileRefs;
  "lib/fileValidation": typeof lib_fileValidation;
  "lib/followUpNote": typeof lib_followUpNote;
  "lib/followUpOps": typeof lib_followUpOps;
  "lib/followUpSettings": typeof lib_followUpSettings;
  "lib/formFieldTypes": typeof lib_formFieldTypes;
  "lib/groqTranscription": typeof lib_groqTranscription;
  "lib/groupAgentCore": typeof lib_groupAgentCore;
  "lib/groupAuth": typeof lib_groupAuth;
  "lib/groupAvatar": typeof lib_groupAvatar;
  "lib/groupAvatarOps": typeof lib_groupAvatarOps;
  "lib/groupChatCore": typeof lib_groupChatCore;
  "lib/groupCopilotTools": typeof lib_groupCopilotTools;
  "lib/groupGuard": typeof lib_groupGuard;
  "lib/groupMediaPolicy": typeof lib_groupMediaPolicy;
  "lib/groupMemberLead": typeof lib_groupMemberLead;
  "lib/groupMemberSearch": typeof lib_groupMemberSearch;
  "lib/groupParticipantsStore": typeof lib_groupParticipantsStore;
  "lib/groupPostCore": typeof lib_groupPostCore;
  "lib/groupPostOps": typeof lib_groupPostOps;
  "lib/groupPostPrompt": typeof lib_groupPostPrompt;
  "lib/groupPostSchedule": typeof lib_groupPostSchedule;
  "lib/handoffKeywords": typeof lib_handoffKeywords;
  "lib/historyStamp": typeof lib_historyStamp;
  "lib/hnbcrmLeads": typeof lib_hnbcrmLeads;
  "lib/htmlExtract": typeof lib_htmlExtract;
  "lib/imageSize": typeof lib_imageSize;
  "lib/importJobOps": typeof lib_importJobOps;
  "lib/importKeys": typeof lib_importKeys;
  "lib/importMapping": typeof lib_importMapping;
  "lib/inboundLeadWelcome": typeof lib_inboundLeadWelcome;
  "lib/inboundLeadWelcomeHooks": typeof lib_inboundLeadWelcomeHooks;
  "lib/inboundRouting": typeof lib_inboundRouting;
  "lib/inboxLimits": typeof lib_inboxLimits;
  "lib/inboxScope": typeof lib_inboxScope;
  "lib/languageDetect": typeof lib_languageDetect;
  "lib/languages": typeof lib_languages;
  "lib/leadArchive": typeof lib_leadArchive;
  "lib/leadAttribution": typeof lib_leadAttribution;
  "lib/leadCascade": typeof lib_leadCascade;
  "lib/leadChannel": typeof lib_leadChannel;
  "lib/leadRef": typeof lib_leadRef;
  "lib/leadStageMove": typeof lib_leadStageMove;
  "lib/llm/index": typeof lib_llm_index;
  "lib/llm/openaiCompatible": typeof lib_llm_openaiCompatible;
  "lib/llm/registry": typeof lib_llm_registry;
  "lib/llm/sanitize": typeof lib_llm_sanitize;
  "lib/llm/types": typeof lib_llm_types;
  "lib/llmOutputGuard": typeof lib_llmOutputGuard;
  "lib/lockExpiry": typeof lib_lockExpiry;
  "lib/mediaEnrichment": typeof lib_mediaEnrichment;
  "lib/memberScope": typeof lib_memberScope;
  "lib/memberScopeDb": typeof lib_memberScopeDb;
  "lib/memberScopeRest": typeof lib_memberScopeRest;
  "lib/messageRetry": typeof lib_messageRetry;
  "lib/messageSearch": typeof lib_messageSearch;
  "lib/metaAvatar": typeof lib_metaAvatar;
  "lib/metaAvatarOps": typeof lib_metaAvatarOps;
  "lib/metaDispatch": typeof lib_metaDispatch;
  "lib/metaGraph": typeof lib_metaGraph;
  "lib/metaHealth": typeof lib_metaHealth;
  "lib/metaIdentity": typeof lib_metaIdentity;
  "lib/metaInbound": typeof lib_metaInbound;
  "lib/metaMessagingParse": typeof lib_metaMessagingParse;
  "lib/metaOAuth": typeof lib_metaOAuth;
  "lib/metaSend": typeof lib_metaSend;
  "lib/metaSignedRequest": typeof lib_metaSignedRequest;
  "lib/metaWhatsappAudio": typeof lib_metaWhatsappAudio;
  "lib/notificationChannels": typeof lib_notificationChannels;
  "lib/notificationCopy": typeof lib_notificationCopy;
  "lib/notificationGroups": typeof lib_notificationGroups;
  "lib/notificationPolicy": typeof lib_notificationPolicy;
  "lib/notificationPrefs": typeof lib_notificationPrefs;
  "lib/notificationResolve": typeof lib_notificationResolve;
  "lib/notificationTargets": typeof lib_notificationTargets;
  "lib/notify": typeof lib_notify;
  "lib/oggOpus": typeof lib_oggOpus;
  "lib/onboardingApply": typeof lib_onboardingApply;
  "lib/onboardingBlocks": typeof lib_onboardingBlocks;
  "lib/onboardingBudget": typeof lib_onboardingBudget;
  "lib/onboardingChannelDefaults": typeof lib_onboardingChannelDefaults;
  "lib/onboardingDraft": typeof lib_onboardingDraft;
  "lib/onboardingDraftFilter": typeof lib_onboardingDraftFilter;
  "lib/onboardingFunnel": typeof lib_onboardingFunnel;
  "lib/onboardingInterviewer": typeof lib_onboardingInterviewer;
  "lib/onboardingLimits": typeof lib_onboardingLimits;
  "lib/onboardingModels": typeof lib_onboardingModels;
  "lib/onboardingRestart": typeof lib_onboardingRestart;
  "lib/onboardingRoadmap": typeof lib_onboardingRoadmap;
  "lib/onboardingSetupContext": typeof lib_onboardingSetupContext;
  "lib/onboardingStatus": typeof lib_onboardingStatus;
  "lib/onboardingTemplates": typeof lib_onboardingTemplates;
  "lib/onboardingTurn": typeof lib_onboardingTurn;
  "lib/orgModules": typeof lib_orgModules;
  "lib/orgModulesOps": typeof lib_orgModulesOps;
  "lib/orgPhone": typeof lib_orgPhone;
  "lib/orgSlug": typeof lib_orgSlug;
  "lib/outboundDispatch": typeof lib_outboundDispatch;
  "lib/outboundSideEffects": typeof lib_outboundSideEffects;
  "lib/pairingErrors": typeof lib_pairingErrors;
  "lib/pairingQuota": typeof lib_pairingQuota;
  "lib/passwordResetConfig": typeof lib_passwordResetConfig;
  "lib/pdfEmbeddedJpeg": typeof lib_pdfEmbeddedJpeg;
  "lib/pdfExtract": typeof lib_pdfExtract;
  "lib/pdfRead": typeof lib_pdfRead;
  "lib/permissions": typeof lib_permissions;
  "lib/phone": typeof lib_phone;
  "lib/planChange": typeof lib_planChange;
  "lib/plans": typeof lib_plans;
  "lib/platformAdmin": typeof lib_platformAdmin;
  "lib/platformAlert": typeof lib_platformAlert;
  "lib/platformLlmFailure": typeof lib_platformLlmFailure;
  "lib/platformPresence": typeof lib_platformPresence;
  "lib/platformSentinel": typeof lib_platformSentinel;
  "lib/platformStats": typeof lib_platformStats;
  "lib/promptDateTime": typeof lib_promptDateTime;
  "lib/promptEnvelope": typeof lib_promptEnvelope;
  "lib/promptTimeAnchor": typeof lib_promptTimeAnchor;
  "lib/prorata": typeof lib_prorata;
  "lib/pushStore": typeof lib_pushStore;
  "lib/quickReplyOps": typeof lib_quickReplyOps;
  "lib/readOnly": typeof lib_readOnly;
  "lib/refund": typeof lib_refund;
  "lib/safeFetch": typeof lib_safeFetch;
  "lib/safeFetchNode": typeof lib_safeFetchNode;
  "lib/schedAgendaReads": typeof lib_schedAgendaReads;
  "lib/schedAiChangeOps": typeof lib_schedAiChangeOps;
  "lib/schedAiOps": typeof lib_schedAiOps;
  "lib/schedAiState": typeof lib_schedAiState;
  "lib/schedApprovalNotify": typeof lib_schedApprovalNotify;
  "lib/schedAttendantTools": typeof lib_schedAttendantTools;
  "lib/schedAvailability": typeof lib_schedAvailability;
  "lib/schedBookingEffects": typeof lib_schedBookingEffects;
  "lib/schedBookingOps": typeof lib_schedBookingOps;
  "lib/schedCandidates": typeof lib_schedCandidates;
  "lib/schedClaimGuard": typeof lib_schedClaimGuard;
  "lib/schedClaimJudge": typeof lib_schedClaimJudge;
  "lib/schedClaimJudgeRun": typeof lib_schedClaimJudgeRun;
  "lib/schedClaimState": typeof lib_schedClaimState;
  "lib/schedConfigOps": typeof lib_schedConfigOps;
  "lib/schedConfirmParser": typeof lib_schedConfirmParser;
  "lib/schedConflictNotify": typeof lib_schedConflictNotify;
  "lib/schedConstants": typeof lib_schedConstants;
  "lib/schedCopilotOps": typeof lib_schedCopilotOps;
  "lib/schedCopilotTools": typeof lib_schedCopilotTools;
  "lib/schedCustomerNotice": typeof lib_schedCustomerNotice;
  "lib/schedCustomerNoticeOps": typeof lib_schedCustomerNoticeOps;
  "lib/schedCustomerNoticeQueue": typeof lib_schedCustomerNoticeQueue;
  "lib/schedExceptionOps": typeof lib_schedExceptionOps;
  "lib/schedGaps": typeof lib_schedGaps;
  "lib/schedIntent": typeof lib_schedIntent;
  "lib/schedInterpretOps": typeof lib_schedInterpretOps;
  "lib/schedInterpretPure": typeof lib_schedInterpretPure;
  "lib/schedOfferShown": typeof lib_schedOfferShown;
  "lib/schedOffers": typeof lib_schedOffers;
  "lib/schedOutcomeNotice": typeof lib_schedOutcomeNotice;
  "lib/schedParty": typeof lib_schedParty;
  "lib/schedProfessionalNotify": typeof lib_schedProfessionalNotify;
  "lib/schedRead": typeof lib_schedRead;
  "lib/schedRelativeDates": typeof lib_schedRelativeDates;
  "lib/schedReminder": typeof lib_schedReminder;
  "lib/schedReminderOps": typeof lib_schedReminderOps;
  "lib/schedRestView": typeof lib_schedRestView;
  "lib/schedRules": typeof lib_schedRules;
  "lib/schedSafeText": typeof lib_schedSafeText;
  "lib/schedScore": typeof lib_schedScore;
  "lib/schedSearch": typeof lib_schedSearch;
  "lib/schedSettingsDefaults": typeof lib_schedSettingsDefaults;
  "lib/schedStatus": typeof lib_schedStatus;
  "lib/schedTemplates": typeof lib_schedTemplates;
  "lib/schedTime": typeof lib_schedTime;
  "lib/schedTimeText": typeof lib_schedTimeText;
  "lib/schedViews": typeof lib_schedViews;
  "lib/searchFold": typeof lib_searchFold;
  "lib/searchText": typeof lib_searchText;
  "lib/secretCrypto": typeof lib_secretCrypto;
  "lib/signInCheck": typeof lib_signInCheck;
  "lib/startConversation": typeof lib_startConversation;
  "lib/storageUsage": typeof lib_storageUsage;
  "lib/subscriptionDescription": typeof lib_subscriptionDescription;
  "lib/supportOps": typeof lib_supportOps;
  "lib/supportTickets": typeof lib_supportTickets;
  "lib/taskOps": typeof lib_taskOps;
  "lib/taskSearchText": typeof lib_taskSearchText;
  "lib/teamMessageClassify": typeof lib_teamMessageClassify;
  "lib/telegramActions": typeof lib_telegramActions;
  "lib/telegramApi": typeof lib_telegramApi;
  "lib/telegramAssistant": typeof lib_telegramAssistant;
  "lib/telegramCommands": typeof lib_telegramCommands;
  "lib/telegramContext": typeof lib_telegramContext;
  "lib/telegramCore": typeof lib_telegramCore;
  "lib/telegramDrafts": typeof lib_telegramDrafts;
  "lib/telegramFormat": typeof lib_telegramFormat;
  "lib/telegramLinks": typeof lib_telegramLinks;
  "lib/telegramMedia": typeof lib_telegramMedia;
  "lib/telegramNotifications": typeof lib_telegramNotifications;
  "lib/telegramOnboarding": typeof lib_telegramOnboarding;
  "lib/telegramPacing": typeof lib_telegramPacing;
  "lib/telegramQuota": typeof lib_telegramQuota;
  "lib/telegramRelay": typeof lib_telegramRelay;
  "lib/terms": typeof lib_terms;
  "lib/transcriptionPolicy": typeof lib_transcriptionPolicy;
  "lib/translationCore": typeof lib_translationCore;
  "lib/translationGate": typeof lib_translationGate;
  "lib/translationLang": typeof lib_translationLang;
  "lib/translationOps": typeof lib_translationOps;
  "lib/translationText": typeof lib_translationText;
  "lib/tts": typeof lib_tts;
  "lib/uiTheme": typeof lib_uiTheme;
  "lib/unreadFields": typeof lib_unreadFields;
  "lib/untrustedText": typeof lib_untrustedText;
  "lib/usageMeter": typeof lib_usageMeter;
  "lib/voiceNoteConvert": typeof lib_voiceNoteConvert;
  "lib/voicePreview": typeof lib_voicePreview;
  "lib/voicePreviewOps": typeof lib_voicePreviewOps;
  "lib/webPush": typeof lib_webPush;
  "lib/webhookDispatch": typeof lib_webhookDispatch;
  "lib/whatsappCheck": typeof lib_whatsappCheck;
  "lib/whatsappDispatch": typeof lib_whatsappDispatch;
  "lib/whatsappParse": typeof lib_whatsappParse;
  "lib/whatsappPricing": typeof lib_whatsappPricing;
  "lib/whatsappText": typeof lib_whatsappText;
  "lib/wizardDeferral": typeof lib_wizardDeferral;
  llmsTxt: typeof llmsTxt;
  messageRetry: typeof messageRetry;
  metaAvatar: typeof metaAvatar;
  metaMessaging: typeof metaMessaging;
  nodeActions: typeof nodeActions;
  notificationPreferences: typeof notificationPreferences;
  notifications: typeof notifications;
  onboarding: typeof onboarding;
  onboardingBudget: typeof onboardingBudget;
  onboardingChat: typeof onboardingChat;
  onboardingExtract: typeof onboardingExtract;
  onboardingHttp: typeof onboardingHttp;
  onboardingSeed: typeof onboardingSeed;
  onboardingSessions: typeof onboardingSessions;
  onboardingSources: typeof onboardingSources;
  openapiScheduling: typeof openapiScheduling;
  openapiSpec: typeof openapiSpec;
  opsAgendaTimezone: typeof opsAgendaTimezone;
  opsAgentProfile: typeof opsAgentProfile;
  opsAnonymous: typeof opsAnonymous;
  opsAttendant: typeof opsAttendant;
  opsBilling: typeof opsBilling;
  opsBridgeNumbers: typeof opsBridgeNumbers;
  opsBridgeReparse: typeof opsBridgeReparse;
  opsCalendar: typeof opsCalendar;
  opsContactAvatar: typeof opsContactAvatar;
  opsContactRelation: typeof opsContactRelation;
  opsMemberScope: typeof opsMemberScope;
  opsMeta: typeof opsMeta;
  opsMigration: typeof opsMigration;
  opsPlatformAdmin: typeof opsPlatformAdmin;
  opsPromptReplay: typeof opsPromptReplay;
  opsPurge: typeof opsPurge;
  opsSchedChangeTools: typeof opsSchedChangeTools;
  opsSchedPresenceConfirm: typeof opsSchedPresenceConfirm;
  opsSearchFold: typeof opsSearchFold;
  opsTasks: typeof opsTasks;
  opsTelegram: typeof opsTelegram;
  opsTranscription: typeof opsTranscription;
  opsUnreadIndex: typeof opsUnreadIndex;
  optOuts: typeof optOuts;
  orgModules: typeof orgModules;
  orgSecrets: typeof orgSecrets;
  organizations: typeof organizations;
  passwordReset: typeof passwordReset;
  pdfRead: typeof pdfRead;
  pdfReadState: typeof pdfReadState;
  phoneContactsImport: typeof phoneContactsImport;
  platformAdmin: typeof platformAdmin;
  platformAlerts: typeof platformAlerts;
  platformPresence: typeof platformPresence;
  platformSentinel: typeof platformSentinel;
  platformStats: typeof platformStats;
  push: typeof push;
  pushNode: typeof pushNode;
  quickReplies: typeof quickReplies;
  retention: typeof retention;
  router: typeof router;
  savedViews: typeof savedViews;
  scheduledMessages: typeof scheduledMessages;
  scheduling: typeof scheduling;
  schedulingAi: typeof schedulingAi;
  schedulingConfig: typeof schedulingConfig;
  schedulingCustomerNotices: typeof schedulingCustomerNotices;
  schedulingExceptions: typeof schedulingExceptions;
  schedulingInterpret: typeof schedulingInterpret;
  schedulingJobs: typeof schedulingJobs;
  schedulingMutations: typeof schedulingMutations;
  schedulingReminders: typeof schedulingReminders;
  schedulingRest: typeof schedulingRest;
  schemaPlatform: typeof schemaPlatform;
  schemaSupport: typeof schemaSupport;
  seed: typeof seed;
  startConversation: typeof startConversation;
  support: typeof support;
  supportAdmin: typeof supportAdmin;
  taskComments: typeof taskComments;
  taskLabels: typeof taskLabels;
  taskProjects: typeof taskProjects;
  tasks: typeof tasks;
  teamMembers: typeof teamMembers;
  telegram: typeof telegram;
  telegramCommands: typeof telegramCommands;
  telegramCopilot: typeof telegramCopilot;
  telegramFiles: typeof telegramFiles;
  telegramHttp: typeof telegramHttp;
  telegramQuota: typeof telegramQuota;
  telegramReconnect: typeof telegramReconnect;
  telegramReports: typeof telegramReports;
  terms: typeof terms;
  testReset: typeof testReset;
  transcription: typeof transcription;
  transcriptionRouting: typeof transcriptionRouting;
  translation: typeof translation;
  units: typeof units;
  vision: typeof vision;
  voiceReply: typeof voiceReply;
  voiceReplyNode: typeof voiceReplyNode;
  webhookTrigger: typeof webhookTrigger;
  webhooks: typeof webhooks;
  whatsapp: typeof whatsapp;
  whatsappTemplates: typeof whatsappTemplates;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  resend: {
    lib: {
      cancelEmail: FunctionReference<
        "mutation",
        "internal",
        { emailId: string },
        null
      >;
      cleanupAbandonedEmails: FunctionReference<
        "mutation",
        "internal",
        { olderThan?: number },
        null
      >;
      cleanupOldEmails: FunctionReference<
        "mutation",
        "internal",
        { olderThan?: number },
        null
      >;
      createManualEmail: FunctionReference<
        "mutation",
        "internal",
        {
          from: string;
          headers?: Array<{ name: string; value: string }>;
          replyTo?: Array<string>;
          subject: string;
          to: Array<string> | string;
        },
        string
      >;
      get: FunctionReference<
        "query",
        "internal",
        { emailId: string },
        {
          bcc?: Array<string>;
          bounced?: boolean;
          cc?: Array<string>;
          clicked?: boolean;
          complained: boolean;
          createdAt: number;
          deliveryDelayed?: boolean;
          errorMessage?: string;
          failed?: boolean;
          finalizedAt: number;
          from: string;
          headers?: Array<{ name: string; value: string }>;
          html?: string;
          opened: boolean;
          replyTo: Array<string>;
          resendId?: string;
          segment: number;
          status:
            | "waiting"
            | "queued"
            | "cancelled"
            | "sent"
            | "delivered"
            | "delivery_delayed"
            | "bounced"
            | "failed";
          subject?: string;
          template?: {
            id: string;
            variables?: Record<string, string | number>;
          };
          text?: string;
          to: Array<string>;
        } | null
      >;
      getStatus: FunctionReference<
        "query",
        "internal",
        { emailId: string },
        {
          bounced: boolean;
          clicked: boolean;
          complained: boolean;
          deliveryDelayed: boolean;
          errorMessage: string | null;
          failed: boolean;
          opened: boolean;
          status:
            | "waiting"
            | "queued"
            | "cancelled"
            | "sent"
            | "delivered"
            | "delivery_delayed"
            | "bounced"
            | "failed";
        } | null
      >;
      handleEmailEvent: FunctionReference<
        "mutation",
        "internal",
        { event: any },
        null
      >;
      sendEmail: FunctionReference<
        "mutation",
        "internal",
        {
          bcc?: Array<string>;
          cc?: Array<string>;
          from: string;
          headers?: Array<{ name: string; value: string }>;
          html?: string;
          options: {
            apiKey: string;
            initialBackoffMs: number;
            onEmailEvent?: { fnHandle: string };
            retryAttempts: number;
            testMode: boolean;
          };
          replyTo?: Array<string>;
          subject?: string;
          template?: {
            id: string;
            variables?: Record<string, string | number>;
          };
          text?: string;
          to: Array<string>;
        },
        string
      >;
      updateManualEmail: FunctionReference<
        "mutation",
        "internal",
        {
          emailId: string;
          errorMessage?: string;
          resendId?: string;
          status:
            | "waiting"
            | "queued"
            | "cancelled"
            | "sent"
            | "delivered"
            | "delivery_delayed"
            | "bounced"
            | "failed";
        },
        null
      >;
    };
  };
};
