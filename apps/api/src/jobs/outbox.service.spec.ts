import { z } from 'zod';
import { RequestContext } from '../common/request-context/request-context';
import { defineJob } from './job-contract';
import { type JobTx, OutboxService } from './outbox.service';

const WS = '11111111-1111-4111-8111-111111111111';
const OP = '22222222-2222-4222-8222-222222222222';

const job = defineJob({
  type: 'import.test.v1',
  operationType: 'OPENAPI_IMPORT',
  input: z.object({ fileKey: z.string() }).strict(),
});

function txMock() {
  return {
    operation: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        id: OP,
        attempt: 1,
      })),
    },
    outboxMessage: { create: jest.fn().mockResolvedValue({}) },
  };
}

describe('OutboxService', () => {
  const outbox = new OutboxService();

  it('creates the operation and a refs-only message in the same transaction', async () => {
    const tx = txMock();
    await RequestContext.run(
      {
        requestId: 'req-1',
        ip: null,
        userAgent: null,
        principal: null,
        workspaceId: WS,
      },
      () =>
        outbox.enqueue(
          tx as unknown as JobTx,
          job,
          { fileKey: 'k' },
          {
            workspaceId: WS,
            summary: 'x'.repeat(300),
          },
        ),
    );
    const created = tx.operation.create.mock.calls[0]![0].data;
    expect(created).toMatchObject({
      workspaceId: WS,
      type: 'OPENAPI_IMPORT',
      jobType: 'import.test.v1',
      input: { fileKey: 'k' },
    });
    expect((created.summary as string).length).toBe(200);
    expect(tx.outboxMessage.create).toHaveBeenCalledWith({
      data: {
        routingKey: 'import',
        type: 'import.test.v1',
        payload: { operationId: OP, workspaceId: WS, attempt: 1 },
        headers: { 'x-attempt': 1, 'x-workspace-id': WS, 'x-correlation-id': 'req-1' },
        operationId: OP,
      },
    });
  });

  it('refuses the root client (must run inside a transaction)', async () => {
    const root = { ...txMock(), $transaction: jest.fn() };
    await expect(
      // @ts-expect-error — the type brand rejects the root client at compile time too
      outbox.enqueue(root, job, { fileKey: 'k' }, { workspaceId: WS }),
    ).rejects.toThrow('inside prisma.$transaction');
    expect(root.operation.create).not.toHaveBeenCalled();
  });

  it('validates input against the contract', async () => {
    const tx = txMock();
    await expect(
      outbox.enqueue(tx as unknown as JobTx, job, { fileKey: 1 } as never, {
        workspaceId: WS,
      }),
    ).rejects.toThrow();
    expect(tx.operation.create).not.toHaveBeenCalled();
  });

  it('caps operation input at 16 KB', async () => {
    const tx = txMock();
    await expect(
      outbox.enqueue(
        tx as unknown as JobTx,
        job,
        { fileKey: 'x'.repeat(16 * 1024) },
        {
          workspaceId: WS,
        },
      ),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(tx.operation.create).not.toHaveBeenCalled();
  });

  it('delays a message with availableAt', async () => {
    const tx = txMock();
    const at = new Date('2030-01-01T00:00:00Z');
    await outbox.writeMessage(
      tx as unknown as JobTx,
      { id: OP, workspaceId: WS, jobType: 'import.test.v1', attempt: 3 },
      at,
    );
    expect(tx.outboxMessage.create.mock.calls[0]![0].data).toMatchObject({
      availableAt: at,
      payload: { attempt: 3 },
      headers: { 'x-attempt': 3 },
    });
  });
});
