import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { Public } from '../auth/public.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { type AppEnv, resolvePublicApiUrl } from '../config/env';
import { type DemoBook, type DemoOrder, DemoStore } from './demo-store';
import { demoSpec } from './demo-spec';

const searchQuerySchema = z
  .object({
    q: z.string().max(100).optional(),
    genre: z.string().max(40).optional(),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  })
  .strict();

const orderBodySchema = z
  .object({
    bookId: z.string().min(1).max(64),
    quantity: z.number().int().min(1).max(10),
    note: z.string().max(200).optional(),
  })
  .strict();

const idSchema = z.string().max(128);

/**
 * The public demo upstream (S16): a tiny bookshop that "Try the demo API"
 * projects call, so a new user can finish the first journey without an API
 * of their own. No auth, no stored state, rate limited per IP. Tool calls all
 * come from this server's own address, so the limit is effectively global.
 */
@Public()
@Throttle({ default: { limit: 300, ttl: 60_000 } })
@Controller('demo-upstream')
export class DemoUpstreamController {
  constructor(
    private readonly store: DemoStore,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @Get('openapi.json')
  spec(): Record<string, unknown> {
    return demoSpec(
      resolvePublicApiUrl({
        PUBLIC_API_URL: this.config.get('PUBLIC_API_URL', { infer: true }),
        PORT: this.config.get('PORT', { infer: true }),
      }),
    );
  }

  @Get('books')
  books(
    @Query(new ZodValidationPipe(searchQuerySchema))
    query: z.output<typeof searchQuerySchema>,
  ): { items: DemoBook[] } {
    return { items: this.store.searchBooks(query) };
  }

  @Get('books/:bookId')
  book(
    @Param('bookId', new ZodValidationPipe(idSchema)) bookId: string,
    @Res({ passthrough: true }) res: Response,
  ): DemoBook | { error: string } {
    const book = this.store.book(bookId);
    if (book) return book;
    res.status(404);
    return { error: 'No book with that id' };
  }

  @Post('orders')
  @HttpCode(201)
  order(
    @Body(new ZodValidationPipe(orderBodySchema))
    body: z.output<typeof orderBodySchema>,
    @Res({ passthrough: true }) res: Response,
  ): DemoOrder | { error: string } {
    const result = this.store.createOrder(body);
    if (result === 'unknown-book') {
      res.status(404);
      return { error: 'No book with that id' };
    }
    if (result === 'out-of-stock') {
      res.status(409);
      return { error: 'Not enough copies in stock' };
    }
    return result;
  }

  @Get('orders/:orderId')
  getOrder(
    @Param('orderId', new ZodValidationPipe(idSchema)) orderId: string,
    @Res({ passthrough: true }) res: Response,
  ): DemoOrder | { error: string } {
    const order = this.store.order(orderId);
    if (order) return order;
    res.status(404);
    return { error: 'No order with that id (orders expire after a day)' };
  }
}
