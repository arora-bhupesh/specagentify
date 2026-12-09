import { z } from 'zod';

/** Uploads are OpenAPI specs (S05). Browsers often report YAML as text/plain. */
export const uploadContentTypes = [
  'application/json',
  'application/yaml',
  'application/x-yaml',
  'text/yaml',
  'text/x-yaml',
  'text/plain',
] as const;

export const presignUploadRequestSchema = z
  .object({
    filename: z.string().min(1).max(255),
    contentType: z.enum(uploadContentTypes, {
      error: 'Upload a JSON or YAML file',
    }),
  })
  .strict();

export type PresignUploadRequest = z.infer<typeof presignUploadRequestSchema>;

export const presignUploadResponseSchema = z.object({
  uploadUrl: z.string().url(),
  key: z.string(),
  expiresIn: z.number().int().positive(),
});

export type PresignUploadResponse = z.infer<typeof presignUploadResponseSchema>;
