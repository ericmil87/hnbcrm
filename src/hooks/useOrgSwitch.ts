import { useCallback, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { pathAfterOrgSwitch } from "@/lib/orgSwitch";

/**
 * Troca de organização escolhida pela pessoa. Saindo de uma org ativa, a URL perde os deep-links de entidade
 * (senão a conversa/tarefa da org anterior seguiria aberta dentro da nova), e a org só muda quando essa navegação
 * passa: uma tela com mudança por salvar (`useBlocker`) segura as duas juntas, e quem desiste continua onde estava.
 * Da tela de boas-vindas (sem org ativa) o link é mantido: pode ser o do e-mail para aquela org.
 */
export function useOrgSwitch<Id extends string>(activeOrgId: Id | null, setOrgId: (orgId: Id) => void) {
  const navigate = useNavigate();
  const location = useLocation();
  const [pending, setPending] = useState<{ orgSwitch: Id } | null>(null);

  // No render, e não num efeito: a tela da org anterior nunca é desenhada com a URL nova. A comparação é por
  // identidade, então a entrada que volta do histórico (F5, voltar) não troca nada.
  if (pending && location.state === pending) {
    setPending(null);
    setOrgId(pending.orgSwitch);
  }

  return useCallback(
    (orgId: Id, opts?: { keepUrl?: boolean }) => {
      if (!activeOrgId || orgId === activeOrgId || opts?.keepUrl) return setOrgId(orgId);
      const state = { orgSwitch: orgId };
      setPending(state);
      void navigate(pathAfterOrgSwitch(location.pathname, location.search), { replace: true, state });
    },
    [activeOrgId, location.pathname, location.search, navigate, setOrgId]
  );
}
