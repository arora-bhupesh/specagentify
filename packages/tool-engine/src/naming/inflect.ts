const IRREGULAR: Readonly<Record<string, string>> = {
  person: 'people',
  man: 'men',
  woman: 'women',
  child: 'children',
  foot: 'feet',
  tooth: 'teeth',
  goose: 'geese',
  mouse: 'mice',
};

const IRREGULAR_PLURALS = new Set(Object.values(IRREGULAR));

const UNCOUNTABLE = new Set([
  'sheep',
  'fish',
  'series',
  'species',
  'data',
  'news',
  'info',
  'metadata',
  'media',
  'equipment',
  'information',
  'feedback',
  'analytics',
]);

/**
 * Small, dependency-free pluralisation so `pet` and `pets` collapse to one
 * resource name. Already-plural input is returned unchanged.
 */
export function toPlural(word: string): string {
  const w = word.toLowerCase();
  if (!w) return w;
  if (UNCOUNTABLE.has(w) || IRREGULAR_PLURALS.has(w)) return w;
  const irregular = IRREGULAR[w];
  if (irregular) return irregular;
  if (/(ss|us|is|x|ch|sh|z)$/.test(w)) return `${w}es`;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  if (w.endsWith('s')) return w;
  return `${w}s`;
}

/** Best-effort singular, used only for human description phrases. */
export function toSingular(word: string): string {
  const w = word.toLowerCase();
  for (const [singular, plural] of Object.entries(IRREGULAR)) {
    if (w === plural) return singular;
  }
  if (UNCOUNTABLE.has(w)) return w;
  if (/[^aeiou]ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(x|ch|sh|z|s)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}
