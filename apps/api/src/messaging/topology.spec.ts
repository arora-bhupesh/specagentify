import {
  assertTopology,
  describeTopology,
  JOB_QUEUES,
  type TopologyChannel,
  topologyNames,
} from './topology';

describe('topology', () => {
  const names = topologyNames('sa');

  it('stays small enough for hosted free tiers', () => {
    const spec = describeTopology(names, 'classic');
    expect(spec.queues).toHaveLength(JOB_QUEUES.length + 1);
    expect(spec.queues.length).toBeLessThan(15);
    expect(spec.exchanges.map((e) => e.name)).toEqual(['sa.jobs', 'sa.jobs.dlx']);
  });

  it('dead-letters every work queue to the dead exchange', () => {
    const spec = describeTopology(names, 'quorum');
    for (const queue of JOB_QUEUES) {
      const q = spec.queues.find((candidate) => candidate.name === `sa.${queue}`);
      expect(q?.arguments).toEqual({
        'x-queue-type': 'quorum',
        'x-dead-letter-exchange': 'sa.jobs.dlx',
      });
      // Routed by queue name on the direct exchange.
      expect(q?.bindings).toEqual([{ exchange: 'sa.jobs', routingKey: queue }]);
    }
  });

  it('keeps dead letters for 14 days', () => {
    const dead = describeTopology(names, 'classic').queues.find(
      (q) => q.name === 'sa.dead',
    );
    expect(dead?.arguments['x-message-ttl']).toBe(14 * 24 * 60 * 60 * 1000);
    expect(dead?.bindings).toEqual([{ exchange: 'sa.jobs.dlx', routingKey: '' }]);
  });

  it('uses the prefix for every name', () => {
    const spec = describeTopology(topologyNames('sa-test'), 'classic');
    const all = [
      ...spec.exchanges.map((e) => e.name),
      ...spec.queues.map((q) => q.name),
    ];
    expect(all.every((name) => name.startsWith('sa-test.'))).toBe(true);
  });

  it('asserts durable exchanges, queues and bindings', async () => {
    const channel: jest.Mocked<TopologyChannel> = {
      assertExchange: jest.fn().mockResolvedValue({}),
      assertQueue: jest.fn().mockResolvedValue({}),
      bindQueue: jest.fn().mockResolvedValue({}),
    };
    await assertTopology(channel, describeTopology(names, 'classic'));
    expect(channel.assertExchange).toHaveBeenCalledWith('sa.jobs', 'direct', {
      durable: true,
    });
    expect(channel.assertExchange).toHaveBeenCalledWith('sa.jobs.dlx', 'fanout', {
      durable: true,
    });
    expect(channel.assertQueue).toHaveBeenCalledTimes(5);
    expect(channel.bindQueue).toHaveBeenCalledWith('sa.import', 'sa.jobs', 'import');
  });
});
