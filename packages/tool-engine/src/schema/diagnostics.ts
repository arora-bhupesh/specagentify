import type { Diagnostic } from '../types';

/** Collects diagnostics, dropping exact duplicates. */
export class DiagnosticSink {
  private readonly seen = new Set<string>();
  readonly items: Diagnostic[] = [];

  add(d: Diagnostic): void {
    const key = `${d.code}|${d.sourceOperationRef ?? ''}|${d.path ?? ''}|${d.message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.items.push(d);
  }
}
