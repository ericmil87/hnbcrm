import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { InstallIosSheet } from "@/components/pwa/InstallIosSteps";
import { usePushSubscription } from "@/hooks/usePushSubscription";
import type { InboxNotification } from "@/lib/notificationInbox";
import { getNotificationUiState, inviteWaitMs } from "@/lib/notificationUiState";
import { listenToServiceWorker } from "@/lib/push/closeReadNotifications";
import { markInviteShown, planInvite, readInviteAt } from "@/lib/push/pushInvite";
import { closeReadDeviceNotifications } from "@/lib/push/readOnDevice";
import { t } from "@lingui/core/macro";

/** Mesma janela do sino (a query é compartilhada pelo Convex, sem custo extra). */
const FEED_WINDOW = 10;

/**
 * Peça invisível do push no app, montada uma vez dentro do AppShell (logado, por organização):
 *  - re-sincroniza a assinatura a cada abertura/troca de org;
 *  - escuta o service worker (`hnb:navigate`, `hnb:push-resubscribed`);
 *  - fecha no aparelho os avisos que já foram lidos;
 *  - convida (um toast, nunca no load, 1×/7 dias) depois do 1º pedido de ajuda/mensagem atribuída.
 */
export function PushLifecycle({ organizationId }: { organizationId: Id<"organizations"> }) {
  const push = usePushSubscription(organizationId);
  const navigate = useNavigate();
  const location = useLocation();
  const { hidden, ready, status, resync, enable } = push;
  const [installOpen, setInstallOpen] = useState(false);

  // Re-sync a cada abertura logada (e a cada troca de org, que remonta o AppShell).
  const syncedRef = useRef(false);
  useEffect(() => {
    if (hidden || !ready || status === "loading" || syncedRef.current) return;
    syncedRef.current = true;
    void resync();
  }, [hidden, ready, status, resync]);

  // Mensagens do service worker.
  const resyncRef = useRef(resync);
  const navigateRef = useRef(navigate);
  useEffect(() => {
    resyncRef.current = resync;
    navigateRef.current = navigate;
  });
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    return listenToServiceWorker(navigator.serviceWorker, {
      onNavigate: (url) => navigateRef.current(url),
      onResubscribed: () => void resyncRef.current(),
    });
  }, []);

  const summary = useQuery(api.notifications.unreadSummary, hidden ? "skip" : { organizationId });
  const feedArgs = useMemo(
    () => ({ organizationId, unreadOnly: true, paginationOpts: { numItems: FEED_WINDOW, cursor: null } }),
    [organizationId],
  );
  const feed = useQuery(api.notifications.list, hidden ? "skip" : feedArgs) as { page?: InboxNotification[] } | undefined;
  const items = feed?.page;
  const unread = summary?.unread;

  // Fecha no aparelho o que já foi lido (abrir o app, ler em outro lugar, abrir a conversa).
  useEffect(() => {
    if (status !== "subscribed" || !items || unread === undefined) return;
    void closeReadDeviceNotifications({ organizationId, unreadIds: items.map((n) => n._id), unreadTotal: unread });
  }, [status, items, unread, organizationId]);

  // Convite contextual.
  const watermarkRef = useRef<number | null>(null);
  const invitedRef = useRef(false);
  const statusRef = useRef(status);
  const enableRef = useRef(enable);
  const openConversationRef = useRef<string | null>(null);
  const pendingInviteRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleInviteRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const showInvite = () => {
      if (statusRef.current === "needs-install") {
        markInviteShown(Date.now());
        toast(t`Instale o app para receber avisos neste aparelho, mesmo com o app fechado.`, {
          duration: 15000,
          action: { label: t`Como instalar`, onClick: () => setInstallOpen(true) },
        });
      } else if (statusRef.current === "default") {
        markInviteShown(Date.now());
        toast(t`Quer receber isso neste aparelho mesmo com o app fechado?`, {
          duration: 15000,
          action: { label: t`Ativar`, onClick: () => void enableRef.current({ toastOnError: true }) },
        });
      }
    };
    // O convite espera um silêncio sem toasts de chegada e nunca aparece com o sino aberto ou a pausa ativa.
    const schedule = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (!pendingInviteRef.current) return;
        if (inviteWaitMs({ ...getNotificationUiState(), now: Date.now() }) > 0) return schedule();
        pendingInviteRef.current = false;
        showInvite();
      }, inviteWaitMs({ ...getNotificationUiState(), now: Date.now() }));
    };
    scheduleInviteRef.current = schedule;
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);
  useEffect(() => {
    statusRef.current = status;
    enableRef.current = enable;
    openConversationRef.current = location.pathname.startsWith("/app/entrada") ? new URLSearchParams(location.search).get("conversation") : null;
  });
  useEffect(() => {
    if (!items || statusRef.current === "loading") return;
    const { invite, nextWatermark } = planInvite({
      watermark: watermarkRef.current,
      items,
      openConversationId: openConversationRef.current,
      status: statusRef.current,
      lastShownAt: readInviteAt(),
      now: Date.now(),
      shownThisSession: invitedRef.current,
    });
    watermarkRef.current = nextWatermark;
    if (!invite) return;
    invitedRef.current = true;
    pendingInviteRef.current = true;
    scheduleInviteRef.current();
  }, [items]);

  return <InstallIosSheet open={installOpen} onClose={() => setInstallOpen(false)} />;
}
