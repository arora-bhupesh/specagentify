export type DemoBook = {
  id: string;
  title: string;
  author: string;
  year: number;
  genre: string;
  priceCents: number;
  inStock: number;
};

export type DemoOrder = {
  id: string;
  bookId: string;
  quantity: number;
  note: string | null;
  totalCents: number;
  status: 'confirmed';
  createdAt: string;
};

/** Public-domain titles; prices and stock are made up. */
export const DEMO_BOOKS: readonly DemoBook[] = [
  [
    'pride-and-prejudice',
    'Pride and Prejudice',
    'Jane Austen',
    1813,
    'romance',
    1299,
    12,
  ],
  ['moby-dick', 'Moby-Dick', 'Herman Melville', 1851, 'adventure', 1599, 4],
  ['frankenstein', 'Frankenstein', 'Mary Shelley', 1818, 'gothic', 1099, 9],
  ['dracula', 'Dracula', 'Bram Stoker', 1897, 'gothic', 1199, 0],
  ['middlemarch', 'Middlemarch', 'George Eliot', 1871, 'literary', 1799, 3],
  [
    'the-time-machine',
    'The Time Machine',
    'H. G. Wells',
    1895,
    'science-fiction',
    899,
    15,
  ],
  ['jane-eyre', 'Jane Eyre', 'Charlotte Brontë', 1847, 'romance', 1199, 7],
  [
    'great-expectations',
    'Great Expectations',
    'Charles Dickens',
    1861,
    'literary',
    1399,
    5,
  ],
  ['the-odyssey', 'The Odyssey', 'Homer', -700, 'epic', 1499, 8],
  ['war-and-peace', 'War and Peace', 'Leo Tolstoy', 1869, 'historical', 2199, 2],
  ['little-women', 'Little Women', 'Louisa May Alcott', 1868, 'literary', 1099, 11],
  [
    'treasure-island',
    'Treasure Island',
    'Robert Louis Stevenson',
    1883,
    'adventure',
    999,
    6,
  ],
].map(([id, title, author, year, genre, priceCents, inStock]) => ({
  id: id as string,
  title: title as string,
  author: author as string,
  year: year as number,
  genre: genre as string,
  priceCents: priceCents as number,
  inStock: inStock as number,
}));

/** Orders "exist" for a day: the id encodes the order, nothing is stored. */
export const DEMO_ORDER_TTL_MS = 86_400_000;

const ORDER_PREFIX = 'ord_';

/**
 * The public demo upstream's data. Books are a fixed list; an order id is the
 * order itself (book, quantity, time) encoded, so there is no shared state to
 * fill, evict or lose between API instances. Anyone can make up an order id:
 * fine for public demo data. Notes are echoed when ordering but not kept.
 */
export class DemoStore {
  constructor(private readonly now: () => number = Date.now) {}

  searchBooks(query: { q?: string; genre?: string; limit: number }): DemoBook[] {
    const q = query.q?.toLowerCase();
    return DEMO_BOOKS.filter(
      (book) =>
        (!q ||
          book.title.toLowerCase().includes(q) ||
          book.author.toLowerCase().includes(q)) &&
        (!query.genre || book.genre === query.genre),
    ).slice(0, query.limit);
  }

  book(id: string): DemoBook | undefined {
    return DEMO_BOOKS.find((book) => book.id === id);
  }

  createOrder(input: {
    bookId: string;
    quantity: number;
    note?: string;
  }): DemoOrder | 'unknown-book' | 'out-of-stock' {
    const book = this.book(input.bookId);
    if (!book) return 'unknown-book';
    if (book.inStock < input.quantity) return 'out-of-stock';
    const createdAt = Math.floor(this.now() / 1000);
    const id = `${ORDER_PREFIX}${Buffer.from(
      JSON.stringify([book.id, input.quantity, createdAt]),
    ).toString('base64url')}`;
    return {
      ...toOrder(id, book, input.quantity, createdAt),
      note: input.note ?? null,
    };
  }

  order(id: string): DemoOrder | undefined {
    if (!id.startsWith(ORDER_PREFIX)) return undefined;
    let decoded: unknown;
    try {
      decoded = JSON.parse(
        Buffer.from(id.slice(ORDER_PREFIX.length), 'base64url').toString('utf8'),
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(decoded) || decoded.length !== 3) return undefined;
    const [bookId, quantity, createdAt] = decoded as unknown[];
    const book = typeof bookId === 'string' ? this.book(bookId) : undefined;
    if (
      !book ||
      !Number.isInteger(quantity) ||
      (quantity as number) < 1 ||
      (quantity as number) > 10 ||
      !Number.isInteger(createdAt)
    ) {
      return undefined;
    }
    const age = this.now() - (createdAt as number) * 1000;
    if (age < 0 || age > DEMO_ORDER_TTL_MS) return undefined;
    return toOrder(id, book, quantity as number, createdAt as number);
  }
}

function toOrder(
  id: string,
  book: DemoBook,
  quantity: number,
  createdAtSeconds: number,
): DemoOrder {
  return {
    id,
    bookId: book.id,
    quantity,
    note: null,
    totalCents: book.priceCents * quantity,
    status: 'confirmed',
    createdAt: new Date(createdAtSeconds * 1000).toISOString(),
  };
}
