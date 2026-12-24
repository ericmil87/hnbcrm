// Singular e plural em português, para a busca e para achar nomes em texto. Palavra já dobrada (`foldForSearch`).

/** A palavra (já dobrada) no singular e no plural, a partir de qualquer um dos dois: "batom" e "batons", "pincel" e "pincéis". */
export function wordForms(word: string): string[] {
  if (!/^[a-z]{3,}$/.test(word)) return [word];
  const endings: [RegExp, string[]][] = [
    [/(?:ao|oes)$/, ["ao", "aos", "oes"]],
    [/(?:m|ns)$/, ["m", "ns"]],
    [/il$/, ["il", "is", "eis", "ils"]],
    [/l$/, ["l", "is", "s"]],
    [/eis$/, ["eis", "el", "il", "ei"]],
    [/is$/, ["is", "l", "il", "i", "ises"]],
    [/r$/, ["r", "res"]],
    [/res$/, ["res", "r", "re"]],
    [/z$/, ["z", "zes"]],
    [/zes$/, ["zes", "z", "ze"]],
    [/ses$/, ["ses", "s", "se"]],
    [/s$/, ["", "s", "ses"]],
    [/$/, ["", "s"]],
  ];
  const [ending, forms] = endings.find(([pattern]) => pattern.test(word))!;
  return forms.map((form) => word.replace(ending, form));
}

/**
 * Formas a procurar num índice que só busca por prefixo ("batons" não acha "Batom"): a palavra e as outras formas dela,
 * menos as que uma forma já alcança.
 */
export function searchForms(token: string): string[] {
  const others = wordForms(token).filter((form) => form.length >= 3 && !form.startsWith(token));
  return [token, ...others.filter((form) => !others.some((other) => other !== form && form.startsWith(other)))];
}

/**
 * `searchForms` com a cota de leitura do termo DIVIDIDA, para a soma não passar de `budget`: a escrita digitada fica com
 * metade ou mais e as outras formas repartem o resto. Sem outra forma, o termo usa a cota inteira.
 */
export function searchFormBudget(token: string, budget: number): { term: string; limit: number }[] {
  const [, ...others] = searchForms(token);
  const share = others.length > 0 ? Math.max(1, Math.floor(budget / 2 / others.length)) : 0;
  return [{ term: token, limit: budget - share * others.length }, ...others.map((term) => ({ term, limit: share }))];
}
