import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Lock, LogOut } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface ChangePasswordScreenProps {
  organizationId: Id<"organizations">;
  onSuccess: () => void;
  /** Saída da tela — quem não sabe a senha temporária não pode ficar preso aqui. */
  onSignOut: () => void;
}

export function ChangePasswordScreen({
  organizationId,
  onSuccess,
  onSignOut,
}: ChangePasswordScreenProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const changePassword = useAction(api.nodeActions.changePassword);

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!currentPassword) {
      newErrors.currentPassword = t`Senha atual é obrigatória.`;
    }
    if (!newPassword) {
      newErrors.newPassword = t`Nova senha é obrigatória.`;
    } else if (newPassword.length < 8) {
      newErrors.newPassword = t`A nova senha deve ter pelo menos 8 caracteres.`;
    }
    if (newPassword !== confirmPassword) {
      newErrors.confirmPassword = t`As senhas não coincidem.`;
    }
    if (newPassword === currentPassword && newPassword) {
      newErrors.newPassword = t`A nova senha deve ser diferente da atual.`;
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      await changePassword({
        organizationId,
        currentPassword,
        newPassword,
      });
      toast.success(t`Senha alterada com sucesso!`);
      onSuccess();
    } catch (error: any) {
      toast.error(error.message || t`Não foi possível alterar a senha.`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex items-center justify-center min-h-screen px-4 py-8 bg-surface-base">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-brand-500/10 mb-4">
            <Lock size={32} className="text-brand-500" />
          </div>
          <h1 className="text-2xl font-bold text-text-primary mb-2">
            <Trans>Alterar Senha</Trans>
          </h1>
          <p className="text-text-secondary text-sm">
            <Trans>Você precisa alterar sua senha temporária antes de continuar.</Trans>
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            label={t`Senha Atual`}
            type="password"
            value={currentPassword}
            onChange={(e) => {
              setCurrentPassword(e.target.value);
              setErrors((prev) => ({ ...prev, currentPassword: "" }));
            }}
            error={errors.currentPassword}
            placeholder={t`Digite sua senha atual`}
            autoComplete="current-password"
          />

          <Input
            label={t`Nova Senha`}
            type="password"
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              setErrors((prev) => ({ ...prev, newPassword: "" }));
            }}
            error={errors.newPassword}
            placeholder={t`Minimo 8 caracteres`}
            autoComplete="new-password"
          />

          <Input
            label={t`Confirmar Nova Senha`}
            type="password"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              setErrors((prev) => ({ ...prev, confirmPassword: "" }));
            }}
            error={errors.confirmPassword}
            placeholder={t`Repita a nova senha`}
            autoComplete="new-password"
          />

          <Button
            type="submit"
            disabled={isSubmitting}
            className="w-full"
            size="lg"
          >
            {isSubmitting ? t`Alterando...` : t`Alterar Senha`}
          </Button>
        </form>

        <button
          type="button"
          onClick={onSignOut}
          className="mt-4 w-full flex items-center justify-center gap-2 min-h-[44px] rounded-full text-sm font-medium text-text-muted hover:text-semantic-error transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500"
        >
          <LogOut size={16} />
          <Trans>Sair</Trans>
        </button>
      </div>
    </div>
  );
}
