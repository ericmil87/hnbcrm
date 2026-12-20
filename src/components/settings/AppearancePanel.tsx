import { useOutletContext } from "react-router";
import { Trans } from "@lingui/react/macro";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { AppearancePicker } from "./AppearancePicker";
import { appearanceSubtitle } from "./appearanceCopy";
import { CopilotFabSwitch } from "./CopilotFabSwitch";
import { LanguagePicker } from "./LanguagePicker";

export function AppearancePanel() {
  const { theme, setTheme, organizationId } = useOutletContext<AppOutletContext>();
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-text-primary"><Trans>Aparência</Trans></h2>
        <p className="mt-1 text-sm text-text-secondary">{appearanceSubtitle()}</p>
      </div>
      <AppearancePicker value={theme} onValueChange={setTheme} />
      <LanguagePicker organizationId={organizationId} />
      <CopilotFabSwitch organizationId={organizationId} />
    </section>
  );
}
