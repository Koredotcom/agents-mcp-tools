import { describe, expect, it, vi } from 'vitest';

import { legacyListAgentsSchema, listAgents, listAgentsSchema } from '../tools/agents.js';
import type { DebugContext } from '../tools/index.js';

describe('debug_list_agents pagination and project scope', () => {
  it('passes the bounded project page through and preserves grouped output', async () => {
    const listAgentsRequest = vi.fn(async () => ({
      success: true,
      total: 5,
      agents: [
        { id: 'agent-3', name: 'agent-3', projectId: 'project-1' },
        { id: 'agent-4', name: 'agent-4', projectId: 'project-1' },
      ],
      offset: 2,
      limit: 2,
      hasMore: true,
      nextOffset: 4,
    }));
    const ctx = {
      httpClient: { listAgents: listAgentsRequest },
    } as unknown as DebugContext;

    const result = JSON.parse(
      await listAgents(
        listAgentsSchema.parse({ projectId: 'project-1', limit: 2, offset: 2 }),
        ctx,
      ),
    );

    expect(listAgentsRequest).toHaveBeenCalledWith({
      limit: 2,
      offset: 2,
      projectId: 'project-1',
    });
    expect(result).toMatchObject({
      success: true,
      total: 5,
      offset: 2,
      limit: 2,
      is_truncated: true,
      next_offset: 4,
    });
    expect(result.agents.default).toHaveLength(2);
    expect(result.agents.default[0]).toMatchObject({
      id: 'agent-3',
      projectId: 'project-1',
    });
  });

  it('defaults MCP discovery to a bounded first page', async () => {
    const listAgentsRequest = vi.fn(async () => ({
      success: true,
      total: 0,
      agents: [],
      offset: 0,
      limit: 50,
      hasMore: false,
      nextOffset: null,
    }));
    const ctx = {
      httpClient: { listAgents: listAgentsRequest },
    } as unknown as DebugContext;

    await listAgents(listAgentsSchema.parse({}), ctx);

    expect(listAgentsRequest).toHaveBeenCalledWith({ limit: 50, offset: 0 });
  });

  it('preserves the legacy unbounded request and response envelope', async () => {
    const listAgentsRequest = vi.fn(async () => ({
      success: true,
      total: 99,
      agents: [
        { id: 'support-1', name: 'support', domain: 'support' },
        { id: 'support-2', name: 'billing', domain: 'support' },
        { id: 'sales-1', name: 'sales', domain: 'sales' },
      ],
    }));
    const ctx = {
      httpClient: { listAgents: listAgentsRequest },
    } as unknown as DebugContext;

    const args = legacyListAgentsSchema.parse({ domain: 'support' });
    expect(args).toEqual({ domain: 'support' });
    const result = JSON.parse(await listAgents(args, ctx));

    expect(listAgentsRequest).toHaveBeenCalledTimes(1);
    expect(listAgentsRequest.mock.calls[0]).toEqual([]);
    expect(result).toEqual({
      success: true,
      total: 2,
      domains: ['support'],
      agents: {
        support: [
          { id: 'support-1', name: 'support', domain: 'support' },
          { id: 'support-2', name: 'billing', domain: 'support' },
        ],
      },
    });
    expect(result).not.toHaveProperty('offset');
    expect(result).not.toHaveProperty('limit');
    expect(result).not.toHaveProperty('is_truncated');
    expect(result).not.toHaveProperty('next_offset');
  });
});
