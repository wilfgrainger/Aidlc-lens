import { describe, expect, it } from 'vitest';
import { findInText, searchFiles } from '../src/core/search';

describe('searching the documents', () => {
  const text = '# Components\n\n- **Orders service** owns orders.\n- Stock service owns stock.\nThe service for Orders is new.\n';
  it('finds lines whatever the case, with an exact phrase ahead of scattered words', () => {
    expect(findInText(text, 'orders SERVICE')).toEqual([
      { line: 3, text: 'Orders service owns orders.' },
      { line: 5, text: 'The service for Orders is new.' },
    ]);
  });
  it('sees through Markdown marks, and ignores a query too short to mean anything', () => {
    expect(findInText('a **bold `code`** b', 'bold code')).toHaveLength(1);
    expect(findInText(text, ' o ')).toEqual([]);
    expect(findInText(text, '')).toEqual([]);
  });
  it('treats the query as plain words, never as a pattern', () => {
    expect(findInText('cost is $5 (each)', '$5 (each)')).toHaveLength(1);
    expect(findInText('abc', '.*')).toEqual([]);
  });
  it('keeps the part of a long line that matched', () => {
    const [hit] = findInText(`${'x '.repeat(300)}needle${' y'.repeat(300)}`, 'needle');
    expect(hit.text).toContain('needle');
    expect(hit.text.length).toBeLessThan(200);
  });
  it('searches many files, skips ones it cannot read, and says how many more there were', async () => {
    const files: Record<string, string | undefined> = { a: 'event bus\nevent bus\nevent bus\nevent bus\nevent bus', b: undefined, c: 'nothing', d: 'one event bus' };
    const hits = await searchFiles(Object.keys(files), 'event bus', async (f) => files[f]);
    expect(hits.map((h) => [h.path, h.matches.length, h.total])).toEqual([['a', 3, 5], ['d', 1, 1]]);
  });
});
