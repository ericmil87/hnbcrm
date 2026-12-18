import type { UiLocale } from "../uiLocale";
import { ptBR, type NotificationDictionary } from "./ptBR";
import { es } from "./es";
import { en } from "./en";

export type { NotificationDictionary };

/** `Record<UiLocale, …>`: adicionar um idioma em `UI_LOCALES` sem dicionário não compila. */
export const NOTIFICATION_DICTIONARIES: Record<UiLocale, NotificationDictionary> = { "pt-BR": ptBR, es, en };

export function dictionaryFor(locale: UiLocale | undefined): NotificationDictionary {
  return NOTIFICATION_DICTIONARIES[locale ?? "pt-BR"] ?? ptBR;
}
