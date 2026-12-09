import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import type { ChannelWrapper } from 'amqp-connection-manager';
import { BrokerConnection } from './broker-connection';
import { assertTopology, type JobQueue, PREFETCH } from './topology';

export interface IncomingMessage {
  messageId: string | undefined;
  /** AMQP `type` property: the versioned job name. */
  type: string | undefined;
  /** Parsed JSON body, or `undefined` when the body isn't JSON. */
  payload: unknown;
  headers: Record<string, unknown>;
  correlationId: string | undefined;
  redelivered: boolean;
}

/**
 * `ack`: done (including "skipped as stale/duplicate").
 * `dead`: reject without requeue, so the queue's DLX copies it to the dead queue.
 */
export type ConsumeOutcome = 'ack' | 'dead';

export type MessageHandler = (message: IncomingMessage) => Promise<ConsumeOutcome>;

/**
 * Consumes job queues on one channel. Acks only after the handler resolved
 * (handlers commit before returning), so a crash redelivers the message. A
 * broker-side cancel (queue deleted) is handled by amqp-connection-manager,
 * which re-consumes; the channel setup re-asserts the topology first.
 */
@Injectable()
export class MessageConsumer implements OnModuleDestroy {
  private readonly logger = new Logger(MessageConsumer.name);
  private channel?: ChannelWrapper;
  private readonly inFlight = new Set<Promise<unknown>>();
  private stopped = false;

  constructor(private readonly connection: BrokerConnection) {}

  async consume(queue: JobQueue, handler: MessageHandler): Promise<void> {
    const channel = this.ensureChannel();
    await channel.consume(
      this.connection.names.queue(queue),
      (message) => this.dispatch(channel, message, handler),
      { prefetch: PREFETCH[queue] },
    );
  }

  /** Stop taking new messages, then wait (bounded) for in-flight ones. */
  async drain(timeoutMs: number): Promise<void> {
    this.stopped = true;
    await this.channel?.cancelAll().catch(() => undefined);
    if (this.inFlight.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...this.inFlight]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (this.inFlight.size > 0) {
      this.logger.warn(
        `${this.inFlight.size} job(s) still running at shutdown; they will be redelivered`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
  }

  private ensureChannel(): ChannelWrapper {
    this.channel ??= this.connection.createChannel({
      name: 'consumer',
      setup: (channel: ConfirmChannel) =>
        assertTopology(channel, this.connection.topology),
    });
    return this.channel;
  }

  private dispatch(
    channel: ChannelWrapper,
    raw: ConsumeMessage,
    handler: MessageHandler,
  ): void {
    if (this.stopped) {
      // Arrived during shutdown: give it back untouched.
      channel.nack(raw, false, true);
      return;
    }
    const work = handler(toIncoming(raw)).then(
      (outcome) => {
        if (outcome === 'ack') channel.ack(raw);
        else channel.nack(raw, false, false);
      },
      async (error: unknown) => {
        // The handler failed before recording an outcome (e.g. the database is
        // down). Requeue after a pause so it doesn't spin, and so another
        // attempt (or worker) picks it up.
        this.logger.error(`Job handler crashed: ${(error as Error).message}`);
        if (!this.stopped) await sleep(REQUEUE_DELAY_MS);
        channel.nack(raw, false, true);
      },
    );
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }
}

const REQUEUE_DELAY_MS = 5_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function toIncoming(raw: ConsumeMessage): IncomingMessage {
  let payload: unknown;
  try {
    payload = JSON.parse(raw.content.toString('utf8'));
  } catch {
    payload = undefined;
  }
  return {
    messageId: raw.properties.messageId as string | undefined,
    type: raw.properties.type as string | undefined,
    payload,
    headers: (raw.properties.headers ?? {}) as Record<string, unknown>,
    correlationId: raw.properties.correlationId as string | undefined,
    redelivered: raw.fields.redelivered,
  };
}
