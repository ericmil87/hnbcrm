import { useState } from "react";
import { useUnsavedGuard } from "@/components/settings/attendant/AttendantPanelFrame";
import { VocabularyView, type VocabularyViewProps } from "./VocabularyView";

/** The form plus "Sair sem salvar?" on leaving with changes. Needs a data router. */
export function VocabularyScreen(props: Omit<VocabularyViewProps, "onDirtyChange">) {
  const [dirty, setDirty] = useState(false);
  const guardDialog = useUnsavedGuard(dirty);
  return (
    <>
      <VocabularyView {...props} onDirtyChange={setDirty} />
      {guardDialog}
    </>
  );
}
