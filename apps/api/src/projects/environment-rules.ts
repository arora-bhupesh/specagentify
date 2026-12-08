import { AppException } from '../common/errors/app-exception';

/**
 * Production only calls upstreams over https (SafeHttpClient refuses http
 * there too); reject it at write time with a clear message instead of
 * failing every later tool call.
 */
export function assertBaseUrlAllowed(
  baseUrl: string,
  isProduction: boolean,
  field = 'baseUrl',
): void {
  if (isProduction && !baseUrl.toLowerCase().startsWith('https://')) {
    throw new AppException('VALIDATION_FAILED', {
      details: { fieldErrors: { [field]: ['Use an https URL'] }, formErrors: [] },
    });
  }
}

/** Host part only: audit metadata must not carry full URLs. */
export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'invalid';
  }
}
