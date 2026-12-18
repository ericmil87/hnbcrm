import { LEGAL_ENTITY, legalIdentification, type LegalEntity } from "@/lib/legalEntity";
import { Trans } from "@lingui/react/macro";

interface LegalIdentificationProps {
  entity?: LegalEntity;
  className?: string;
}

/** Quem vende: nome, CPF/CNPJ, endereço e e-mails (Decreto 7.962/2013). */
export function LegalIdentification({ entity = LEGAL_ENTITY, className }: LegalIdentificationProps) {
  const id = legalIdentification(entity);
  const dpoEmail = entity.dpoEmail;
  return (
    <address className={className ?? "text-caption not-italic text-text-muted"}>
      <span>{id.name}</span>
      {" · "}
      {id.incomplete ? (
        <span><Trans>CPF/CNPJ e endereço: em atualização</Trans></span>
      ) : (
        <span>
          {id.document.replace(/\D/g, "").length === 14 ? "CNPJ" : "CPF"} {id.document} · {id.address}
        </span>
      )}
      {" · "}
      <a href={`mailto:${entity.email}`} className="underline underline-offset-2 hover:text-text-primary">
        {entity.email}
      </a>
      {" · "}
      <Trans>
        Encarregado de dados: <a href={`mailto:${entity.dpoEmail}`} className="underline underline-offset-2 hover:text-text-primary">{dpoEmail}</a>
      </Trans>
    </address>
  );
}
