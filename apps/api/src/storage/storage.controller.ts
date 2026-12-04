import { Body, Controller, Post } from '@nestjs/common';
import {
  type AuthUser,
  type PresignUploadResponse,
  presignUploadRequestSchema,
} from '@specagentify/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { StorageService } from './storage.service';

@Controller('storage')
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  @Post('presign-upload')
  async presignUpload(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(presignUploadRequestSchema))
    body: { filename: string; contentType: string },
  ): Promise<PresignUploadResponse> {
    return this.storageService.createPresignedUpload(
      user.id,
      body.filename,
      body.contentType,
    );
  }
}
