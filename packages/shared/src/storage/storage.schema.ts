import { z } from 'zod';

export const presignUploadRequestSchema = z
  .object({
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(255),
  })
  .strict();

export type PresignUploadRequest = z.infer<typeof presignUploadRequestSchema>;

export const presignUploadResponseSchema = z.object({
  uploadUrl: z.string().url(),
  key: z.string(),
  expiresIn: z.number().int().positive(),
});

export type PresignUploadResponse = z.infer<typeof presignUploadResponseSchema>;
