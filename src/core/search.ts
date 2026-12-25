/** Plain-text search across an intent's documents. */

export interface Match {
  /** 1-based line in the file. */
  line: number;
  text: string;
}
export interface FileHit {
  path: string;
  /** The first few matching lines. */
  matches: Match[];
  total: number;
}

const PER_FILE = 3;
const SHOWN = 160;

/** The line as someone would read it: no Markdown marks, single spaces. */
const plain = (line: string) =>
  line
    .replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/, '')
    .replace(/[*`|]|__/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Cuts a long line down to the part around `at`. */
function around(text: string, at: number): string {
  if (text.length <= SHOWN) return text;
  const from = Math.max(0, Math.min(at - 50, text.length - SHOWN));
  return `${from ? '…' : ''}${text.slice(from, from + SHOWN).trim()}${from + SHOWN < text.length ? '…' : ''}`;
}

/** Lines holding the phrase, then lines holding all its words in any order. */
export function findInText(text: string, query: string): Match[] {
  const phrase = plain(query).toLowerCase();
  if (phrase.length < 2) return [];
  const words = phrase.split(' ');
  const exact: Match[] = [];
  const loose: Match[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = plain(raw);
    const low = line.toLowerCase();
    const at = low.indexOf(phrase);
    if (at >= 0) exact.push({ line: i + 1, text: around(line, at) });
    else if (words.length > 1 && words.every((w) => low.includes(w))) loose.push({ line: i + 1, text: around(line, low.indexOf(words[0])) });
  });
  return [...exact, ...loose];
}

export async function searchFiles(files: string[], query: string, read: (file: string) => Promise<string | undefined>): Promise<FileHit[]> {
  const hits: FileHit[] = [];
  for (const file of files) {
    const found = findInText((await read(file)) ?? '', query);
    if (found.length) hits.push({ path: file, matches: found.slice(0, PER_FILE), total: found.length });
  }
  return hits;
}
