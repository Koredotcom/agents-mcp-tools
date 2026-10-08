/**
 * Agent Tools
 *
 * debug_list_agents - List available agents
 * debug_load_agent - Load an agent and create debug session
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';

// =============================================================================
// debug_list_agents
// =============================================================================

export const listAgentsSchema = z.object({
  domain: z.string().optional().describe('Filter by domain'),
  projectId: z.string().min(1).optional().describe('Filter by owning project'),
  limit: z.number().int().min(1).max(100).default(50).describe('Maximum agents to return'),
  offset: z.number().int().min(0).default(0).describe('Number of agents to skip'),
});

/** Frozen input contract used by the historical legacy-v1 discovery profile. */
export const legacyListAgentsSchema = z.object({
  domain: z.string().optional().describe('Filter by domain'),
});

type LegacyListAgentsArgs = z.infer<typeof legacyListAgentsSchema>;
export type ListAgentsArgs = z.infer<typeof listAgentsSchema>;
type ListAgentsHandlerArgs = ListAgentsArgs | LegacyListAgentsArgs;

export async function listAgents(args: ListAgentsHandlerArgs, ctx: DebugContext): Promise<string> {
  try {
    const legacy =
      !Object.prototype.hasOwnProperty.call(args, 'projectId') &&
      !Object.prototype.hasOwnProperty.call(args, 'limit') &&
      !Object.prototype.hasOwnProperty.call(args, 'offset');
    const response = legacy
      ? await ctx.httpClient.listAgents()
      : await ctx.httpClient.listAgents({
          limit: (args as ListAgentsArgs).limit,
          offset: (args as ListAgentsArgs).offset,
          ...((args as ListAgentsArgs).projectId
            ? { projectId: (args as ListAgentsArgs).projectId }
            : {}),
        });

    if (!response.success) {
      return JSON.stringify({
        success: false,
        error: 'Failed to list agents',
      });
    }

    // Runtime returns a flat array of agents. Group by domain for the MCP response.
    const rawAgents = Array.isArray(response.agents)
      ? (response.agents as unknown as Array<Record<string, unknown>>)
      : [];

    const currentArgs = args as ListAgentsArgs;
    const offset = response.offset ?? currentArgs.offset;
    const limit = response.limit ?? currentArgs.limit;
    const total = response.total ?? rawAgents.length;
    const isTruncated = response.hasMore ?? offset + rawAgents.length < total;
    const nextOffset = response.nextOffset ?? (isTruncated ? offset + rawAgents.length : null);

    // Group by domain (fall back to "default" if agent has no domain)
    const grouped: Record<string, Array<Record<string, unknown>>> = {};
    for (const agent of rawAgents) {
      const domain = (agent.domain as string) || 'default';
      if (!grouped[domain]) grouped[domain] = [];
      grouped[domain].push(agent);
    }

    if (legacy) {
      if (args.domain) {
        const filtered = grouped[args.domain] || [];
        return JSON.stringify({
          success: true,
          total: filtered.length,
          domains: [args.domain],
          agents: { [args.domain]: filtered },
        });
      }

      return JSON.stringify({
        success: true,
        total: rawAgents.length,
        domains: Object.keys(grouped),
        agents: grouped,
      });
    }

    // Filter by domain if specified
    if (args.domain) {
      const filtered = grouped[args.domain] || [];
      return JSON.stringify({
        success: true,
        total,
        offset,
        limit,
        is_truncated: isTruncated,
        next_offset: nextOffset,
        domains: [args.domain],
        agents: { [args.domain]: filtered },
      });
    }

    return JSON.stringify({
      success: true,
      total,
      offset,
      limit,
      is_truncated: isTruncated,
      next_offset: nextOffset,
      domains: Object.keys(grouped),
      agents: grouped,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return JSON.stringify({
      success: false,
      error: `Failed to list agents: ${message}`,
    });
  }
}

// =============================================================================
// debug_load_agent
// =============================================================================

export const loadAgentSchema = z.object({
  agentPath: z
    .string()
    .describe('Agent path in format "domain/name" (e.g., "hotel-booking/booking_agent")'),
  projectId: z.string().describe('Project ID that owns the agent'),
  deploymentId: z.string().optional().describe('Optional deployment ID to load'),
  environment: z.string().optional().describe('Optional environment to load'),
  versionId: z.string().optional().describe('Optional agent version ID to load'),
  initialMessage: z.string().optional().describe('Optional initial message for the loaded agent'),
  callerData: z
    .record(z.unknown())
    .optional()
    .describe('Optional caller data exposed to the loaded agent session'),
  interactionContext: z
    .unknown()
    .optional()
    .describe('Optional locale, timezone, or other interaction context'),
});

/** Frozen input contract used by the historical legacy-v1 load profile. */
export const legacyLoadAgentSchema = z.object({
  agentPath: z
    .string()
    .describe('Agent path in format "domain/name" (e.g., "hotel-booking/booking_agent")'),
  projectId: z.string().describe('Project ID that owns the agent'),
});

export type LoadAgentArgs = z.infer<typeof loadAgentSchema>;

export async function loadAgent(args: LoadAgentArgs, ctx: DebugContext): Promise<string> {
  const { agentPath, projectId } = args;
  const loadOptions = {
    ...(args.deploymentId !== undefined ? { deploymentId: args.deploymentId } : {}),
    ...(args.environment !== undefined ? { environment: args.environment } : {}),
    ...(args.versionId !== undefined ? { versionId: args.versionId } : {}),
    ...(args.initialMessage !== undefined ? { initialMessage: args.initialMessage } : {}),
    ...(args.callerData !== undefined ? { callerData: args.callerData } : {}),
    ...(args.interactionContext !== undefined
      ? { interactionContext: args.interactionContext }
      : {}),
  };

  // Ensure connected
  if (!ctx.wsClient.isConnected()) {
    return JSON.stringify({
      success: false,
      error: 'Not connected to server. Call platform_connect first.',
    });
  }

  let wsClient = ctx.wsClient;
  if (ctx.sessionConnections) {
    try {
      wsClient = await ctx.sessionConnections.createForLoad();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return JSON.stringify({
        success: false,
        error: `Failed to create an isolated debug session connection: ${message}`,
      });
    }
  }

  return new Promise((resolve) => {
    let resolved = false;
    const discardDedicatedConnection = () => {
      if (wsClient !== ctx.wsClient) ctx.sessionConnections?.discard(wsClient);
    };
    const restoreHandlers = () => {
      wsClient.onAgentLoaded = originalOnAgentLoaded;
      wsClient.onAgentLoadError = originalOnAgentLoadError;
    };
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        restoreHandlers();
        discardDedicatedConnection();
        resolve(
          JSON.stringify({
            success: false,
            error: 'Timeout waiting for agent to load',
          }),
        );
      }
    }, 30000);

    // Set up one-time handlers for the response
    const originalOnAgentLoaded = wsClient.onAgentLoaded;
    const originalOnAgentLoadError = wsClient.onAgentLoadError;

    wsClient.onAgentLoaded = (sessionId, agent) => {
      // Restore original handlers
      restoreHandlers();

      // Create session in store
      if (wsClient !== ctx.wsClient) ctx.sessionConnections?.register(sessionId, wsClient);
      ctx.sessionStore.createSession(sessionId, agent.id, agent);

      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        resolve(
          JSON.stringify({
            success: true,
            sessionId,
            agent: {
              id: agent.id,
              name: agent.name,
              domain: agent.domain,
              type: agent.type,
              mode: agent.mode,
              toolCount: agent.toolCount,
              gatherFieldCount: agent.gatherFieldCount,
              isSupervisor: agent.isSupervisor,
            },
            message: `Agent "${agent.name}" loaded successfully. Session ID: ${sessionId}`,
          }),
        );
      }

      // Call original handler if it exists
      originalOnAgentLoaded?.(sessionId, agent);
    };

    wsClient.onAgentLoadError = (error) => {
      // Restore original handlers
      restoreHandlers();
      discardDedicatedConnection();

      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        resolve(
          JSON.stringify({
            success: false,
            error,
          }),
        );
      }

      // Call original handler if it exists
      originalOnAgentLoadError?.(error);
    };

    // Send load request
    try {
      if (Object.keys(loadOptions).length > 0) {
        wsClient.loadAgent(agentPath, projectId, loadOptions);
      } else {
        wsClient.loadAgent(agentPath, projectId);
      }
    } catch (error) {
      clearTimeout(timeout);
      restoreHandlers();
      discardDedicatedConnection();
      resolved = true;
      const message = error instanceof Error ? error.message : String(error);
      resolve(JSON.stringify({ success: false, error: message }));
    }
  });
}
