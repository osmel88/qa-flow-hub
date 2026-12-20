import { describe, expect, it } from 'vitest';
import { ProjectionCache, deepFreeze } from './projection-cache';

describe('ProjectionCache', () => {
  it('answers only the version it holds', () => {
    const cache = new ProjectionCache(1_000);
    cache.put('k', 'v1', '{"a":1}');
    expect(cache.get('k', 'v1')).toEqual({ a: 1 });
    expect(cache.get('k', 'v2')).toBeUndefined();
    expect(cache.stats()).toMatchObject({ entries: 1, hits: 1, misses: 1 });
  });

  it('evicts the least recently used entries beyond the byte budget', () => {
    const cache = new ProjectionCache(30);
    cache.put('a', 'v', '{"x":"1234"}');
    cache.put('b', 'v', '{"x":"5678"}');
    cache.get('a', 'v');
    cache.put('c', 'v', '{"x":"9012"}');
    expect(cache.get('a', 'v')).toBeDefined();
    expect(cache.get('b', 'v')).toBeUndefined();
    expect(cache.stats()).toMatchObject({ entries: 2, evictions: 1 });
    expect(cache.stats().bytes).toBeLessThanOrEqual(30);
  });

  it('replaces the entry of a key instead of double counting it', () => {
    const cache = new ProjectionCache(1_000);
    cache.put('k', 'v1', '[1]');
    cache.put('k', 'v2', '[1,2]');
    expect(cache.stats()).toMatchObject({ entries: 1, bytes: 5 });
  });

  it('still returns a parsed value it cannot keep', () => {
    const cache = new ProjectionCache(0);
    expect(cache.put('k', 'v', '{"a":[1]}')).toEqual({ a: [1] });
    expect(cache.stats().entries).toBe(0);
  });
});

describe('deepFreeze', () => {
  it('freezes nested objects and arrays so shared values cannot be mutated', () => {
    const value = deepFreeze({ list: [{ n: 1 }] });
    expect(() => {
      (value.list[0] as { n: number }).n = 2;
    }).toThrow(TypeError);
    expect(() => value.list.push({ n: 3 })).toThrow(TypeError);
  });
});
