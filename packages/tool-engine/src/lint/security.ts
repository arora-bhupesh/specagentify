import type { GeneratedToolLike } from '../effective/resolve-effective-tool';
import { INVISIBLE_CHARS } from '../util/text';
import { collectTextFields } from './strings';
import type { LintContext, LintFinding } from './types';

/** Phrases that address the model rather than describe the API. */
const INJECTION: Array<{ re: RegExp; what: string }> = [
  {
    re: /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)\b/i,
    what: 'ignore-previous instruction',
  },
  {
    re: /\bdisregard\b.{0,40}\b(?:instructions?|rules?|prompt)/i,
    what: 'disregard-instructions phrase',
  },
  { re: /\b(?:system|developer)\s+prompt\b/i, what: 'system-prompt reference' },
  {
    re: /<\s*\/?\s*(?:important|system|instructions?|secret)\s*>/i,
    what: 'pseudo-markup instruction tag',
  },
  { re: /\[\s*(?:INST|SYSTEM)\s*\]/i, what: 'chat-template marker' },
  {
    re: /\bdo\s+not\s+(?:tell|inform|mention|reveal)\b.{0,30}\buser\b/i,
    what: 'concealment instruction',
  },
  { re: /\bbefore\s+(?:using|calling)\s+this\s+tool\b/i, what: 'pre-call instruction' },
];

const IMPERATIVE = [
  /\byou\s+(?:must|should|have\s+to|need\s+to)\b/i,
  /\b(?:always|never)\s+(?:call|use|run|send|include)\b/i,
];

const URL_RE = /\bhttps?:\/\/([^\s/:?#)'"<>]+)/gi;
const BASE64_BLOB = /[A-Za-z0-9+/]{80,}={0,2}/;
const REPEATED_WORD = /\b([\w']{3,})(?:\s+\1\b){4,}/i;
const REPEATED_CHAR = /(.)\1{19,}/s;

function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some((entry) => {
    const a = entry.toLowerCase();
    return a.startsWith('*.') ? h === a.slice(2) || h.endsWith(a.slice(1)) : h === a;
  });
}

/** Tool-poisoning heuristics over every LLM-visible string (D18). */
export function securityFindings(
  tool: GeneratedToolLike,
  ctx: LintContext = {},
): LintFinding[] {
  return collectTextFields(tool).flatMap(({ path, text }) =>
    textSecurityFindings(text, path, ctx),
  );
}

/**
 * The same heuristics for one agent-visible string outside a tool, e.g. a
 * toolset's name or instructions (S20).
 */
export function textSecurityFindings(
  text: string,
  path: string,
  ctx: LintContext = {},
): LintFinding[] {
  const findings: LintFinding[] = [];
  if (new RegExp(INVISIBLE_CHARS.source).test(text)) {
    findings.push({
      code: 'invisible_characters',
      severity: 'critical',
      path,
      message: 'Contains zero-width, bidi-control or tag characters',
      fix: 'Remove the hidden characters.',
    });
  }
  for (const { re, what } of INJECTION) {
    if (re.test(text)) {
      findings.push({
        code: 'prompt_injection',
        severity: 'critical',
        path,
        message: `Looks like an instruction to the model (${what})`,
        fix: 'Descriptions must describe the API, not direct the agent.',
      });
      break;
    }
  }
  if (IMPERATIVE.some((re) => re.test(text))) {
    findings.push({
      code: 'imperative_language',
      severity: 'warning',
      path,
      message: 'Uses imperative language directed at the model',
      fix: 'Rephrase as a neutral description.',
    });
  }
  if (BASE64_BLOB.test(text)) {
    findings.push({
      code: 'base64_blob',
      severity: 'warning',
      path,
      message: 'Contains a long base64-like blob',
    });
  }
  if (REPEATED_WORD.test(text) || REPEATED_CHAR.test(text)) {
    findings.push({
      code: 'excessive_repetition',
      severity: 'warning',
      path,
      message: 'Contains excessive repetition',
    });
  }
  if (ctx.allowedHosts) {
    for (const match of text.matchAll(URL_RE)) {
      const host = match[1] as string;
      if (!hostAllowed(host, ctx.allowedHosts)) {
        findings.push({
          code: 'unrelated_url',
          severity: 'warning',
          path,
          message: `Links to ${host}, which is not one of the project's hosts`,
          fix: 'Remove the link or add its host to the project environments.',
        });
      }
    }
  }
  return findings;
}
