export const DEFAULT_INTEGRATION_DATABASE_URL =
  'postgresql://specagentify:specagentify@localhost:55432/specagentify';

export function withSchema(baseUrl: string, schema: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
}
