/**
 * Template references in credential-bearing values — local copy.
 *
 * This package is published standalone and has no workspace dependencies, so it
 * keeps a copy of `@agent-platform/shared-kernel` `template-reference.ts`.
 * `__tests__/dsl-source-redaction.test.ts` runs this copy against the shared
 * conformance corpus (`shared-kernel/src/__fixtures__/template-reference-corpus.json`);
 * change both files together.
 *
 * A value such as `{{_secret.session_token}}` or `Bearer {{input.x}}` carries no
 * credential: the runtime resolves it per call. Redaction must leave it intact,
 * or a read-modify-write through MCP persists `[REDACTED]` over a working
 * binding. Any letter or digit outside a reference still counts as possible
 * credential material.
 */

/**
 * Namespaces the platform resolves inside tool requests and tool-binding
 * defaults. A reference in any other namespace is not exempt — the guard
 * treats it as it always has, so this list only ever widens what is kept.
 */
export const TEMPLATE_REFERENCE_NAMESPACES = [
  'input',
  'config',
  'env',
  'secrets',
  'secret',
  '_secret',
  'session',
  '_context',
  'auth',
] as const;

const NAMESPACES: ReadonlySet<string> = new Set(TEMPLATE_REFERENCE_NAMESPACES);

const AUTH_SCHEME_PREFIX_RE = /^(?:Bearer|Basic|Token)[ \t]+/i;

/** Punctuation that may join references. No letters or digits, ever. */
const JOINER_CHARS = new Set([' ', '\t', ':', '.', '_', '/', '-']);

/**
 * A provider credential prefix followed by token-length material that contains a
 * digit. The length and digit are what separate a key (`sk_live_4eC39HqLyjWD…`)
 * from an ordinary name that happens to share a prefix (`sk_region`, `pk_id`,
 * `abl_tenant_token`, `npm_registry_auth_token`), which must stay references.
 */
const CREDENTIAL_PREFIX_RE =
  /^(?:sk[-_]|pk_|rk_|gh[pousr]_|glpat-|AIza|ya29\.|eyJ|xox[baprs]-|AKIA|abl_|npm_|SG\.)(?=[A-Za-z0-9_.-]*[0-9])[A-Za-z0-9_.-]{16,}$/;

/**
 * An opaque token: 32+ characters mixing upper case, lower case and digits with no
 * word separators. Shorter or separated identifiers (`CustomerAuthToken2024Primary`,
 * `credit_card_replacement_token_v2`) are names.
 */
const OPAQUE_SEGMENT_MIN_LENGTH = 32;

const MAX_SCANNED_LENGTH = 8_192;

interface ParsedExpression {
  /** Index just past the closing `}}`. */
  end: number;
  segments: string[];
}

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_-]/.test(char);
}

function readIdentifier(value: string, start: number): { name: string; end: number } | null {
  if (start >= value.length || !isIdentifierStart(value[start]!)) return null;
  let end = start + 1;
  while (end < value.length && isIdentifierPart(value[end]!)) end += 1;
  return { name: value.slice(start, end), end };
}

function skipSpaces(value: string, index: number): number {
  let cursor = index;
  while (cursor < value.length && (value[cursor] === ' ' || value[cursor] === '\t')) cursor += 1;
  return cursor;
}

/**
 * Parse one `{{ namespace(.segment|[n])+ }}` starting at `start`.
 * Returns null for anything else — filters, nested braces, missing path.
 */
function parseExpressionAt(value: string, start: number): ParsedExpression | null {
  if (value[start] !== '{' || value[start + 1] !== '{') return null;
  let cursor = skipSpaces(value, start + 2);
  const namespace = readIdentifier(value, cursor);
  if (!namespace) return null;
  cursor = namespace.end;
  const segments = [namespace.name];
  let pathParts = 0;

  while (cursor < value.length) {
    const char = value[cursor];
    if (char === '.') {
      const segment = readIdentifier(value, cursor + 1);
      if (!segment) return null;
      segments.push(segment.name);
      cursor = segment.end;
      pathParts += 1;
      continue;
    }
    if (char === '[') {
      let close = cursor + 1;
      while (close < value.length && /[0-9]/.test(value[close]!)) close += 1;
      if (close === cursor + 1 || value[close] !== ']') return null;
      cursor = close + 1;
      pathParts += 1;
      continue;
    }
    break;
  }

  cursor = skipSpaces(value, cursor);
  if (value[cursor] !== '}' || value[cursor + 1] !== '}') return null;
  if (pathParts === 0) return null;
  return { end: cursor + 2, segments };
}

function isCredentialShapedSegment(segment: string): boolean {
  if (CREDENTIAL_PREFIX_RE.test(segment)) return true;
  return (
    segment.length >= OPAQUE_SEGMENT_MIN_LENGTH &&
    !/[_-]/.test(segment) &&
    /[A-Z]/.test(segment) &&
    /[a-z]/.test(segment) &&
    /[0-9]/.test(segment)
  );
}

function isAcceptedExpression(expression: ParsedExpression): boolean {
  const [namespace] = expression.segments;
  if (!namespace || !NAMESPACES.has(namespace)) return false;
  return !expression.segments.some(isCredentialShapedSegment);
}

function stripSurroundingQuotes(value: string): string {
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * True when the value holds no literal credential material: one or more
 * references in a known namespace, optionally after an auth scheme
 * (`Bearer`/`Basic`/`Token`), joined only by spaces and `: . _ / -`.
 */
export function isTemplateOnlyCredentialValue(value: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SCANNED_LENGTH) return false;

  const body = stripSurroundingQuotes(trimmed).replace(AUTH_SCHEME_PREFIX_RE, '');
  let cursor = 0;
  let expressions = 0;

  while (cursor < body.length) {
    const char = body[cursor]!;
    if (char === '{') {
      const expression = parseExpressionAt(body, cursor);
      if (!expression || !isAcceptedExpression(expression)) return false;
      expressions += 1;
      cursor = expression.end;
      continue;
    }
    if (!JOINER_CHARS.has(char)) return false;
    cursor += 1;
  }

  return expressions > 0;
}

/** True when the value contains at least one accepted reference anywhere. */
export function containsTemplateExpression(value: string): boolean {
  if (typeof value !== 'string' || value.length > MAX_SCANNED_LENGTH) return false;
  let index = value.indexOf('{{');
  while (index !== -1) {
    const expression = parseExpressionAt(value, index);
    if (expression && isAcceptedExpression(expression)) return true;
    index = value.indexOf('{{', index + 1);
  }
  return false;
}
