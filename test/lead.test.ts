import { describe, expect, it } from 'vitest';
import { firstToRead } from '../src/core/lead';
import type { Artifact, ArtifactKind } from '../src/core/types';

const doc = (name: string, kind: ArtifactKind = 'output', unit?: string): Artifact => ({ name, kind, unit, path: `/p/${unit ?? ''}/${name}`, rel: name, mtime: 0, size: 1 });

describe('the document to read first', () => {
  it('is the one the framework marks for review', () => {
    expect(firstToRead([doc('architecture.md'), doc('components.md', 'key')])?.name).toBe('components.md');
  });
  it('is the overview when none is marked, not whichever sorts first', () => {
    expect(firstToRead([doc('api-documentation.md'), doc('architecture.md'), doc('technology-stack.md')])?.name).toBe('architecture.md');
  });
  it('falls back to the first output, never a supporting file', () => {
    expect(firstToRead([doc('memory.md', 'notes'), doc('stories.md')])?.name).toBe('stories.md');
    expect(firstToRead([doc('memory.md', 'notes')])).toBeUndefined();
  });
  it('stays within a unit when asked', () => {
    expect(firstToRead([doc('spec.md', 'key', 'orders'), doc('spec.md', 'key', 'stock')], 'stock')?.unit).toBe('stock');
  });
});
