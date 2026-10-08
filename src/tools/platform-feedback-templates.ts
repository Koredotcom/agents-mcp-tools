/** Project feedback-template authoring through the permission-gated Studio API. */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import {
  requestStudioJson,
  StudioResponseBodyTimeoutError,
  StudioResponseTooLargeError,
  type StudioApiDependencies,
} from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath, sanitizeResponse } from '../utils/sanitize.js';

const stringsSchema = z
  .object({
    prompt: z
      .string()
      .min(1)
      .max(1024)
      .describe('Question shown to the customer; 1–1024 characters.'),
    submitLabel: z.string().max(128).optional(),
    pendingMessage: z.string().max(512).optional(),
    successMessage: z.string().max(512).optional(),
    errorMessage: z.string().max(512).optional(),
    scaleLowLabel: z.string().max(128).optional(),
    scaleHighLabel: z.string().max(128).optional(),
  })
  .strict();

const commentSchema = z
  .object({
    visibility: z
      .enum(['always', 'never', 'conditional'])
      .describe('Whether to ask for a comment; conditional requires evaluable condition rules.'),
    rules: z
      .array(
        z
          .object({
            when: z
              .string()
              .min(1)
              .describe('Nonempty survey condition expression validated by the platform.'),
          })
          .strict(),
      )
      .optional()
      .describe('Comment conditions used when visibility is conditional.'),
    prompt: z.string().max(512).optional(),
    placeholder: z.string().max(256).optional(),
  })
  .strict();

const followUpSchema = z
  .object({
    enabled: z.boolean().describe('Whether this optional follow-up question is active.'),
    question: z.string().max(1024).optional(),
    answerType: z.enum(['text', 'rating']).describe('Answer type for the follow-up question.'),
    ratingType: z.enum(['thumbs', 'star', 'scale', 'text']).optional(),
    rules: z
      .array(
        z
          .object({
            when: z
              .string()
              .min(1)
              .describe('Nonempty survey condition expression validated by the platform.'),
            question: z.string().max(1024).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

const definitionSchema = z
  .object({
    name: z
      .string()
      .min(2)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,62}[A-Za-z0-9]$/)
      .describe(
        'Exact project reference name for FEEDBACK_TEMPLATE: 2–64 characters, starts with a letter, ends with a letter or digit, and otherwise contains only letters, digits or underscores.',
      ),
    description: z.string().max(1024).optional(),
    ratingType: z
      .enum(['thumbs', 'star', 'scale', 'text'])
      .describe('Rating control; immutable after create. Create a new template to change it.'),
    strings: stringsSchema.describe('Customer-visible wording and labels.'),
    comment: commentSchema.describe(
      'Comment visibility and wording; conditions are validated by the platform.',
    ),
    followUp: followUpSchema
      .optional()
      .describe('Optional second question; it does not change the primary rating.'),
    voiceCapture: z
      .enum(['not_on_voice', 'keypad', 'speech'])
      .describe('How the survey is captured on voice channels.'),
    expiresAfterSeconds: z
      .number()
      .int()
      .min(30)
      .max(86400)
      .optional()
      .describe('Answer window in seconds, from 30 through 86400.'),
    ratingDisplay: z
      .enum(['star', 'emoji'])
      .optional()
      .describe('Presentation style for the rating control where supported.'),
  })
  .strict();

const patchSchema = definitionSchema
  .partial()
  .extend({
    name: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe(
        'Existing unchanged legacy name may be up to 128 characters; a changed name must satisfy the create-name rule. Read references before renaming.',
      ),
  })
  .strict();
const projectId = z
  .string()
  .min(1)
  .describe('Authorized project ID; template and agent reference must be in this same project.');
const templateId = z
  .string()
  .min(1)
  .describe('Template ID returned by list or create; not the FEEDBACK_TEMPLATE name.');

export const platformFeedbackTemplatesSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      projectId,
      limit: z.number().int().min(1).max(200).optional().describe('Page size from 1 through 200.'),
      cursor: z
        .string()
        .min(1)
        .optional()
        .describe('Opaque cursor returned by the prior list page.'),
    })
    .strict(),
  z.object({ action: z.literal('get'), projectId, templateId }).strict(),
  z.object({ action: z.literal('references'), projectId, templateId }).strict(),
  z
    .object({
      action: z.literal('create'),
      projectId,
      definition: definitionSchema.describe(
        'Complete template definition. No configurable scoringMethod field exists; Analytics selects scoring at read time.',
      ),
    })
    .strict(),
  z
    .object({
      action: z.literal('update'),
      projectId,
      templateId,
      patch: patchSchema.describe(
        'Nonempty field patch; ratingType may be included only unchanged and the server rejects a rating-control change.',
      ),
    })
    .strict(),
  z
    .object({
      action: z.literal('delete'),
      projectId,
      templateId,
      confirm: z
        .boolean()
        .describe('Must be true. Referenced authored working copies cannot be deleted.'),
    })
    .strict(),
]);

export type PlatformFeedbackTemplatesArgs = z.infer<typeof platformFeedbackTemplatesSchema>;

function error(message: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(sanitizeResponse({ success: false, error: message, ...extra }));
}

export async function platformFeedbackTemplates(
  args: PlatformFeedbackTemplatesArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const unsafePath = findSensitiveFieldPath(args);
  if (unsafePath)
    return error(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);

  try {
    const base = `/api/projects/${validatePathParam(args.projectId, 'projectId')}/survey-templates`;
    let path = base;
    let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
    let body: unknown;

    switch (args.action) {
      case 'list': {
        const query = new URLSearchParams();
        if (args.limit !== undefined) query.set('limit', String(args.limit));
        if (args.cursor !== undefined) query.set('cursor', args.cursor);
        if (query.size) path += `?${query.toString()}`;
        break;
      }
      case 'get':
      case 'references':
      case 'update':
      case 'delete': {
        path += `/${validatePathParam(args.templateId, 'templateId')}`;
        if (args.action === 'references') path += '/references';
        if (args.action === 'update') {
          if (Object.keys(args.patch).length === 0)
            return error('At least one template field is required for update.');
          method = 'PATCH';
          body = args.patch;
        }
        if (args.action === 'delete') {
          if (args.confirm !== true)
            return error('Deleting a feedback template requires confirm: true.', {
              needsConfirmation: true,
            });
          method = 'DELETE';
        }
        break;
      }
      case 'create':
        method = 'POST';
        body = args.definition;
        break;
    }

    const result = await requestStudioJson(
      ctx,
      {
        method,
        path,
        ...(body === undefined ? {} : { body }),
        timeoutMs: 30_000,
        maxResponseBytes: 1_048_576,
        bodyTimeoutMs: 30_000,
      },
      dependencies,
    );
    if (result.ok) return JSON.stringify(result.body, null, 2);
    return error(`${method} ${path} failed: ${result.status} ${result.statusText}`, {
      status: result.status,
      body: result.body,
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
      ...(result.status === 404
        ? {
            hint: 'The project, template, or Studio route was not found; check the identifiers and connected platform version.',
          }
        : {}),
    });
  } catch (cause) {
    if (
      cause instanceof StudioResponseTooLargeError ||
      cause instanceof StudioResponseBodyTimeoutError
    ) {
      return error(cause.message, { code: cause.code });
    }
    return error(
      `platform_feedback_templates ${args.action} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}
