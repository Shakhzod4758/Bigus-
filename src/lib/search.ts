// Text normalisation for search, shared by the browser and the server: lower case,
// one kind of apostrophe (o‘, oʻ, o' and o` all match), Cyrillic → Latin.
const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '',
  э: 'e', ю: 'yu', я: 'ya', ў: "o'", қ: 'q', ғ: "g'", ҳ: 'h',
};
export const normText = (v: string) => String(v || '').toLowerCase()
  .replace(/[ʻʼ‘’`´]/g, "'")
  .replace(/[а-яёўқғҳ]/g, c => CYR[c] ?? c)
  .replace(/\s+/g, ' ').trim();
