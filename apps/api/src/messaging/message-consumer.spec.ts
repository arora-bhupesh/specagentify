import { EventEmitter } from 'node:events';
import type { ConsumeMessage } from 'amqplib';
import type { BrokerConnection } from './broker-connection';
import { MessageConsumer, type MessageHandler } from './message-consumer';

/** A raw amqplib channel: only what the consumer touches. */
class FakeChannel extends EventEmitter {
  ack = jest.fn();
  nack = jest.fn();
  assertExchange = jest.fn().mockResolvedValue({});
  assertQueue = jest.fn().mockResolvedValue({});
  bindQueue = jest.fn().mockResolvedValue({});
}

function setup() {
  let setupFn!: (channel: FakeChannel) => Promise<void>;
  let onMessage!: (message: ConsumeMessage) => void;
  const wrapper = {
    consume: jest.fn(async (_queue: string, cb: typeof onMessage) => {
      onMessage = cb;
    }),
    cancelAll: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
  };
  const connection = {
    names: { queue: (q: string) => `test.${q}` },
    topology: { exchanges: [], queues: [], bindings: [] },
    createChannel: jest.fn((options: { setup: typeof setupFn }) => {
      setupFn = options.setup;
      return wrapper;
    }),
  } as unknown as BrokerConnection;
  const consumer = new MessageConsumer(connection);
  return {
    consumer,
    connect: async () => {
      const channel = new FakeChannel();
      await setupFn(channel);
      return channel;
    },
    deliver: (tag: number) =>
      onMessage({
        content: Buffer.from('{}'),
        fields: { deliveryTag: tag, redelivered: false },
        properties: { headers: {} },
      } as unknown as ConsumeMessage),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('MessageConsumer', () => {
  it('acks on the channel that delivered the message', async () => {
    const { consumer, connect, deliver } = setup();
    await consumer.consume('import', async () => 'ack');
    const channel = await connect();
    deliver(1);
    await flush();
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });

  it('drops the ack when the channel was replaced while the job ran', async () => {
    const { consumer, connect, deliver } = setup();
    let finish!: () => void;
    const handler: MessageHandler = () =>
      new Promise((resolve) => (finish = () => resolve('ack')));
    await consumer.consume('import', handler);
    const first = await connect();
    deliver(1);
    // Reconnect: the broker requeued the message with the old channel.
    first.emit('close');
    const second = await connect();
    finish();
    await flush();
    expect(first.ack).not.toHaveBeenCalled();
    // The new channel never saw delivery tag 1 from the old one.
    expect(second.ack).not.toHaveBeenCalled();
  });

  it('survives a channel that closed between check and ack', async () => {
    const { consumer, connect, deliver } = setup();
    await consumer.consume('import', async () => 'dead');
    const channel = await connect();
    channel.nack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    deliver(1);
    await flush();
    expect(channel.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });
});
