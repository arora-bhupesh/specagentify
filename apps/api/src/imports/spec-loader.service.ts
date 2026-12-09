import { Injectable } from '@nestjs/common';
import { type ImportSource, SPEC_MAX_BYTES } from '@specagentify/shared';
import { AppException } from '../common/errors/app-exception';
import { findOutboundError } from '../common/net/outbound-error';
import { SafeHttpClient } from '../common/net/safe-http-client';
import {
  ObjectNotFoundError,
  ObjectTooLargeError,
  StorageService,
} from '../storage/storage.service';

export interface LoadedSpec {
  text: string;
  sourceKind: ImportSource['kind'];
  sourceUrl: string | null;
}

/** Keys the presign endpoint hands out: `workspaces/<ws>/uploads/<uuid>-<safe name>`. */
const UPLOAD_KEY =
  /^workspaces\/([0-9a-f-]{36})\/uploads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[A-Za-z0-9._-]{1,200}$/;

function tooLarge(): AppException {
  return new AppException('SPEC_TOO_LARGE');
}

/**
 * Turns an import source into spec text. Untrusted on every path: upload keys
 * must belong to the caller's workspace, URLs go through SafeHttpClient
 * (private/metadata addresses blocked; no project allowlist, since the spec
 * host is not an upstream), and every path is capped at 10 MB.
 */
@Injectable()
export class SpecLoaderService {
  constructor(
    private readonly storage: StorageService,
    private readonly http: SafeHttpClient,
  ) {}

  async load(workspaceId: string, source: ImportSource): Promise<LoadedSpec> {
    switch (source.kind) {
      case 'paste':
        return { text: source.text, sourceKind: 'paste', sourceUrl: null };
      case 'upload':
        return {
          text: decode(await this.fromUpload(workspaceId, source.objectKey)),
          sourceKind: 'upload',
          sourceUrl: null,
        };
      case 'url':
        return {
          text: decode(await this.fromUrl(workspaceId, source.url)),
          sourceKind: 'url',
          sourceUrl: source.url,
        };
    }
  }

  private async fromUpload(workspaceId: string, key: string): Promise<Buffer> {
    const match = UPLOAD_KEY.exec(key);
    // Another workspace's key looks exactly like a missing one (no existence leak).
    if (!match || match[1] !== workspaceId) throw uploadNotFound();
    try {
      return await this.storage.getObject(key, SPEC_MAX_BYTES);
    } catch (error) {
      if (error instanceof ObjectNotFoundError) throw uploadNotFound();
      if (error instanceof ObjectTooLargeError) throw tooLarge();
      throw error;
    }
  }

  private async fromUrl(workspaceId: string, url: string): Promise<Buffer> {
    let response;
    try {
      response = await this.http.request({
        url,
        headers: {
          accept:
            'application/json, application/yaml;q=0.9, text/yaml;q=0.9, */*;q=0.1',
        },
        egress: { purpose: 'spec.fetch', workspaceId },
        maxResponseBytes: SPEC_MAX_BYTES,
      });
    } catch (error) {
      const outbound = findOutboundError(error);
      if (outbound?.reason === 'RESPONSE_TOO_LARGE') throw tooLarge();
      const reasons: Record<string, string> = {
        INVALID_URL: 'The URL is not valid.',
        SCHEME_NOT_ALLOWED: 'Only https URLs can be fetched.',
        BLOCKED_DESTINATION:
          'This address is not allowed (private or internal network).',
        EGRESS_DENIED: 'This address is not allowed.',
        TOO_MANY_REDIRECTS: 'The URL redirected too many times.',
        TIMEOUT: 'The server took too long to respond.',
      };
      throw new AppException('SPEC_FETCH_FAILED', {
        message:
          (outbound && reasons[outbound.reason]) ?? 'The spec could not be downloaded.',
        cause: error,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      throw new AppException('SPEC_FETCH_FAILED', {
        message: `The server answered HTTP ${response.status}.`,
      });
    }
    return response.body;
  }
}

function uploadNotFound(): AppException {
  return new AppException('NOT_FOUND', {
    message: 'Uploaded file not found',
    hint: 'Upload the file again; uploads expire after a few minutes.',
  });
}

function decode(bytes: Buffer): string {
  return bytes.toString('utf8');
}
