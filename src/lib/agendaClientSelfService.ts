/** O link público e o "cliente pode remarcar" ainda não têm função por trás: com falso, a tela não promete o que não existe. Reativa quando a função existir. */
export const CLIENT_SELF_SERVICE_READY = false;

/** "a IA" ou "a IA e o link público", conforme a função existir. */
export const AI_AND_LINK_TEXT = CLIENT_SELF_SERVICE_READY ? "a IA e o link público" : "a IA";
