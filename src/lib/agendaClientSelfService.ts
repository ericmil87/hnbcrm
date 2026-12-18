/** O link público e o "cliente pode remarcar" ainda não têm função por trás: com falso, a tela não promete o que não existe. Reativa quando a função existir. */
export const CLIENT_SELF_SERVICE_READY = false;

/** "a IA" ou "a IA e o link público", conforme a função existir. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_AND_LINK_TEXT = CLIENT_SELF_SERVICE_READY ? "a IA e o link público" : "a IA";

/** O mesmo, curto, no começo de frase. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_AND_LINK_SHORT_CAP = CLIENT_SELF_SERVICE_READY ? "A IA e o link" : "A IA";

/** Sujeito e verbo concordam nos dois estados: "a IA pode" / "a IA e o link público podem". */
export function aiAndLinkVerb(ready: boolean, plural: string, singular: string): string {
  return ready ? plural : singular;
}

/** Frases já concordadas com o estado atual (`CLIENT_SELF_SERVICE_READY`). */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_AND_LINK_CAN = aiAndLinkVerb(CLIENT_SELF_SERVICE_READY, "podem", "pode");
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_AND_LINK_OFFER = aiAndLinkVerb(CLIENT_SELF_SERVICE_READY, "oferecem", "oferece");
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_AND_LINK_SHOW = aiAndLinkVerb(CLIENT_SELF_SERVICE_READY, "mostram", "mostra");
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const AI_AND_LINK_USE = aiAndLinkVerb(CLIENT_SELF_SERVICE_READY, "usam", "usa");
