import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiClientError } from '@/lib/api-client';

/**
 * Puts server-side `fieldErrors` (dotted paths) on the form fields named in
 * `fieldMap` (server path → form field). Returns true when at least one
 * field was mapped, so the caller can skip a generic toast.
 */
export function applyServerFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fieldMap: Partial<Record<string, Path<T>>>,
): boolean {
  if (!(error instanceof ApiClientError)) return false;
  let mapped = false;
  for (const [serverField, messages] of Object.entries(error.fieldErrors)) {
    const field = fieldMap[serverField];
    if (!field) continue;
    setError(field, { type: 'server', message: messages[0] }, { shouldFocus: !mapped });
    mapped = true;
  }
  return mapped;
}
