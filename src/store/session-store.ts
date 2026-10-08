/**
 * Session Store
 *
 * Manages active debug sessions and their states.
 */

import type {
  DebugSession,
  AgentDetails,
  AgentState,
  DecisionLogEntry,
  DebugSessionOrigin,
  TransportRelease,
} from '../types.js';

/**
 * Identity records are small and must outlive the bounded WebSocket transport
 * that created them, so this store is bounded on its own terms rather than by
 * transport eviction. Runtime keeps a loaded debug session addressable well
 * past the 30-minute transport idle window, and a caller that still holds the
 * returned session ID must still be told the session exists.
 */
const DEFAULT_MAX_SESSIONS = 256;
const DEFAULT_SESSION_TTL_MS = 4 * 60 * 60 * 1_000;

export interface SessionStoreOptions {
  maxSessions?: number;
  ttlMs?: number;
}

export class SessionStore {
  private sessions: Map<string, DebugSession> = new Map();
  private activeSessionId: string | null = null;
  private readonly maxSessions: number;
  private readonly ttlMs: number;

  constructor(options: SessionStoreOptions = {}) {
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    if (!Number.isInteger(this.maxSessions) || this.maxSessions < 1) {
      throw new Error('maxSessions must be a positive integer.');
    }
    this.ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs < 1) {
      throw new Error('ttlMs must be a positive integer.');
    }
  }

  /**
   * Create a new session
   */
  createSession(
    sessionId: string,
    agentId: string,
    agentDetails?: AgentDetails,
    origin: DebugSessionOrigin = 'loaded',
  ): DebugSession {
    this.pruneExpired();
    while (!this.sessions.has(sessionId) && this.sessions.size >= this.maxSessions) {
      if (!this.evictLeastRecentlyActive()) break;
    }
    const session: DebugSession = {
      id: sessionId,
      origin,
      agentId,
      agentDetails,
      createdAt: new Date(),
      lastActivityAt: new Date(),
    };
    this.sessions.set(sessionId, session);
    this.activeSessionId = sessionId;
    return session;
  }

  /**
   * Get a session by ID
   */
  getSession(sessionId: string): DebugSession | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) return undefined;
    if (this.isExpired(session)) {
      this.deleteSession(sessionId);
      return undefined;
    }
    return session;
  }

  /**
   * Get the active session
   */
  getActiveSession(): DebugSession | undefined {
    if (!this.activeSessionId) return undefined;
    return this.sessions.get(this.activeSessionId);
  }

  /**
   * Set active session
   */
  setActiveSession(sessionId: string): void {
    if (this.sessions.has(sessionId)) {
      this.activeSessionId = sessionId;
    }
  }

  /**
   * Get active session ID
   */
  getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  /**
   * Update session state
   */
  updateState(sessionId: string, state: AgentState): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.state = state;
      session.lastActivityAt = new Date();
    }
  }

  /**
   * Update session agent details
   */
  updateAgentDetails(sessionId: string, agentDetails: AgentDetails): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.agentDetails = agentDetails;
      session.lastActivityAt = new Date();
    }
  }

  /**
   * Record that this session lost its dedicated transport. The identity stays
   * addressable — Runtime still owns the session — so callers can be told the
   * condition is recoverable instead of being told the session is gone.
   */
  markTransportReleased(sessionId: string, release: TransportRelease): void {
    const session = this.sessions.get(sessionId);
    if (session) session.transportRelease = release;
  }

  /**
   * Record that this session has a dedicated transport again. Nothing else
   * clears the release, so without this a recovered session keeps reporting the
   * eviction it has already recovered from — with the timestamp and reason of
   * an event that no longer describes it.
   */
  markTransportAttached(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      delete session.transportRelease;
      session.lastActivityAt = new Date();
    }
  }

  /**
   * Touch session (update last activity)
   */
  touchSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivityAt = new Date();
    }
  }

  /**
   * Delete a session
   */
  deleteSession(sessionId: string): boolean {
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = null;
    }
    return this.sessions.delete(sessionId);
  }

  /**
   * Get all sessions
   */
  getAllSessions(): DebugSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Clear all sessions
   */
  clear(): void {
    this.sessions.clear();
    this.activeSessionId = null;
  }

  /**
   * Get session count
   */
  size(): number {
    return this.sessions.size;
  }

  /**
   * Check if session exists
   */
  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /**
   * Get decision log entries from session state
   */
  getDecisionLog(sessionId: string): DecisionLogEntry[] {
    const session = this.sessions.get(sessionId);
    return session?.state?.decisionLog ?? [];
  }

  private isExpired(session: DebugSession): boolean {
    return session.lastActivityAt.getTime() <= Date.now() - this.ttlMs;
  }

  private pruneExpired(): void {
    for (const [sessionId, session] of this.sessions) {
      if (this.isExpired(session)) this.deleteSession(sessionId);
    }
  }

  /**
   * Evict by last activity rather than insertion order so a long-running
   * session that is still being used is never dropped ahead of an idle one.
   */
  private evictLeastRecentlyActive(): boolean {
    let oldestId: string | undefined;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [sessionId, session] of this.sessions) {
      const activeAt = session.lastActivityAt.getTime();
      if (activeAt < oldestAt) {
        oldestAt = activeAt;
        oldestId = sessionId;
      }
    }
    if (oldestId === undefined) return false;
    this.deleteSession(oldestId);
    return true;
  }
}
