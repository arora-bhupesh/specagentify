import { describe, expect, it } from 'vitest';
import { deriveAction } from './action';
import {
  buildCanonicalBase,
  truncateDotName,
  uniqueCanonicalName,
} from './canonical-name';
import { toPlural, toSingular } from './inflect';
import { analyzePath, dotSlugify } from './resource';
import { toWireName } from './wire-name';
import type { HttpMethod } from '../types';

function name(
  project: string,
  method: HttpMethod,
  path: string,
  operationId?: string,
): string {
  const { resource, rpcVerb } = analyzePath(path, method);
  const action = rpcVerb ?? deriveAction(method, path, operationId);
  return buildCanonicalBase({
    projectSlug: project,
    includeProjectPrefix: true,
    resource,
    action,
  });
}

describe('canonical names (spec §5.3)', () => {
  it.each([
    ['petstore', 'GET', '/api/v1/activities', undefined, 'petstore.activities.list'],
    ['petstore', 'PUT', '/activities/{id}', undefined, 'petstore.activities.update'],
    ['github', 'GET', '/repos/{owner}/{repo}', undefined, 'github.repos.get'],
    ['shop', 'POST', '/orders', undefined, 'shop.orders.create'],
    ['shop', 'GET', '/users/{id}/orders', undefined, 'shop.users.orders.list'],
    ['shop', 'GET', '/orders', 'searchOrders', 'shop.orders.search'],
    ['shop', 'GET', '/orders', 'find_orders', 'shop.orders.search'],
    ['shop', 'DELETE', '/orders/{id}', undefined, 'shop.orders.delete'],
  ] as const)('%s %s %s → %s', (project, method, path, opId, expected) => {
    expect(name(project, method, path, opId)).toBe(expected);
  });

  it('does not treat a non-GET search id as a search', () => {
    expect(deriveAction('POST', '/orders', 'searchOrders')).toBe('create');
  });

  it('uses the RPC verb for POST /orders/{id}/cancel', () => {
    expect(name('shop', 'POST', '/orders/{id}/cancel')).toBe('shop.orders.cancel');
    expect(analyzePath('/orders/{id}/cancel', 'POST').rpcVerb).toBe('cancel');
  });

  it('falls back to canonical actions for unknown trailing segments', () => {
    expect(name('shop', 'POST', '/orders/{id}/items')).toBe('shop.orders.items.create');
    expect(analyzePath('/orders/{id}/items', 'POST').rpcVerb).toBeUndefined();
  });

  it('only treats a verb as RPC after a template and for write methods', () => {
    expect(analyzePath('/orders/cancel', 'POST').rpcVerb).toBeUndefined();
    expect(analyzePath('/orders/{id}/cancel', 'GET').rpcVerb).toBeUndefined();
  });

  it('collapses singular and plural resources', () => {
    expect(name('p', 'GET', '/pet/{id}')).toBe(name('p', 'GET', '/pets/{id}'));
    expect(name('p', 'GET', '/pets/{id}')).toBe('p.pets.get');
  });

  it('strips api/version segments and falls back to root', () => {
    expect(analyzePath('/api/v2/public/things', 'GET').resource).toBe('things');
    expect(analyzePath('/', 'GET').resource).toBe('root');
    expect(analyzePath('/{id}', 'GET').resource).toBe('root');
  });

  it('omits the project segment when asked', () => {
    expect(
      buildCanonicalBase({
        projectSlug: 'x',
        includeProjectPrefix: false,
        resource: 'pets',
        action: 'list',
      }),
    ).toBe('pets.list');
  });
});

describe('anti-patterns are never produced', () => {
  it('names are lowercase, dotted, ≤ 64 chars', () => {
    const n = name('My Project!', 'GET', '/Some_Thing/{id}/Other-Part');
    expect(n).toMatch(/^[a-z0-9]+(\.[a-z0-9]+)+$/);
    expect(n.length).toBeLessThanOrEqual(64);
  });
});

describe('truncation and collisions', () => {
  it('keeps project and action when truncating', () => {
    const long = `proj.${'verylongresource.'.repeat(10)}list`;
    const t = truncateDotName(long, 64);
    expect(t.length).toBeLessThanOrEqual(64);
    expect(t.startsWith('proj.')).toBe(true);
    expect(t.endsWith('.list')).toBe(true);
  });

  it('truncates short dotted names plainly', () => {
    expect(truncateDotName('a'.repeat(80), 64)).toHaveLength(64);
    expect(truncateDotName('ab.cd', 3)).toBe('ab.');
  });

  it('suffixes collisions with a stable hash of the source ref', () => {
    const taken = new Set<string>();
    const a = uniqueCanonicalName('p.things.get', 'GET /a/{id}', taken);
    const b = uniqueCanonicalName('p.things.get', 'GET /b/{id}', taken);
    expect(a).toBe('p.things.get');
    expect(b).toMatch(/^p\.things\.get\.[0-9a-f]{6}$/);
    const again = uniqueCanonicalName(
      'p.things.get',
      'GET /b/{id}',
      new Set(['p.things.get']),
    );
    expect(again).toBe(b);
  });

  it('keeps suffixed names within 64 chars', () => {
    const base = truncateDotName(`proj.${'x'.repeat(70)}.list`, 64);
    const taken = new Set([base]);
    const n = uniqueCanonicalName(base, 'GET /x', taken);
    expect(n.length).toBeLessThanOrEqual(64);
  });
});

describe('wire names', () => {
  it('replaces non-conforming characters', () => {
    expect(toWireName('shop.orders.list', new Set(), 's')).toBe('shop_orders_list');
    expect(toWireName('...', new Set(), 's')).toBe('tool');
  });

  it('resolves wire collisions with a hash suffix and stays within 64 chars', () => {
    const taken = new Set<string>();
    const a = toWireName('a.b_c', taken, 'one');
    const b = toWireName('a_b.c', taken, 'two');
    expect(a).toBe('a_b_c');
    expect(b).toMatch(/^a_b_c_[0-9a-f]{6}$/);
    const long = toWireName('x'.repeat(100), new Set(['x'.repeat(64)]), 's');
    expect(long).toMatch(/^[A-Za-z0-9_]{1,64}$/);
  });
});

describe('inflection', () => {
  it.each([
    ['pet', 'pets'],
    ['pets', 'pets'],
    ['category', 'categories'],
    ['categories', 'categories'],
    ['address', 'addresses'],
    ['addresses', 'addresses'],
    ['status', 'statuses'],
    ['person', 'people'],
    ['people', 'people'],
    ['child', 'children'],
    ['data', 'data'],
    ['box', 'boxes'],
    ['day', 'days'],
    ['', ''],
  ])('toPlural(%s) = %s', (input, expected) => {
    expect(toPlural(input)).toBe(expected);
  });

  it.each([
    ['pets', 'pet'],
    ['categories', 'category'],
    ['addresses', 'address'],
    ['people', 'person'],
    ['data', 'data'],
    ['boxes', 'box'],
    ['status', 'status'],
    ['pet', 'pet'],
  ])('toSingular(%s) = %s', (input, expected) => {
    expect(toSingular(input)).toBe(expected);
  });

  it('dotSlugify lowercases and dots', () => {
    expect(dotSlugify(' My_Project 2 ')).toBe('my.project.2');
  });
});
