/**
 * A small Markdown renderer for the preview pane. The text comes from files in the workspace, so everything is
 * escaped first and only the tags written here can appear. Links and images are shown as text, never followed.
 */

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function inline(raw: string): string {
  // Odd-numbered parts are code spans, which take no other formatting.
  return raw
    .split(/`([^`]+)`/)
    .map((part, i) =>
      i % 2
        ? `<code>${esc(part)}</code>`
        : esc(part)
            .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '<span class="md-link">$1</span>')
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=$|[\s).,;:!?])/g, '$1<em>$2</em>'),
    )
    .join('');
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** `diagram` returns the HTML for a Mermaid block, or undefined to show it as text. */
export function renderMarkdown(source: string, diagram?: (source: string) => string | undefined): string {
  const lines = source.replace(/\r\n?/g, '\n').replace(/^\uFEFF?---\n[\s\S]*?\n---(\n|$)/, '').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | undefined;
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `${i}</li>`).join('')}</${list.tag}>`);
    list = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w-]*)/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i]);
      const drawn = fence[2].toLowerCase() === 'mermaid' && i < lines.length ? diagram?.(body.join('\n').trim()) : undefined;
      if (drawn) out.push(drawn);
      else out.push(`${fence[2] ? `<span class="md-lang">${esc(fence[2])}</span>` : ''}<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (h) {
      flush();
      out.push(`<div class="md-h md-h${h[1].length}" role="heading" aria-level="${Math.min(6, h[1].length + 2)}">${inline(h[2])}</div>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push('<hr>');
      continue;
    }
    if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('-')) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]));
      out.push(`<div class="md-table"><table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${head.map((_, n) => `<td>${inline(r[n] ?? '')}</td>`).join('')}</tr>`).join('')}</table></div>`);
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const body = [quote[1]];
      while (/^\s*>/.test(lines[i + 1] ?? '')) body.push(lines[++i].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${body.map(inline).join('<br>')}</blockquote>`);
      continue;
    }
    const item = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/.exec(line);
    if (item) {
      const tag = item[2] ? 'ol' : 'ul';
      const depth = Math.min(3, Math.floor(item[1].replace(/\t/g, '  ').length / 2));
      if (para.length || (list && list.tag !== tag && depth === 0)) flush();
      list ??= { tag, items: [] };
      const text = item[3].replace(/^\[ \]\s/, '☐ ').replace(/^\[[xX]\]\s/, '☑ ');
      list.items.push(`<li class="md-in${depth}"${item[2] && list.tag === 'ol' ? ` value="${item[2]}"` : ''}>${inline(text)}`);
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${inline(line.trim())}`;
      continue;
    }
    if (list) flush();
    para.push(line.trim());
  }
  flush();
  return out.join('\n');
}
