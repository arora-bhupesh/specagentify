import { DEMO_ORDER_TTL_MS, DemoStore } from './demo-store';

describe('DemoStore', () => {
  it('searches by title or author text and genre, up to the limit', () => {
    const store = new DemoStore();
    expect(store.searchBooks({ q: 'AUSTEN', limit: 10 }).map((b) => b.id)).toEqual([
      'pride-and-prejudice',
    ]);
    expect(store.searchBooks({ genre: 'gothic', limit: 10 }).map((b) => b.id)).toEqual([
      'frankenstein',
      'dracula',
    ]);
    expect(store.searchBooks({ limit: 3 })).toHaveLength(3);
  });

  it('creates orders, refusing unknown books and missing stock', () => {
    const store = new DemoStore();
    expect(store.createOrder({ bookId: 'nope', quantity: 1 })).toBe('unknown-book');
    expect(store.createOrder({ bookId: 'dracula', quantity: 1 })).toBe('out-of-stock');
    const order = store.createOrder({ bookId: 'moby-dick', quantity: 2, note: 'hi' });
    expect(order).toMatchObject({ bookId: 'moby-dick', totalCents: 3198, note: 'hi' });
  });

  it('finds an order from its id alone, on any instance, for a day', () => {
    let now = Date.parse('2026-12-10T12:00:00Z');
    const order = new DemoStore(() => now).createOrder({
      bookId: 'moby-dick',
      quantity: 2,
    });
    if (typeof order !== 'object') throw new Error('expected an order');
    const elsewhere = new DemoStore(() => now);
    expect(elsewhere.order(order.id)).toEqual({ ...order, note: null });
    now += DEMO_ORDER_TTL_MS + 1_000;
    expect(elsewhere.order(order.id)).toBeUndefined();
  });

  it('rejects made-up ids that don’t decode to a valid order', () => {
    const store = new DemoStore();
    const encode = (value: unknown) =>
      `ord_${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
    const nowSeconds = Math.floor(Date.now() / 1000);
    for (const id of [
      'nope',
      'ord_!!!',
      encode({ a: 1 }),
      encode(['unknown-book', 1, nowSeconds]),
      encode(['moby-dick', 99, nowSeconds]),
      encode(['moby-dick', 1, nowSeconds + 3_600]),
    ]) {
      expect(store.order(id)).toBeUndefined();
    }
  });
});
