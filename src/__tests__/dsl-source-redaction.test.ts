import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  containsDslSourceCredential,
  containsRedactedCredentialValue,
  DSL_SOURCE_SANITIZER_POLICY,
  isDslSourcePath,
  redactDslSourceCredentials,
} from '../utils/dsl-source.js';
import { isTemplateOnlyCredentialValue } from '../utils/template-reference.js';
import {
  containsHighConfidenceSecretText,
  findSensitiveFieldPath,
  sanitizeResponse,
} from '../utils/sanitize.js';

const PROVIDER_KEY = `sk-proj-${'a'.repeat(24)}`;

/** The shared-kernel rule's corpus. This package keeps a copy of the rule (no workspace deps). */
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../shared-kernel/src/__fixtures__/template-reference-corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { cases: Array<{ value: string; templateOnly: boolean; note: string }> };

function tool(...headerLines: string[]): string {
  return [
    'TOOLS:',
    '  validate_credit_card_replacement:',
    '    type: http',
    '    endpoint: "{{env.API_PATH}}/cards/validate"',
    '    headers:',
    ...headerLines.map((line) => `      ${line}`),
  ].join('\n');
}

// @covers mcp-debug-redaction#template-reference-preservation
describe('template-reference copy conforms to the shared-kernel corpus', () => {
  it.each(corpus.cases.map((entry) => [entry.note, entry.value, entry.templateOnly] as const))(
    '%s: %s -> %s',
    (_note, value, expected) => {
      expect(isTemplateOnlyCredentialValue(value)).toBe(expected);
    },
  );
});

describe('redactDslSourceCredentials keeps references and DSL syntax', () => {
  it.each([
    'token: "{{_secret.session_token}}"',
    "token: '{{_secret.session_token}}'",
    'x-ref: "{{input.replacement_token}}"',
    'X-Auth-token: "{{session._metadata.xAuthToken}}"',
    'Authorization: "Bearer {{_secret.otp_token}}"',
    'Authorization: Bearer {{session._metadata.accessToken}}',
    'authorization: "Basic {{input.user}}:{{input.pass}}"',
    'x-api-key: "{{secrets.BANK_API_KEY}}"',
    'password: "{{input.card.pin}}"',
    'token: "{{config.TOKEN_PREFIX}}-{{_secret.session_token}}"',
    'token:',
  ])('leaves %s byte-identical', (line) => {
    const dsl = tool(line);
    expect(redactDslSourceCredentials(dsl)).toBe(dsl);
    expect(containsDslSourceCredential(dsl)).toBe(false);
  });

  it.each([
    ['token: "hunter2"', 'token: "[REDACTED]"'],
    ["token: 'hunter2'", "token: '[REDACTED]'"],
    ['token: hunter2', 'token: [REDACTED]'],
    [`apiKey: "${PROVIDER_KEY}"`, 'apiKey: "[REDACTED]"'],
    [`Authorization: "Bearer ${PROVIDER_KEY}"`, 'Authorization: "Bearer [REDACTED]"'],
    ['Authorization: Bearer abc123def456', 'Authorization: Bearer [REDACTED]'],
    ['token: "AXIS-{{_secret.session_token}}"', 'token: "[REDACTED]"'],
    ['token: "say \\"hi\\" then hunter2"', 'token: "[REDACTED]"'],
  ])('redacts %s as %s, keeping separator and quotes', (line, expected) => {
    const redacted = redactDslSourceCredentials(tool(line));
    expect(redacted).toBe(tool(expected));
    expect(containsDslSourceCredential(tool(line))).toBe(true);
  });

  it('redacts a literal inside an embedded JSON body but keeps a reference beside it', () => {
    const dsl = [
      'TOOLS:',
      '  submit:',
      '    body: |',
      '      {"token": "hunter2", "ref": "{{input.replacement_token}}",',
      '       "password": "{{_secret.pin}}"}',
    ].join('\n');
    expect(redactDslSourceCredentials(dsl)).toBe(
      [
        'TOOLS:',
        '  submit:',
        '    body: |',
        '      {"token": "[REDACTED]", "ref": "{{input.replacement_token}}",',
        '       "password": "{{_secret.pin}}"}',
      ].join('\n'),
    );
  });

  it('still removes a provider key written in prose, and URL credentials', () => {
    const dsl = [
      'AGENT: Support',
      `GOAL: "Call with ${PROVIDER_KEY} if asked"`,
      'URL: "https://svc:topsecret@bank.example/api"',
    ].join('\n');
    const redacted = redactDslSourceCredentials(dsl);
    expect(redacted).not.toContain(PROVIDER_KEY);
    expect(redacted).not.toContain('topsecret');
    expect(redacted.split('\n')).toHaveLength(3);
  });

  it('is idempotent and never changes the line count', () => {
    const dsl = tool(
      'token: "hunter2"',
      'Authorization: "Bearer {{_secret.otp_token}}"',
      `apiKey: "${PROVIDER_KEY}"`,
    );
    const once = redactDslSourceCredentials(dsl);
    expect(redactDslSourceCredentials(once)).toBe(once);
    expect(once.split('\n')).toHaveLength(dsl.split('\n').length);
  });

  it('keeps every quote balanced on every redacted line', () => {
    const once = redactDslSourceCredentials(
      tool('Authorization: "Bearer hunter2"', "token: 'hunter2'", 'password: "p@ss;w,rd"'),
    );
    for (const line of once.split('\n')) {
      expect((line.match(/"/g) ?? []).length % 2).toBe(0);
      expect((line.match(/'/g) ?? []).length % 2).toBe(0);
    }
  });
});

describe('containsRedactedCredentialValue', () => {
  it.each([
    'token=[REDACTED]',
    'token: "[REDACTED]"',
    'Authorization=[REDACTED] [REDACTED]',
    'Authorization: "Bearer [REDACTED]"',
    "apiKey: '[REDACTED]'",
  ])('detects a masked credential value in %s', (line) => {
    expect(containsRedactedCredentialValue(tool(line))).toBe(true);
  });

  it.each([
    'token: "{{_secret.session_token}}"',
    'GOAL: "Never read [REDACTED] values aloud"',
    'description: "Logs show [REDACTED] for masked fields"',
  ])('does not flag %s', (line) => {
    expect(containsRedactedCredentialValue(tool(line))).toBe(false);
  });
});

describe('DSL source sanitizer policy', () => {
  it('applies only to dslContent fields', () => {
    expect(isDslSourcePath('dslContent')).toBe(true);
    expect(isDslSourcePath('data.dslContent')).toBe(true);
    expect(isDslSourcePath('data.items[3].dslContent')).toBe(true);
    expect(isDslSourcePath('data.dslContentHash')).toBe(false);
    expect(isDslSourcePath('data.summary')).toBe(false);
  });

  it('returns a tool whose template headers survive while other fields keep the global contract', () => {
    const dslContent = tool(
      'token: "{{_secret.session_token}}"',
      'Authorization: "Bearer {{_secret.otp_token}}"',
      'apiKey: "hunter2"',
    );
    const out = sanitizeResponse(
      { data: { id: 't1', dslContent, summary: 'authorization=secret-value', token: 'x' } },
      DSL_SOURCE_SANITIZER_POLICY,
    ) as { data: Record<string, string> };

    expect(out.data.dslContent).toBe(
      tool(
        'token: "{{_secret.session_token}}"',
        'Authorization: "Bearer {{_secret.otp_token}}"',
        'apiKey: "[REDACTED]"',
      ),
    );
    expect(out.data.summary).toBe('authorization=[REDACTED]');
    expect(out.data.token).toBe('[REDACTED]');
  });

  it('accepts a template-only DSL on write and still rejects a literal credential', () => {
    const clean = { definition: { dslContent: tool('token: "{{_secret.session_token}}"') } };
    const dirty = { definition: { dslContent: tool('token: "hunter2"') } };
    expect(findSensitiveFieldPath(clean, '', DSL_SOURCE_SANITIZER_POLICY)).toBeNull();
    expect(findSensitiveFieldPath(dirty, '', DSL_SOURCE_SANITIZER_POLICY)).toBe(
      'definition.dslContent',
    );
  });
});

describe('export file withholding', () => {
  it('keeps a tool file whose auth header is only a reference', () => {
    expect(containsHighConfidenceSecretText(tool('Authorization: "Bearer {{_secret.otp}}"'))).toBe(
      false,
    );
    expect(containsHighConfidenceSecretText(tool('x-api-key: "{{env.BANK_KEY}}"'))).toBe(false);
  });

  it('still withholds a file with a literal auth header or provider key', () => {
    expect(containsHighConfidenceSecretText(tool('Authorization: "Bearer hunter2"'))).toBe(true);
    expect(containsHighConfidenceSecretText(tool('x-api-key: abc123'))).toBe(true);
    expect(containsHighConfidenceSecretText(tool(`token: "${PROVIDER_KEY}"`))).toBe(true);
    expect(
      containsHighConfidenceSecretText(
        `${tool('Authorization: "Bearer {{_secret.otp}}"')}\n      x-auth-token: literal-value`,
      ),
    ).toBe(true);
  });
});

describe('masked-value detection conforms to the shared-kernel corpus', () => {
  const cases = (
    corpus as unknown as { redactedCredentialCases: Array<{ value: string; masked: boolean }> }
  ).redactedCredentialCases;

  it.each(cases.map((entry) => [entry.value, entry.masked] as const))(
    '%s -> masked=%s',
    (value, masked) => {
      expect(containsRedactedCredentialValue(value)).toBe(masked);
    },
  );
});

/**
 * The DSL redactor may keep syntax and template references, but it must never be
 * WEAKER than the global sanitizer it replaced: any literal the global sanitizer
 * removes, this removes too. The global sanitizer is unchanged, so it is the oracle.
 */
describe('DSL redaction is never weaker than the global sanitizer (differential)', () => {
  const SECRET = 'Zq9literalSecret';
  const KEYS = [
    'token',
    'password',
    'secret',
    'apiKey',
    'api-key',
    'x-api-key',
    'X-Session-Token',
    'X-Access-Token',
    'X-Client-Secret',
    'X-Password',
    'my-api-key',
    'Authorization',
    'Proxy-Authorization',
    'access_token',
    'client_secret',
    'credential',
    'Cookie',
    'Set-Cookie',
  ];
  const VALUE_SHAPES = [
    (s: string) => s,
    (s: string) => `"${s}"`,
    (s: string) => `'${s}'`,
    (s: string) => `#${s}`,
    (s: string) => `{${s}}`,
    (s: string) => `abc#${s}`,
    (s: string) => `$.${s}`,
    (s: string) => `Bearer ${s}`,
    (s: string) => `"Bearer ${s}"`,
    (s: string) => `Bearer {{input.x}}${s}`,
    (s: string) => `sid=abc; csrf=${s}`,
    (s: string) => `"${s}`,
    // A mask is exempt only when it is the whole value: a literal fused to or
    // following the marker is still a literal.
    (s: string) => `"[REDACTED${s}"`,
    (s: string) => `[REDACTED]${s}`,
    (s: string) => `"[REDACTED] ${s}"`,
    (s: string) => `"Bearer [REDACTED]${s}"`,
    // A scheme word glued to punctuation must not hide the material after it.
    (s: string) => `"Bearer ${s}`,
    (s: string) => `(Bearer ${s})`,
    (s: string) => `<Bearer ${s}>`,
    (s: string) => `[Bearer ${s}]`,
    (s: string) => `x"Bearer ${s}"`,
  ];
  const SEPARATORS = [': ', ':', ' = ', '=', '=> '];

  const cases: string[] = [];
  for (const key of KEYS) {
    for (const shape of VALUE_SHAPES) {
      for (const separator of SEPARATORS) {
        cases.push(`${key}${separator}${shape(SECRET)}`);
        cases.push(`    "${key}"${separator}${shape(SECRET)}`);
      }
    }
  }

  it.each(cases)('%s', (line) => {
    const global = sanitizeResponse(line) as string;
    if (global.includes(SECRET)) return; // the oracle keeps it too; not a regression
    expect(redactDslSourceCredentials(line)).not.toContain(SECRET);
    expect(containsDslSourceCredential(line)).toBe(true);
  });

  it('keeps a mapping JSONPath and a schema type name only inside their blocks', () => {
    const dsl = [
      '  response_mapping:',
      '    token: "$.data.access_token"',
      '  body_schema: |',
      '    {"password": "string"}',
      '  headers:',
      '    token: "$.data.access_token"',
    ].join('\n');
    const out = redactDslSourceCredentials(dsl).split('\n');
    expect(out[1]).toBe('    token: "$.data.access_token"');
    expect(out[3]).toBe('    {"password": "string"}');
    expect(out[5]).toBe('    token: "[REDACTED]"');
  });

  it('keeps hyphenated header names in DSL syntax when redacting them', () => {
    expect(redactDslSourceCredentials('X-Session-Token: "abc123literal"')).toBe(
      'X-Session-Token: "[REDACTED]"',
    );
    expect(redactDslSourceCredentials('X-Session-Token: "{{_secret.session_token}}"')).toBe(
      'X-Session-Token: "{{_secret.session_token}}"',
    );
  });

  it('detects a masked value under a hyphenated header name', () => {
    expect(containsRedactedCredentialValue('X-Session-Token: [REDACTED]')).toBe(true);
    expect(containsRedactedCredentialValue('X-Client-Secret: "[REDACTED]"')).toBe(true);
  });
});

describe('export file withholding — unquoted and trailing forms', () => {
  it('keeps unquoted template-only auth headers', () => {
    expect(
      containsHighConfidenceSecretText('headers:\n  Authorization: Bearer {{_secret.t}}'),
    ).toBe(false);
    expect(containsHighConfidenceSecretText('headers:\n  X-Auth-token: {{session.x}}')).toBe(false);
  });

  it('withholds a reference followed by a literal outside the quotes', () => {
    expect(containsHighConfidenceSecretText('Authorization: "{{input.a}}" hunter2')).toBe(true);
  });
});

describe('the local template-reference copy is the canonical rule, byte for byte', () => {
  it('matches shared-kernel from the namespace list to the end of file', () => {
    const body = (relative: string) => {
      const source = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
      return source.slice(source.indexOf('/**\n * Namespaces the platform'));
    };
    const canonical = body('../../../shared-kernel/src/template-reference.ts');
    expect(canonical.length).toBeGreaterThan(1_000);
    expect(body('../utils/template-reference.ts')).toBe(canonical);
  });
});

describe('URL query and userinfo template references (round 2)', () => {
  it.each([
    'endpoint: "https://api.x.com/v1/cards?api_key={{_secret.k}}&q=1"',
    'endpoint: "https://{{input.u}}:{{_secret.p}}@api.x.com/v1"',
    'endpoint: https://api.x.com/v1?sig={{input.s}}',
    'endpoint: "https://api.x.com/v1?token={{session.jwt}}&page=2"',
  ])('keeps %s byte-identical', (line) => {
    expect(redactDslSourceCredentials(line)).toBe(line);
  });

  it.each([
    ['endpoint: "https://api.x.com/v1/cards?api_key=Zq9literal&q=1"', 'Zq9literal'],
    ['endpoint: "https://svc:Zq9literal@api.x.com/v1"', 'Zq9literal'],
    ['endpoint: "https://api.x.com/v1?api_key={{_secret.k}}Zq9literal"', 'Zq9literal'],
  ])('still removes the literal in %s', (line, secret) => {
    expect(redactDslSourceCredentials(line)).not.toContain(secret);
  });

  it.each([
    'endpoint: "https://api.x.com/v1/cards?api_key=[REDACTED]&q=1"',
    'endpoint: "https://x.com/a?sig=[REDACTED]"',
  ])('detects a masked query value in %s', (line) => {
    expect(containsRedactedCredentialValue(line)).toBe(true);
  });

  it('accepts JSONPath in a mapping only when it is well formed', () => {
    const dsl = ['  response_mapping:', '    api_key: $[Zq7Lit', '    token: $.data.token'].join(
      '\n',
    );
    const out = redactDslSourceCredentials(dsl).split('\n');
    expect(out[1]).not.toContain('Zq7Lit');
    expect(out[2]).toBe('    token: $.data.token');
  });

  it('withholds a templated auth header followed by a commented or CR-separated literal', () => {
    expect(containsHighConfidenceSecretText('authorization: "{{input.x}}" # hunter2')).toBe(true);
    expect(containsHighConfidenceSecretText('authorization: Bearer {{config.K}}\r hunter2')).toBe(
      true,
    );
  });
});

describe('URL templates on raw text (round 3)', () => {
  it.each([
    'endpoint: "https://api.x.com/customers/{{input.customer_id}}/cards?api_key={{_secret.k}}"',
    'endpoint: "https://api.x.com/customers/{{input.customer_id}}/cards?q=1"',
    'endpoint: "https://{{input.u}}:{{_secret.p}}@api.x.com/{{input.path}}?sig={{input.s}}#token={{session.t}}"',
  ])('keeps %s byte-identical (no percent-encoding)', (line) => {
    expect(redactDslSourceCredentials(line)).toBe(line);
  });

  it('redacts the literal and keeps the path template in a mixed URL', () => {
    const out = redactDslSourceCredentials(
      'endpoint: "https://api.x.com/customers/{{input.customer_id}}/cards?api_key={{_secret.k}}&token=Zq9literal"',
    );
    expect(out).not.toContain('Zq9literal');
    expect(out).toContain('/customers/{{input.customer_id}}/cards?api_key={{_secret.k}}&token=');
    expect(out).not.toContain('%7B');
    expect((out.match(/"/g) ?? []).length % 2).toBe(0);
  });

  it.each([
    'endpoint: "https://{{input.u}}:Zq9literal@api.x.com/v1"',
    'endpoint: "https://api.x.com/v1#token=Zq9literal&q={{input.x}}"',
  ])('removes the literal in %s', (line) => {
    expect(redactDslSourceCredentials(line)).not.toContain('Zq9literal');
  });

  it('keeps a closing quote when the safety net redacts', () => {
    const out = redactDslSourceCredentials('x: "?api_key={{input.x}}&token=lit2"');
    expect(out).not.toContain('lit2');
    expect((out.match(/"/g) ?? []).length % 2).toBe(0);
  });

  it('withholds YAML-list and file-leading auth headers with literals', () => {
    expect(containsHighConfidenceSecretText('- Authorization: "{{secrets.K}}" hunter2')).toBe(true);
    expect(containsHighConfidenceSecretText('  Authorization: hunter2')).toBe(true);
    expect(containsHighConfidenceSecretText('- Authorization: "{{secrets.K}}"')).toBe(false);
  });
});

describe('round 4', () => {
  it('redacts a literal behind a backslash host the way the previous release did', () => {
    const line = 'endpoint: "https://api.x.com\\api_key=a?q=1&%61pi_key=Zq9literal&z={{input.x}}"';
    expect(redactDslSourceCredentials(line)).not.toContain('Zq9literal');
  });

  it('keeps a template-only auth header in a CRLF file', () => {
    expect(
      containsHighConfidenceSecretText('headers:\r\n  Authorization: "Bearer {{_secret.t}}"\r\n'),
    ).toBe(false);
  });

  it('leaks nothing on a pathological long line (which skips the syntax-aware passes)', () => {
    // Cost on this input is dominated by the global sanitizer's provider-key patterns
    // (measured equal to sanitizeResponse); no timing bound here, it would flake in CI.
    // 20k chars: well over the 4,096-char syntax-aware cap, small enough that the
    // global patterns' own (pre-existing) cost stays far below the timeout under load.
    const line = ` ${'a-'.repeat(10_000)}token: Zq9literal`;
    expect(line.length).toBeGreaterThan(4_096);
    expect(redactDslSourceCredentials(line)).not.toContain('Zq9literal');
  }, 30_000);
});
