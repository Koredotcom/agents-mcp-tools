/** Project guardrail policies and selected workspace providers through Studio. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const projectId = z.string().min(1);
const policyId = z.string().min(1);
const providerId = z.string().min(1);
const ruleDefinition = z
  .object({
    guardrailName: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Stable rule name; required by Runtime. A rule without this field is silently dropped upstream.',
      ),
    kind: z.enum(['input', 'output', 'both']),
    override: z.enum(['define', 'inherit', 'disable']).optional(),
    check: z
      .string()
      .min(1)
      .optional()
      .describe(
        'CEL expression, for example input.contains("password"). Required for define unless provider or llmCheck is set.',
      ),
    provider: z.string().min(1).optional(),
    llmCheck: z.string().min(1).optional(),
    action: z.string().min(1).optional(),
    threshold: z.number().min(0).max(1).optional(),
  })
  .passthrough();
const policyFields = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    scopeType: z.enum(['project', 'agent']).optional(),
    agentDefId: z.string().min(1).optional(),
    settings: z.record(z.unknown()).optional(),
    rules: z.array(ruleDefinition).max(200).optional(),
    constitution: z.array(z.record(z.unknown())).max(200).optional(),
    providerOverrides: z.array(z.record(z.unknown())).max(100).optional(),
    caching: z.record(z.unknown()).optional(),
    budget: z.record(z.unknown()).optional(),
    status: z.enum(['draft', 'active', 'archived']).optional(),
    changelog: z.string().max(2000).optional(),
  })
  .strict();
const scannerOverride = z
  .object({
    id: z.string().min(1),
    enabled: z.boolean().nullable().optional(),
    threshold: z.number().min(0.01).max(1).nullable().optional(),
    action: z.string().min(1).nullable().optional(),
  })
  .strict();

export const platformGuardrailsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list_policies'), projectId }).strict(),
  z.object({ action: z.literal('get_policy'), projectId, policyId }).strict(),
  z
    .object({
      action: z.literal('create_policy'),
      projectId,
      policy: policyFields
        .extend({ name: z.string().trim().min(1).max(200), settings: z.record(z.unknown()) })
        .strict(),
    })
    .strict(),
  z
    .object({ action: z.literal('update_policy'), projectId, policyId, patch: policyFields })
    .strict(),
  z
    .object({ action: z.literal('activate_policy'), projectId, policyId, confirm: z.boolean() })
    .strict(),
  z
    .object({ action: z.literal('delete_policy'), projectId, policyId, confirm: z.boolean() })
    .strict(),
  z.object({ action: z.literal('list_providers'), projectId }).strict(),
  z.object({ action: z.literal('provider_impact'), projectId, providerId }).strict(),
  z.object({ action: z.literal('select_provider'), projectId, providerId }).strict(),
  z
    .object({ action: z.literal('deselect_provider'), projectId, providerId, confirm: z.boolean() })
    .strict(),
  z
    .object({
      action: z.literal('update_scanners'),
      projectId,
      providerId,
      scannerOverrides: z.array(scannerOverride).max(200),
    })
    .strict(),
]);
export type PlatformGuardrailsArgs = z.infer<typeof platformGuardrailsSchema>;

export async function platformGuardrails(
  args: PlatformGuardrailsArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformGuardrailsSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid Guardrails arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  const sensitive = findSensitiveFieldPath(input);
  if (sensitive)
    return projectSurfaceFailure(
      `Raw credential field "${sensitive}" is not allowed in MCP arguments.`,
    );
  if ('confirm' in input && !input.confirm)
    return projectSurfaceFailure(`${input.action} requires confirm: true.`, {
      needsConfirmation: true,
    });
  if (input.action === 'update_policy' && Object.keys(input.patch).length === 0)
    return projectSurfaceFailure('At least one policy field is required.');
  if (input.action === 'create_policy' && input.policy.status === 'active')
    return projectSurfaceFailure(
      'Create a draft policy, then use activate_policy with confirm: true.',
    );
  if (input.action === 'update_policy' && input.patch.status === 'active')
    return projectSurfaceFailure('Use activate_policy with confirm: true to activate a policy.');
  if (input.action === 'create_policy' || input.action === 'update_policy') {
    const rules = input.action === 'create_policy' ? input.policy.rules : input.patch.rules;
    for (const [index, rule] of (rules ?? []).entries()) {
      if (
        (rule.override ?? 'define') === 'define' &&
        !rule.check &&
        !rule.provider &&
        !rule.llmCheck
      ) {
        return projectSurfaceFailure(
          `Rule ${index + 1} (${rule.guardrailName}) needs check, provider, or llmCheck; Runtime would silently drop it.`,
          {
            code: 'RULE_INCOMPLETE',
          },
        );
      }
    }
  }
  const project = validatePathParam(input.projectId, 'projectId');
  let path: string;
  let method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET';
  let body: unknown;
  if (
    input.action === 'list_providers' ||
    input.action === 'provider_impact' ||
    input.action === 'select_provider' ||
    input.action === 'deselect_provider' ||
    input.action === 'update_scanners'
  ) {
    path = `/api/projects/${project}/guardrail-providers`;
    if (input.action !== 'list_providers') {
      path += `/${validatePathParam(input.providerId, 'providerId')}`;
      if (input.action === 'provider_impact') path += '/impact';
      if (input.action === 'select_provider') {
        path += '/select';
        method = 'POST';
        body = {};
      }
      if (input.action === 'deselect_provider') method = 'DELETE';
      if (input.action === 'update_scanners') {
        path += '/scanners';
        method = 'PUT';
        body = { scannerOverrides: input.scannerOverrides };
      }
    }
  } else {
    const query = new URLSearchParams({ projectId: project });
    if ('policyId' in input) query.set('policyId', validatePathParam(input.policyId, 'policyId'));
    if (input.action === 'activate_policy') query.set('action', 'activate');
    path = `/api/admin/guardrail-policies?${query}`;
    if (input.action === 'create_policy') {
      method = 'POST';
      body = input.policy;
    }
    if (input.action === 'update_policy') {
      method = 'PUT';
      body = input.patch;
    }
    if (input.action === 'activate_policy') {
      method = 'POST';
      body = {};
    }
    if (input.action === 'delete_policy') method = 'DELETE';
  }
  return projectSurfaceRequest(
    'platform_guardrails',
    input.action,
    ctx,
    { method, path, ...(body === undefined ? {} : { body }) },
    dependencies,
  );
}
