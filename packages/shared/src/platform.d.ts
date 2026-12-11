/**
 * WHATWG URL exists in every runtime this package targets (Node, browsers)
 * but `lib: ES2022` doesn't declare it. Only the members we use.
 */
declare class URL {
  constructor(input: string, base?: string);
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly search: string;
  readonly hash: string;
  readonly searchParams: { keys(): IterableIterator<string> };
}
