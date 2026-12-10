import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { MailCheck } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { mutationErrorMessage } from "@/lib/errors";
import {
  confirmResultMessage,
  isEmailCodeComplete,
  normalizeEmailCode,
  requestResultMessage,
  resendWaitSeconds,
  type ConfirmReason,
  type RequestReason,
} from "@/lib/onboardingAccount";

interface AdminVerifyEmailViewProps {
  maskedEmail?: string | null;
  /** Cooldown of the last code (from the status query), ms epoch. */
  canResendAt?: number;
  onRequest: () => Promise<{ sent: boolean; reason?: RequestReason; canResendAt?: number }>;
  onConfirm: (code: string) => Promise<{ verified: boolean; reason?: ConfirmReason; attemptsLeft?: number }>;
  nowFn?: () => number;
}

/**
 * Centered card for the allowlisted owner whose e-mail is not confirmed yet. Same 6-digit flow and
 * messages as the onboarding card (`lib/onboardingAccount.ts`), but the code is only sent when asked.
 * When the confirmation lands, `platformAdmin.me` flips and the layout swaps this card for the panel.
 */
export function AdminVerifyEmailView({ maskedEmail, canResendAt, onRequest, onConfirm, nowFn = Date.now }: AdminVerifyEmailViewProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"request" | "confirm" | null>(null);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "info" | "error" } | null>(null);
  const [resendAt, setResendAt] = useState<number | undefined>(canResendAt);
  const [now, setNow] = useState(() => nowFn());
  const confirming = useRef(false);

  useEffect(() => {
    if (canResendAt !== undefined) setResendAt((cur) => Math.max(cur ?? 0, canResendAt));
  }, [canResendAt]);
  const wait = resendWaitSeconds(resendAt, now);
  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setInterval(() => setNow(nowFn()), 1000);
    return () => window.clearInterval(id);
  }, [wait > 0, nowFn]); // eslint-disable-line react-hooks/exhaustive-deps

  const request = async () => {
    setBusy("request");
    setMessage(null);
    try {
      const r = await onRequest();
      if (r.sent || r.reason === "cooldown") setSent(true);
      if (typeof r.canResendAt === "number") {
        setResendAt(r.canResendAt);
        setNow(nowFn());
      }
      setMessage({ text: requestResultMessage(r, maskedEmail), tone: r.sent ? "info" : "error" });
    } catch (e) {
      setMessage({ text: mutationErrorMessage(e, "Não foi possível enviar o código. Tente de novo."), tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  const confirm = async (value: string) => {
    if (!isEmailCodeComplete(value) || confirming.current) return;
    confirming.current = true;
    setBusy("confirm");
    setMessage(null);
    try {
      const r = await onConfirm(value);
      if (!r.verified) {
        setCode("");
        setMessage({ text: confirmResultMessage(r), tone: "error" });
      } else {
        setMessage({ text: confirmResultMessage(r), tone: "info" });
      }
    } catch (e) {
      setCode("");
      setMessage({ text: mutationErrorMessage(e, confirmResultMessage({ verified: false })), tone: "error" });
    } finally {
      confirming.current = false;
      setBusy(null);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void confirm(code);
  };

  return (
    <div className="flex min-h-screen supports-[height:100dvh]:min-h-[100dvh] items-center justify-center bg-surface-base p-4">
      <section aria-labelledby="admin-verify-title" className="w-full max-w-md rounded-card border border-border bg-surface-raised p-5 shadow-card md:p-6">
        <BrandLogo size="lg" decorative className="mb-4" />
        <h1 id="admin-verify-title" className="flex items-center gap-2 text-lg font-semibold text-text-primary">
          <MailCheck size={20} className="shrink-0 text-brand-500" aria-hidden="true" />
          Confirme o seu e-mail para acessar a administração
        </h1>
        <p className="mt-2 text-sm text-text-secondary">
          Para proteger a administração, confirme o e-mail da conta{maskedEmail ? ` (${maskedEmail})` : ""} com um código de 6 dígitos.
        </p>

        <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
          <Button type="button" variant={sent ? "secondary" : "primary"} loading={busy === "request"} disabled={busy !== null || wait > 0} onClick={() => void request()} className="w-full sm:w-auto">
            {wait > 0 ? (
              <>
                Reenviar código em <span className="tabular-nums">{wait}</span> s
              </>
            ) : sent ? (
              "Reenviar código"
            ) : (
              "Enviar código"
            )}
          </Button>
          <Input
            id="admin-email-code"
            label="Código de 6 dígitos"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            placeholder="000000"
            value={code}
            onChange={(e) => {
              const next = normalizeEmailCode(e.target.value);
              setCode(next);
              if (isEmailCodeComplete(next)) void confirm(next);
            }}
            disabled={busy === "confirm"}
            className="tabular-nums tracking-widest"
          />
          <Button type="submit" variant="primary" loading={busy === "confirm"} disabled={busy !== null || !isEmailCodeComplete(code)} className="w-full">
            Confirmar e-mail
          </Button>
        </form>
        <div aria-live="polite" className="mt-3 min-h-5">
          {message && <p className={message.tone === "error" ? "text-sm text-semantic-error" : "text-sm text-text-secondary"}>{message.text}</p>}
        </div>
      </section>
    </div>
  );
}

/** Container: masked address and cooldown from `getEmailVerificationStatus`, the two existing mutations. No admin data query. */
export function AdminVerifyEmail() {
  const status = useQuery(api.emailVerification.getEmailVerificationStatus, {}) as { verified: boolean; canResendAt?: number; maskedEmail?: string } | undefined;
  const request = useMutation(api.emailVerification.requestEmailVerificationCode);
  const confirm = useMutation(api.emailVerification.confirmEmailVerificationCode);
  return (
    <AdminVerifyEmailView
      maskedEmail={status?.maskedEmail ?? null}
      canResendAt={status?.canResendAt}
      onRequest={() => request({})}
      onConfirm={(code) => confirm({ code })}
    />
  );
}
