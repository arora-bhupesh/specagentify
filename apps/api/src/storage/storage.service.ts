import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { AppEnv } from '../config/env';

export class ObjectTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Object exceeds ${maxBytes} bytes`);
    this.name = 'ObjectTooLargeError';
  }
}

export class ObjectNotFoundError extends Error {
  constructor() {
    super('Object not found');
    this.name = 'ObjectNotFoundError';
  }
}

/**
 * S3 access. Keys are always namespaced by workspace (`workspaces/<id>/…`);
 * callers that take a key from a client must check that prefix first.
 */
@Injectable()
export class StorageService {
  private readonly client: S3Client;

  constructor(private readonly config: ConfigService<AppEnv, true>) {
    const endpoint = this.config.get('S3_ENDPOINT', { infer: true });
    const forcePathStyle = this.config.get('S3_FORCE_PATH_STYLE', { infer: true });
    const accessKeyId = this.config.get('AWS_ACCESS_KEY_ID', { infer: true });
    const secretAccessKey = this.config.get('AWS_SECRET_ACCESS_KEY', {
      infer: true,
    });

    this.client = new S3Client({
      region: this.config.get('AWS_REGION', { infer: true }),
      endpoint,
      forcePathStyle: forcePathStyle ?? false,
      credentials:
        accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
    });
  }

  /** Keys are namespaced by workspace; presigned URLs live ≤ 5 minutes (02 §4). */
  async createPresignedUpload(
    workspaceId: string,
    filename: string,
    contentType: string,
    expiresIn = 300,
  ): Promise<{ uploadUrl: string; key: string; expiresIn: number }> {
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const key = `workspaces/${workspaceId}/uploads/${randomUUID()}-${safeName}`;
    const bucket = this.config.get('S3_BUCKET', { infer: true });

    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(this.client, command, { expiresIn });
    return { uploadUrl, key, expiresIn };
  }

  /** Reads a whole object, refusing anything over `maxBytes`. */
  async getObject(key: string, maxBytes: number): Promise<Buffer> {
    let response;
    try {
      response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket(), Key: key }),
      );
    } catch (error) {
      if (
        error instanceof NoSuchKey ||
        (error as { name?: string }).name === 'NoSuchKey'
      ) {
        throw new ObjectNotFoundError();
      }
      throw error;
    }
    if ((response.ContentLength ?? 0) > maxBytes)
      throw new ObjectTooLargeError(maxBytes);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new ObjectTooLargeError(maxBytes);
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket(),
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /** Deletes every object under `prefix` (pages of 1,000). Returns the count. */
  async deletePrefix(prefix: string): Promise<number> {
    if (!prefix.endsWith('/') || prefix.length < 3) {
      throw new Error(`Refusing to delete prefix "${prefix}"`);
    }
    let deleted = 0;
    for (;;) {
      const listed = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket(),
          Prefix: prefix,
          MaxKeys: 1000,
        }),
      );
      const keys = (listed.Contents ?? []).flatMap((o) =>
        o.Key ? [{ Key: o.Key }] : [],
      );
      if (keys.length === 0) return deleted;
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket(),
          Delete: { Objects: keys, Quiet: true },
        }),
      );
      deleted += keys.length;
    }
  }

  private bucket(): string {
    return this.config.get('S3_BUCKET', { infer: true });
  }
}
