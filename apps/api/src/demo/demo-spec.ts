/** Path of the demo upstream under the API prefix. */
export const DEMO_UPSTREAM_PATH = '/api/demo-upstream';

const book = {
  type: 'object',
  required: ['id', 'title', 'author', 'year', 'genre', 'priceCents', 'inStock'],
  properties: {
    id: { type: 'string', description: 'Book id, e.g. `moby-dick`.' },
    title: { type: 'string' },
    author: { type: 'string' },
    year: {
      type: 'integer',
      description: 'Year of first publication (negative = BC).',
    },
    genre: { type: 'string' },
    priceCents: { type: 'integer', description: 'Price in US cents.' },
    inStock: { type: 'integer', description: 'Copies available to order.' },
  },
} as const;

const order = {
  type: 'object',
  required: ['id', 'bookId', 'quantity', 'totalCents', 'status', 'createdAt'],
  properties: {
    id: { type: 'string', description: 'Order id, e.g. `ord_…`.' },
    bookId: { type: 'string' },
    quantity: { type: 'integer' },
    note: { type: ['string', 'null'] },
    totalCents: { type: 'integer', description: 'Total price in US cents.' },
    status: { type: 'string', enum: ['confirmed'] },
    createdAt: { type: 'string', format: 'date-time' },
  },
} as const;

const error = {
  description: 'Not found',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['error'],
        properties: { error: { type: 'string' } },
      },
    },
  },
} as const;

/**
 * The bundled OpenAPI spec of the demo bookshop (S16), served by the API at
 * `<PUBLIC_API_URL>/api/demo-upstream`. Imported by "Try the demo API".
 */
export function demoSpec(publicApiUrl: string): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Demo bookshop',
      version: '1.0.0',
      description:
        'A small public demo API hosted by SpecAgentify. Orders are public and expire after a day: never send real personal data.',
    },
    servers: [{ url: `${publicApiUrl}${DEMO_UPSTREAM_PATH}`, description: 'Demo' }],
    tags: [
      { name: 'books', description: 'The catalogue' },
      { name: 'orders', description: 'Book orders' },
    ],
    paths: {
      '/books': {
        get: {
          operationId: 'searchBooks',
          tags: ['books'],
          summary: 'Search books',
          description:
            'Find books in the catalogue by title or author text and optionally by genre. Returns at most `limit` books.',
          parameters: [
            {
              name: 'q',
              in: 'query',
              description: 'Text to look for in the title or author, e.g. `austen`.',
              schema: { type: 'string', maxLength: 100 },
            },
            {
              name: 'genre',
              in: 'query',
              description: 'Only books of this genre.',
              schema: {
                type: 'string',
                enum: [
                  'adventure',
                  'epic',
                  'gothic',
                  'historical',
                  'literary',
                  'romance',
                  'science-fiction',
                ],
              },
            },
            {
              name: 'limit',
              in: 'query',
              description: 'Maximum number of books to return.',
              schema: { type: 'integer', minimum: 1, maximum: 20, default: 10 },
            },
          ],
          responses: {
            '200': {
              description: 'Matching books',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['items'],
                    properties: { items: { type: 'array', items: book } },
                  },
                },
              },
            },
          },
        },
      },
      '/books/{bookId}': {
        get: {
          operationId: 'getBook',
          tags: ['books'],
          summary: 'Get a book',
          description: 'Look up one book by its id, including price and stock.',
          parameters: [
            {
              name: 'bookId',
              in: 'path',
              required: true,
              description: 'The book id, e.g. `moby-dick`.',
              schema: { type: 'string', maxLength: 64 },
            },
          ],
          responses: {
            '200': {
              description: 'The book',
              content: { 'application/json': { schema: book } },
            },
            '404': error,
          },
        },
      },
      '/orders': {
        post: {
          operationId: 'createOrder',
          tags: ['orders'],
          summary: 'Order a book',
          description:
            'Place an order for copies of one book. Fails when the book is unknown or out of stock. Demo orders are public and expire after a day.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['bookId', 'quantity'],
                  additionalProperties: false,
                  properties: {
                    bookId: { type: 'string', description: 'The book to order.' },
                    quantity: {
                      type: 'integer',
                      minimum: 1,
                      maximum: 10,
                      description: 'Number of copies.',
                    },
                    note: {
                      type: 'string',
                      maxLength: 200,
                      description:
                        'Optional gift note, echoed back but not kept. Never put personal data here.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'The order',
              content: { 'application/json': { schema: order } },
            },
            '404': error,
            '409': { ...error, description: 'Out of stock' },
          },
        },
      },
      '/orders/{orderId}': {
        get: {
          operationId: 'getOrder',
          tags: ['orders'],
          summary: 'Get an order',
          description: 'Look up an order placed in the last 24 hours by its id.',
          parameters: [
            {
              name: 'orderId',
              in: 'path',
              required: true,
              description: 'The order id returned when it was placed, e.g. `ord_…`.',
              schema: { type: 'string', maxLength: 128 },
            },
          ],
          responses: {
            '200': {
              description: 'The order',
              content: { 'application/json': { schema: order } },
            },
            '404': error,
          },
        },
      },
    },
  };
}
