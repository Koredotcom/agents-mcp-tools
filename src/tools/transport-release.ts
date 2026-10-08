/**
 * Shared projection of "this session lost its socket" for tool responses.
 *
 * A released transport and an unknown session are different outcomes with
 * different remedies, but both surfaced as a bare failure string. Callers can
 * now branch on `recoverable` / `reasonCode` instead of matching prose, and
 * support can see which close Runtime sent.
 */
import type { DebugContext } from './index.js';

export const TRANSPORT_RELEASED_REASON_CODE = 'TRANSPORT_RELEASED';

export interface TransportReleaseProjection {
  recoverable: true;
  reasonCode: typeof TRANSPORT_RELEASED_REASON_CODE;
  transportRelease?: {
    at: string;
    reason: string;
    close?: { code: number; reason: string; initiatedLocally: boolean };
  };
}

/**
 * Returns the additive recoverability fields when the debugger still holds the
 * session identity, and nothing at all when it does not — an id the store never
 * issued stays a plain not-found so callers are not told to retry forever.
 */
export function describeTransportRelease(
  ctx: DebugContext,
  sessionId: string,
): TransportReleaseProjection | Record<string, never> {
  const session = ctx.sessionStore.getSession(sessionId);
  if (!session) return {};
  // An observed session is someone else's. Calling it recoverable steers the
  // caller into debug_resume_session, which would displace its real owner, so
  // this path says nothing at all for them.
  if (session.origin === 'observed') return {};

  const release = session.transportRelease;
  return {
    recoverable: true,
    reasonCode: TRANSPORT_RELEASED_REASON_CODE,
    ...(release
      ? {
          transportRelease: {
            at: release.at.toISOString(),
            reason: release.reason,
            ...(release.close ? { close: release.close } : {}),
          },
        }
      : {}),
  };
}
