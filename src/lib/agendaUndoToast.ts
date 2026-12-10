/**
 * Quanto tempo o toast com "Desfazer" fica na tela (ms). O padrão do sonner (4 s) some antes de a pessoa ler e tocar
 * no celular; 10 s coincide com a janela em que o aviso ao cliente ainda pode ser cancelado pelo servidor.
 */
export const UNDO_TOAST_MS = 10_000;

/**
 * Opções de todo toast da agenda que oferece desfazer: a ação e a duração saem JUNTAS daqui, então não dá para
 * esquecer a duração (o guard de `agendaTouchGuard.test.ts` proíbe `action: { label: ...desfazer... }` fora deste arquivo).
 * `extra` acrescenta o que for do toast (ex.: `cancel` "Abrir conversa") e `duration` só muda o tempo de propósito.
 */
export function undoToastOptions<T extends object = Record<never, never>>(
  label: string,
  onClick: () => void,
  extra?: T & { duration?: number }
): T & { duration: number; action: { label: string; onClick: () => void } } {
  return { duration: UNDO_TOAST_MS, ...(extra as T), action: { label, onClick } };
}
