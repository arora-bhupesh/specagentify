import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal } from '../../auth/principal';

export type RequestContextData = {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  principal: Principal | null;
  /** Active workspace, set on routes guarded by `@RequirePermission`. */
  workspaceId: string | null;
};

const storage = new AsyncLocalStorage<RequestContextData>();

/**
 * Per-request facts (request id, client IP, user agent, principal) available
 * anywhere downstream of a controller — audit and logging read them without
 * threading parameters through every service. Empty outside HTTP requests.
 */
export const RequestContext = {
  run<T>(data: RequestContextData, fn: () => T): T {
    return storage.run(data, fn);
  },
  get(): RequestContextData | undefined {
    return storage.getStore();
  },
};
