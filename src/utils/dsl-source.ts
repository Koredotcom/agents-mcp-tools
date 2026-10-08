import { redactHighConfidenceSecretsInSource, type SanitizerPolicy } from './sanitize.js';
import { isTemplateOnlyCredentialValue } from './template-reference.js';

/**
 * Redaction for agent/tool DSL source (`dslContent`).
 *
 * The global sanitizer treats every string as free text: it rewrites
 * `token: "{{_secret.session_token}}"` to `token=[REDACTED]`, drops the `:`
 * separator, and eats quotes, so `Authorization: "Bearer {{...}}"` comes back as
 * unparseable DSL. A client that fetched a tool and saved it back then persisted
 * `[REDACTED]` over a working binding — while the write guard rejected the
 * correct original, because redaction changed it.
 *
 * DSL source is code, so it is redacted like code (compare `workflow-source.ts`):
 * only a literal credential *value* is replaced, its key, separator, quotes and
 * auth scheme stay, and a value that is only template references is not a
 * credential at all. Provider-shaped keys and URL credentials are still removed
 * wherever they appear.
 */

const DSL_SOURCE_PATH = /(?:^|\.)dslContent$/;

/** Credential-bearing keys; mirrors the global sanitizer's generic key list. */
const CREDENTIAL_KEY =
  'api[_-]?key|x[_-]?api[_-]?key|secret|credential|private[_-]?key|access[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|id[_-]?token|bearer[_-]?token|x[_-]?auth[_-]?token|authorization|proxy[_-]?authorization|password|token|cookie|set[_-]?cookie';

/**
 * A key token: the credential word, optionally preceded by hyphen-joined header
 * segments (`X-Session-Token`, `my-api-key`). The global sanitizer matched these
 * through `\b`, which sits after a `-`; requiring the key to start the token
 * would leave `X-Session-Token: <literal>` unredacted.
 */
const KEY_TOKEN = String.raw`(?:[A-Za-z0-9_]+-)*(?:${CREDENTIAL_KEY})`;

/**
 * `key: value` / `key = value` / `"key": "value"` on one line. The value is a
 * complete quoted string (escapes honoured) or an unquoted run that stops only
 * at whitespace, `,`, `;` or a closing bracket — a whole `{{...}}` counts as one
 * unit. `#`, `{` and `$` are deliberately part of an unquoted value: stopping at
 * them left `abc#def`, `{secret}` and `#secret` partly or wholly in place.
 */
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(^|[\s{,(\[])(["']?)(${KEY_TOKEN})\2([ \t]*[:=][ \t]*)` +
    String.raw`("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|(?:(?:bearer|basic|token)[ \t]+)?(?:\{\{[^{}\r\n]*\}\}|\[REDACTED\]|[^\s,;}\]\r\n])+)`,
  'gi',
);

/** Cookie headers carry `a=1; b=2` pairs, so an unquoted value runs to end of line. */
const COOKIE_ASSIGNMENT = new RegExp(
  String.raw`(^|[\s{,(\[])(["']?)((?:[A-Za-z0-9_]+-)*(?:set[_-]?)?cookie)\2([ \t]*[:=][ \t]*)(?!["'])([^\r\n]*[^\s\r\n])`,
  'gi',
);

/** An auth scheme followed by material outside a credential assignment. */
const EMBEDDED_AUTH_SCHEME = /\b(bearer|basic)[ \t]+((?:\{\{[^{}\r\n]*\}\}|[^\s,;"'`\r\n])+)/gi;

const AUTH_SCHEME_PREFIX = /^((?:bearer|basic|token)[ \t]+)/i;
const MAX_SYNTAX_AWARE_LINE = 4_096;
const REDACTED = '[REDACTED]';

/**
 * The global sanitizer's own generic patterns, run as a final safety net over
 * each line. Whatever they would still change after the syntax-aware pass is a
 * literal the pass missed, and is redacted in the global format: losing the DSL
 * shape of one line is acceptable, leaking a credential is not.
 */
const NET_COOKIE = /\b(cookie|set[_-]?cookie)\s*[:=]\s*[^\r\n]+/gi;
const NET_SCHEME = /\b(bearer|basic)\s+[^\s,;]+/gi;
const NET_ASSIGNMENT = new RegExp(
  String.raw`\b(api[_-]?key|x[_-]?api[_-]?key|secret|credential|private[_-]?key|access[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|id[_-]?token|bearer[_-]?token|authorization|proxy[_-]?authorization|password|token|cookie|set[_-]?cookie)\s*[:=]\s*([^\s,;&]+)`,
  'gi',
);

/** Values that are expressions or schema, not credentials — only inside their own blocks. */
/** A well-formed JSONPath only: `$.a.b`, `$[0]`, `$['k']`, `$[*]`. `$[literal` is not one. */
const JSONPATH_VALUE = /^\$(?:\.[A-Za-z_][\w-]*|\[(?:\d+|\*|'[^'\r\n]*'|"[^"\r\n]*")\])+$/;
const JSON_SCHEMA_TYPE = /^(?:string|number|integer|boolean|object|array|null)$/i;
const JSONPATH_BLOCK_KEYS = new Set(['responsemapping', 'outputmapping']);
const SCHEMA_BLOCK_KEYS = new Set(['bodyschema']);
const BLOCK_KEY_LINE = /^(\s*)(?:-\s*)?["']?([A-Za-z_][A-Za-z0-9_-]*)["']?\s*:/;

interface LineContext {
  allowJsonPath: boolean;
  allowSchemaType: boolean;
}

/**
 * A masked credential in a credential position — what a read-modify-write
 * through a redacting surface leaves behind. Prose that merely mentions the
 * token (`Never read [REDACTED] values aloud`) is not matched.
 */
const REDACTED_CREDENTIAL_VALUE = new RegExp(
  // `? & ; @ /` too: a masked URL query value (`?api_key=[REDACTED]`) is the same defect.
  String.raw`(?:^|[\s{,(\[?&;@/])["']?${KEY_TOKEN}["']?[ \t]*[:=][ \t]*["']?(?:(?:bearer|basic|token)[ \t]+)?\[REDACTED\]` +
    String.raw`|\b(?:bearer|basic)[ \t]+\[REDACTED\]` +
    // Any masked URL query value: the URL redactor also masks signature-style params.
    String.raw`|[?&;#][A-Za-z0-9_.%-]+=\[REDACTED\]` +
    // A masked URL userinfo, including inside a nested URL.
    String.raw`|:\/\/\[REDACTED\]@`,
  'im',
);

export function isDslSourcePath(path: string): boolean {
  return DSL_SOURCE_PATH.test(path);
}

function canonicalKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Per-line block context, from indentation: is this line inside a mapping or schema block? */
function lineContexts(lines: string[]): LineContext[] {
  const stack: Array<{ indent: number; context: LineContext }> = [];
  return lines.map((line) => {
    const indent = line.length - line.trimStart().length;
    if (line.trim().length > 0) {
      while (stack.length > 0 && indent <= stack[stack.length - 1]!.indent) stack.pop();
    }
    const inherited = stack[stack.length - 1]?.context ?? {
      allowJsonPath: false,
      allowSchemaType: false,
    };
    const match = line.match(BLOCK_KEY_LINE);
    if (match) {
      const key = canonicalKey(match[2] ?? '');
      if (JSONPATH_BLOCK_KEYS.has(key) || SCHEMA_BLOCK_KEYS.has(key)) {
        stack.push({
          indent,
          context: {
            allowJsonPath: inherited.allowJsonPath || JSONPATH_BLOCK_KEYS.has(key),
            allowSchemaType: inherited.allowSchemaType || SCHEMA_BLOCK_KEYS.has(key),
          },
        });
      }
    }
    return inherited;
  });
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    (trimmed[0] === '"' || trimmed[0] === "'") &&
    trimmed.at(-1) === trimmed[0]
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isNonCredentialValue(inner: string, context: LineContext): boolean {
  const trimmed = inner.trim();
  if (trimmed.length === 0) return true;
  // Only the COMPLETE marker is exempt. A prefix test let `[REDACTEDsecret`,
  // `[REDACTED]secret` and `[REDACTED] secret` through as "already masked".
  if (trimmed === REDACTED) return true;
  if (isTemplateOnlyCredentialValue(trimmed)) return true;
  if (context.allowJsonPath && JSONPATH_VALUE.test(trimmed)) return true;
  if (context.allowSchemaType && JSON_SCHEMA_TYPE.test(trimmed)) return true;
  const scheme = trimmed.match(AUTH_SCHEME_PREFIX);
  return scheme !== null && trimmed.slice(scheme[1]!.length).trim() === REDACTED;
}

function redactValueToken(token: string, context: LineContext): string {
  const quoted =
    token.length >= 2 && (token[0] === '"' || token[0] === "'") && token.at(-1) === token[0];
  const quote = quoted ? token[0]! : '';
  const inner = quoted ? token.slice(1, -1) : token;
  if (isNonCredentialValue(inner, context)) return token;
  const scheme = inner.match(AUTH_SCHEME_PREFIX)?.[1] ?? '';
  return `${quote}${scheme}${REDACTED}${quote}`;
}

/**
 * The forms a safety-net capture may take. The net's value classes come from the
 * global sanitizer and run to whitespace, so a capture can carry the closing
 * quote or bracket of the syntax around it (`{{x}}"`, `"[REDACTED]"`, `x}`). The
 * value is kept if ANY form is a reference or a mask; trimming eagerly instead
 * cut `{{x}}` down to `{{x` and `[REDACTED]` to `[REDACTED`, which re-redacted both.
 */
function netCandidates(raw: string): string[] {
  const unquotedTail = raw.replace(/["']+$/, '');
  return [
    raw,
    stripQuotes(raw),
    unquotedTail,
    stripQuotes(unquotedTail),
    unquotedTail.replace(/^["']+/, ''),
    raw.replace(/["']*[})\]]["']*$/, '').replace(/^["']+/, ''),
  ];
}

function isNetSafe(raw: string, context: LineContext): boolean {
  return netCandidates(raw).some((candidate) => isNonCredentialValue(candidate, context));
}

function applySafetyNet(line: string, context: LineContext): string {
  return line
    .replace(NET_COOKIE, (match, key: string) => {
      const value = match.slice(match.search(/[:=]/) + 1);
      return isNetSafe(value, context) ? match : `${key}=${REDACTED}`;
    })
    .replace(NET_SCHEME, (match, scheme: string) => {
      const material = match.slice(scheme.length).trim();
      if (isNetSafe(material, context) || isNetSafe(`${scheme} ${material}`, context)) {
        return match;
      }
      return `${scheme} ${REDACTED}`;
    })
    .replace(NET_ASSIGNMENT, (match, key: string, value: string) => {
      // A value the net cut at its first space (`Bearer x`, `"Bearer x"`) is an auth
      // scheme word; its material is checked by NET_SCHEME, so only an unbroken
      // literal is decided here.
      if (isNetSafe(value, context) || /^["']?(?:bearer|basic|token)$/i.test(value)) {
        return match;
      }
      // The net's value class can swallow a closing quote; give it back so the
      // line still parses.
      const closing = /["']$/.test(value) && !/^["']/.test(value) ? value.slice(-1) : '';
      return `${key}=${REDACTED}${closing}`;
    });
}

export function redactDslSourceCredentials(value: string): string {
  const lines = value.split('\n');
  const contexts = lineContexts(lines);
  const redacted = lines.map((line, index) => {
    const context = contexts[index]!;
    // The syntax-aware patterns are not linear on pathological input; a line this
    // long gets only the global sanitizer's own patterns (format may change, no
    // literal survives).
    if (line.length > MAX_SYNTAX_AWARE_LINE) return applySafetyNet(line, context);
    // Auth schemes first: a scheme word glued to punctuation (`"Bearer x`, `(Bearer x)`)
    // is swallowed into the assignment's value token, which then hid the material
    // after the space from every later pass.
    let next = line.replace(EMBEDDED_AUTH_SCHEME, (match, scheme: string, material: string) =>
      material === REDACTED || isTemplateOnlyCredentialValue(`${scheme} ${material}`)
        ? match
        : `${scheme} ${REDACTED}`,
    );
    next = next.replace(
      COOKIE_ASSIGNMENT,
      (_match, lead: string, keyQuote: string, key: string, separator: string, rest: string) =>
        isNonCredentialValue(rest, context)
          ? _match
          : `${lead}${keyQuote}${key}${keyQuote}${separator}${REDACTED}`,
    );
    next = next.replace(
      CREDENTIAL_ASSIGNMENT,
      (_match, lead: string, keyQuote: string, key: string, separator: string, token: string) =>
        `${lead}${keyQuote}${key}${keyQuote}${separator}${redactValueToken(token, context)}`,
    );
    return applySafetyNet(next, context);
  });
  return redactHighConfidenceSecretsInSource(redacted.join('\n'));
}

export function containsDslSourceCredential(value: string): boolean {
  return redactDslSourceCredentials(value) !== value;
}

export function containsRedactedCredentialValue(value: string): boolean {
  return REDACTED_CREDENTIAL_VALUE.test(value);
}

/**
 * Error text for a write that carries a masked value. It names the field so the
 * caller knows where to look, and says why the value cannot be saved.
 */
export function redactedCredentialWriteError(fieldPath: string): string {
  return (
    `"${fieldPath}" contains a masked value ([REDACTED]) where a credential or ` +
    `template reference belongs. It was most likely copied from a redacted read, ` +
    `so saving it would replace the real value with the literal text [REDACTED] ` +
    `and break authentication. Re-enter the real value or its template reference ` +
    `(for example {{_secret.session_token}}) and save again.`
  );
}

export const DSL_SOURCE_SANITIZER_POLICY: SanitizerPolicy = Object.freeze({
  preserveStringAtPath: isDslSourcePath,
  sanitizeStringAtPath: (value: string) => redactDslSourceCredentials(value),
  containsSensitiveStringAtPath: (value: string) => containsDslSourceCredential(value),
});

/** First string field in a write payload that carries a masked credential value. */
export function findRedactedCredentialPath(value: unknown, prefix = ''): string | null {
  if (typeof value === 'string') {
    return containsRedactedCredentialValue(value) ? prefix || '$' : null;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findRedactedCredentialPath(value[index], `${prefix}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const found = findRedactedCredentialPath(child, prefix ? `${prefix}.${key}` : key);
    if (found) return found;
  }
  return null;
}
