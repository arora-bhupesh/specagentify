import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Channel, ConfirmChannel, ConsumeMessage } from 'amqplib';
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
 *
 * Acks go to the channel that DELIVERED the message, never through the
 * wrapper: after a reconnect the wrapper forwards to the new channel, where
 * the old delivery tag is unknown (or names a different message), and the
 * broker kills the connection with PRECONDITION_FAILED. A message whose
 * channel is gone was already requeued by the broker, so it's dropped here.
 */
@Injectable()
export class MessageConsumer implements OnModuleDestroy {
  private readonly logger = new Logger(MessageConsumer.name);
  private channel?: ChannelWrapper;
  /** The current underlying channel; deliveries only arrive on this one. */
  private current?: Channel;
  private readonly inFlight = new Set<Promise<unknown>>();
  private stopped = false;

  constructor(private readonly connection: BrokerConnection) {}

  async consume(queue: JobQueue, handler: MessageHandler): Promise<void> {
    const channel = this.ensureChannel();
    await channel.consume(
      this.connection.names.queue(queue),
      (message) => this.dispatch(message, handler),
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
      setup: async (channel: ConfirmChannel) => {
        this.current = channel;
        channel.once('close', () => {
          if (this.current === channel) this.current = undefined;
        });
        await assertTopology(channel, this.connection.topology);
      },
    });
    return this.channel;
  }

  private dispatch(raw: ConsumeMessage, handler: MessageHandler): void {
    const deliveredOn = this.current;
    const settle = (settleOn: (channel: Channel) => void): void => {
      if (!deliveredOn || deliveredOn !== this.current) {
        this.logger.warn(
          'Channel was replaced before the job settled; the broker redelivers it',
        );
        return;
      }
      try {
        settleOn(deliveredOn);
      } catch (error) {
        // Closed between the check and the call: same as above.
        this.logger.warn(`Could not settle a message: ${(error as Error).message}`);
      }
    };
    if (this.stopped) {
      // Arrived during shutdown: give it back untouched.
      settle((channel) => channel.nack(raw, false, true));
      return;
    }
    const work = handler(toIncoming(raw)).then(
      (outcome) => {
        if (outcome === 'ack') settle((channel) => channel.ack(raw));
        else settle((channel) => channel.nack(raw, false, false));
      },
      async (error: unknown) => {
        // The handler failed before recording an outcome (e.g. the database is
        // down). Requeue after a pause so it doesn't spin, and so another
        // attempt (or worker) picks it up.
        this.logger.error(`Job handler crashed: ${(error as Error).message}`);
        if (!this.stopped) await sleep(REQUEUE_DELAY_MS);
        settle((channel) => channel.nack(raw, false, true));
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
