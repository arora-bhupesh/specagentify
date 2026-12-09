import { InMemoryMessageBus } from '../messaging/in-memory-message-bus';
import type { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_JOBS_TIMINGS } from './jobs-timings';
import { OutboxRelay } from './outbox-relay.service';

const row = (id: string, attempts = 1) => ({
  id,
  routingKey: 'import',
  type: 'import.test.v1',
  payload: { operationId: id },
  headers: { 'x-attempt': 1, 'x-correlation-id': 'req-9' },
  attempts,
});

function setup(rows: ReturnType<typeof row>[]) {
  const bus = new InMemoryMessageBus();
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(rows),
    outboxMessage: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const relay = new OutboxRelay(
    prisma as unknown as PrismaService,
    bus,
    DEFAULT_JOBS_TIMINGS,
  );
  return { relay, bus, prisma };
}

describe('OutboxRelay', () => {
  it('publishes claimed rows and marks them sent', async () => {
    const { relay, bus, prisma } = setup([row('a'), row('b')]);
    expect(await relay.tick()).toBe(2);
    expect(bus.published.map((m) => m.messageId)).toEqual(['a', 'b']);
    expect(bus.published[0]).toMatchObject({
      routingKey: 'import',
      type: 'import.test.v1',
      correlationId: 'req-9',
      headers: { 'x-attempt': 1 },
    });
    expect(bus.published[0]!.headers).not.toHaveProperty('x-correlation-id');
    expect(prisma.outboxMessage.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: expect.objectContaining({ sentAt: expect.any(Date), lockedUntil: null }),
    });
  });

  it('does not claim anything while the broker is down', async () => {
    const { relay, bus, prisma } = setup([row('a')]);
    bus.connected = false;
    expect(await relay.tick()).toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('hands the rest of the batch back when the broker drops mid-batch', async () => {
    const { relay, bus, prisma } = setup([row('a'), row('b'), row('c')]);
    const publish = bus.publish.bind(bus);
    let calls = 0;
    bus.publish = async (message) => {
      calls++;
      if (calls === 2) bus.connected = false;
      return publish(message);
    };
    await relay.tick();
    expect(bus.published.map((m) => m.messageId)).toEqual(['a']);
    expect(prisma.outboxMessage.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['b', 'c'] } },
      data: { lockedUntil: null },
    });
  });

  it('keeps an unroutable message unsent and backs it off', async () => {
    const { relay, bus, prisma } = setup([row('a', 3)]);
    bus.unroutable.add('import');
    await relay.tick();
    expect(bus.published).toHaveLength(0);
    const update = prisma.outboxMessage.update.mock.calls[0]![0];
    expect(update.data).toMatchObject({
      lockedUntil: null,
      lastError: expect.stringContaining('import'),
    });
    expect(update.data).not.toHaveProperty('sentAt');
    expect(update.data.availableAt.getTime()).toBeGreaterThan(Date.now() + 7_000);
  });
});
