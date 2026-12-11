import { randomUUID } from 'node:crypto';
import {
  ObjectNotFoundError,
  ObjectTooLargeError,
} from '../../src/storage/storage.service';

/** Stand-in for StorageService (S3) so CI needs no object store. */
export class MemoryStorage {
  readonly objects = new Map<string, Buffer>();

  async createPresignedUpload(
    workspaceId: string,
    filename: string,
    _contentType: string,
    expiresIn = 300,
  ): Promise<{ uploadUrl: string; key: string; expiresIn: number }> {
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const key = `workspaces/${workspaceId}/uploads/${randomUUID()}-${safeName}`;
    return { uploadUrl: `memory://${key}`, key, expiresIn };
  }

  async getObject(key: string, maxBytes: number): Promise<Buffer> {
    const body = this.objects.get(key);
    if (!body) throw new ObjectNotFoundError();
    if (body.length > maxBytes) throw new ObjectTooLargeError(maxBytes);
    return body;
  }

  async putObject(key: string, body: Buffer): Promise<void> {
    this.objects.set(key, body);
  }

  async deletePrefix(prefix: string): Promise<number> {
    let deleted = 0;
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(prefix)) {
        this.objects.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }
}
