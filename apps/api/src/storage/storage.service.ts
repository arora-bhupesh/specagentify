import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { AppEnv } from '../config/env';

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
}
