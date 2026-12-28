/** O campo é novo e opcional: um servidor que ainda não o manda (ou manda `false`) não mostra a nota. */
export const wantsCohortNote = (access: object): boolean => (access as { cohortNote?: unknown }).cohortNote === true;

/**
 * Nota de primeira abertura de Relatórios ("a conversão mudou"), dispensada por pessoa e conta. O id do
 * membro já é único por conta. Não há onde gravar isto no servidor: fica no navegador, e quem trocar de
 * aparelho vê a nota mais uma vez.
 */
const key = (memberId: string) => `hnbcrm:reports-conversion-note:${memberId}`;

export function isConversionNoteDismissed(memberId: string): boolean {
  try {
    return localStorage.getItem(key(memberId)) === "1";
  } catch {
    // Sem armazenamento a nota voltaria a cada abertura: melhor não mostrar.
    return true;
  }
}

export function dismissConversionNote(memberId: string): void {
  try {
    localStorage.setItem(key(memberId), "1");
  } catch {
    // Some só até a próxima abertura.
  }
}
