import type { UiLocale } from "../uiLocale";
import { ptBR, type EmailDictionary } from "./ptBR";
import { es } from "./es";
import { en } from "./en";

export type { EmailDictionary };

/** `Record<UiLocale, …>`: adicionar um idioma em `UI_LOCALES` sem dicionário de e-mail não compila. */
export const EMAIL_DICTIONARIES: Record<UiLocale, EmailDictionary> = { "pt-BR": ptBR, es, en };

export function emailDictionary(locale: UiLocale | undefined): EmailDictionary {
  return EMAIL_DICTIONARIES[locale ?? "pt-BR"] ?? ptBR;
}
