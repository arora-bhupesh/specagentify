import { Body, Controller, Post } from '@nestjs/common';
import {
  type PresignUploadResponse,
  presignUploadRequestSchema,
} from '@specagentify/shared';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { StorageService } from './storage.service';

@Controller('storage')
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  // Spec uploads feed imports (S05).
  @RequirePermission('import:run')
  @Post('presign-upload')
  async presignUpload(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(presignUploadRequestSchema))
    body: { filename: string; contentType: string },
  ): Promise<PresignUploadResponse> {
    return this.storageService.createPresignedUpload(
      workspace.workspaceId,
      body.filename,
      body.contentType,
    );
  }
}
