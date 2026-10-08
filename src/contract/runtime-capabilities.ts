export type RuntimeCapabilityPermission = 'session:read' | 'agent:read';

export interface RuntimeCapability {
  readonly id:
    | 'session-list'
    | 'session-detail'
    | 'session-traces'
    | 'session-analysis'
    | 'session-trace-view'
    | 'session-diagnostics'
    | 'agent-diagnostics';
  readonly method: 'GET';
  readonly path: string;
  readonly permission: RuntimeCapabilityPermission;
  readonly responseContract: string;
  readonly consumers: readonly string[];
}

/**
 * Public route contract consumed by the distributed MCP package. Runtime is
 * the implementation owner; this list is intentionally data-only so it does
 * not introduce a private Runtime dependency into the published package.
 */
export const RUNTIME_DEBUG_CAPABILITIES: readonly RuntimeCapability[] = Object.freeze([
  {
    id: 'session-list',
    method: 'GET',
    path: '/api/projects/:projectId/sessions',
    permission: 'session:read',
    responseContract: 'history-list-v2',
    consumers: ['debug_session_history:list'],
  },
  {
    id: 'session-detail',
    method: 'GET',
    path: '/api/projects/:projectId/sessions/:sessionId',
    permission: 'session:read',
    responseContract: 'session-detail-v2',
    consumers: ['debug_get_current_state:invoke', 'debug_get_flow_graph:invoke'],
  },
  {
    id: 'session-traces',
    method: 'GET',
    path: '/api/projects/:projectId/sessions/:sessionId/traces',
    permission: 'session:read',
    responseContract: 'history-traces-v2',
    consumers: [
      'debug_session_history:get',
      'debug_traces:invoke',
      'debug_get_errors:invoke',
      'debug_get_span_tree:invoke',
      'debug_explain_decision:invoke',
      'debug_get_flow_graph:invoke',
    ],
  },
  {
    id: 'session-analysis',
    method: 'GET',
    path: '/api/projects/:projectId/sessions/:sessionId/analysis',
    permission: 'session:read',
    responseContract: 'session-analysis-v2',
    consumers: ['debug_analyze_session:invoke'],
  },
  {
    id: 'session-trace-view',
    method: 'GET',
    path: '/api/projects/:projectId/sessions/:sessionId/trace-view',
    permission: 'session:read',
    responseContract: 'session-trace-view-v2',
    consumers: [],
  },
  {
    id: 'session-diagnostics',
    method: 'GET',
    path: '/api/projects/:projectId/diagnostics/sessions/:sessionId',
    permission: 'session:read',
    responseContract: 'diagnostic-report-v1',
    consumers: ['debug_diagnose:invoke'],
  },
  {
    id: 'agent-diagnostics',
    method: 'GET',
    path: '/api/projects/:projectId/diagnostics/agents/:agentName',
    permission: 'agent:read',
    responseContract: 'diagnostic-report-v1',
    consumers: ['debug_diagnose:invoke'],
  },
]);
