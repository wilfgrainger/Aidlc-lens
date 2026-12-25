import { esc } from './markdown';

/* Showing what a search found: inside a line of text, and inside a rendered document. */

/** The query as a pattern: the whole phrase, or failing that each of its words. */
function pattern(text: string, query: string): RegExp | undefined {
  const words = query.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return undefined;
  const safe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const phrase = words.map(safe).join('\\s+');
  return new RegExp(`(${new RegExp(phrase, 'i').test(text) ? phrase : words.map(safe).join('|')})`, 'gi');
}

/** The text as HTML, with the matches marked. */
export function marked(text: string, query: string): string {
  const p = pattern(text, query);
  // Splitting on a pattern with one group puts the matches at the odd positions.
  return p ? text.split(p).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('') : esc(text);
}

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Marks the matches in a rendered document and returns the one in the line that was clicked, else the first. */
export function markIn(pane: Element, query: string, line: string): Element | undefined {
  const p = pattern(pane.textContent ?? '', query);
  if (!p) return undefined;
  const nodes: Text[] = [];
  const walk = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (!walk.currentNode.parentElement?.closest('svg')) nodes.push(walk.currentNode as Text);
  const marks: Element[] = [];
  for (const node of nodes) {
    const parts = (node.nodeValue ?? '').split(p);
    if (parts.length < 2) continue;
    node.replaceWith(
      ...parts.map((part, i) => {
        if (i % 2 === 0) return document.createTextNode(part);
        const m = document.createElement('mark');
        m.textContent = part;
        marks.push(m);
        return m;
      }),
    );
  }
  const want = letters(line.replace(/^…|…$/g, ''));
  return marks.find((m) => letters(m.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,pre,blockquote,div')?.textContent ?? '').includes(want)) ?? marks[0];
}
