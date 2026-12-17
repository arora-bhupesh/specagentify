/**
 * A user-controlled name made safe to put in a sentence (emails, alerts):
 * control characters become spaces, it is trimmed, capped at `max` code
 * points and wrapped in curly quotes.
 */
export function quoted(value: string, max = 80): string {
  const clean = Array.from(value, (ch) => {
    const code = ch.codePointAt(0)!;
    return code < 0x20 || (code >= 0x7f && code < 0xa0) ? ' ' : ch;
  })
    .join('')
    .trim();
  const chars = Array.from(clean);
  return `“${chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean}”`;
}
