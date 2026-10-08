import { WebSocketClient } from './websocket-client.js';
import type { TransportRelease, TransportReleaseReason } from '../types.js';

/** Runtime's close code for "another client took ownership of this session". */
const RUNTIME_SUPERSEDE_CLOSE_CODE = 4000;

const DEFAULT_MAX_SESSION_CONNECTIONS = 32;
const DEFAULT_SESSION_CONNECTION_IDLE_TTL_MS = 30 * 60 * 1_000;
const DEFAULT_SESSION_CONNECTION_SWEEP_INTERVAL_MS = 60 * 1_000;

export interface SessionConnectionProvider {
  createForLoad(): Promise<WebSocketClient>;
  register(sessionId: string, client: WebSocketClient): void;
  get(sessionId: string): WebSocketClient | undefined;
  discard(client: WebSocketClient): void;
  clear(): void;
}

interface SessionConnectionRegistryOptions {
  maxConnections?: number;
  idleTtlMs?: number;
  sweepIntervalMs?: number;
  configureClient?: (client: WebSocketClient) => void;
  onEvict?: (sessionId: string, release: TransportRelease) => void;
  createClient?: () => WebSocketClient;
}

/**
 * Owns the dedicated Runtime WebSocket used by each MCP-created debug session.
 * Runtime intentionally binds one debug session to one transport, so sharing the
 * control socket would make every new load supersede the previous session.
 */
export class SessionConnectionRegistry implements SessionConnectionProvider {
  private readonly sessions = new Map<
    string,
    { client: WebSocketClient; lastAccessedAt: number }
  >();
  private readonly pending = new Set<WebSocketClient>();
  private readonly maxConnections: number;
  private readonly idleTtlMs: number;
  private readonly sweepIntervalMs: number;
  private readonly configureClient?: (client: WebSocketClient) => void;
  private readonly onEvict?: (sessionId: string, release: TransportRelease) => void;
  private readonly createClient: () => WebSocketClient;
  private sweepTimer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly controlClient: WebSocketClient,
    options: SessionConnectionRegistryOptions = {},
  ) {
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_SESSION_CONNECTIONS;
    if (!Number.isInteger(this.maxConnections) || this.maxConnections < 1) {
      throw new Error('maxConnections must be a positive integer.');
    }
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_SESSION_CONNECTION_IDLE_TTL_MS;
    this.sweepIntervalMs = options.sweepIntervalMs ?? DEFAULT_SESSION_CONNECTION_SWEEP_INTERVAL_MS;
    if (!Number.isInteger(this.idleTtlMs) || this.idleTtlMs < 1) {
      throw new Error('idleTtlMs must be a positive integer.');
    }
    if (!Number.isInteger(this.sweepIntervalMs) || this.sweepIntervalMs < 1) {
      throw new Error('sweepIntervalMs must be a positive integer.');
    }
    this.configureClient = options.configureClient;
    this.onEvict = options.onEvict;
    this.createClient = options.createClient ?? (() => new WebSocketClient({ reconnect: false }));
  }

  async createForLoad(): Promise<WebSocketClient> {
    if (!this.controlClient.isConnected()) {
      throw new Error('Control WebSocket is not connected.');
    }

    this.pruneExpired();
    const retainedAndPending = this.sessions.size + this.pending.size;
    const isSingleAtomicReplacement =
      this.sessions.size === this.maxConnections && this.pending.size === 0;
    if (retainedAndPending >= this.maxConnections && !isSingleAtomicReplacement) {
      throw new Error('Debug session connection capacity is currently exhausted.');
    }

    const authToken = this.controlClient.getAuthToken();
    if (!authToken?.trim()) {
      throw new Error('Control WebSocket has no authenticated session token.');
    }

    const client = this.createClient();
    client.setUrl(this.controlClient.getUrl());
    client.setAuthToken(authToken);
    this.configureClient?.(client);
    this.pending.add(client);
    this.ensureSweepTimer();

    try {
      await client.connect();
      return client;
    } catch (error) {
      this.pending.delete(client);
      client.disconnect();
      this.stopSweepTimerIfIdle();
      throw error;
    }
  }

  register(sessionId: string, client: WebSocketClient): void {
    this.pending.delete(client);
    const previous = this.sessions.get(sessionId);
    if (previous && previous.client !== client) {
      previous.client.disconnect();
    }
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, { client, lastAccessedAt: Date.now() });
    while (this.sessions.size + this.pending.size > this.maxConnections) {
      this.evictOldest();
    }
    this.ensureSweepTimer();
  }

  get(sessionId: string): WebSocketClient | undefined {
    this.pruneExpired();
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    if (!entry.client.isConnected()) {
      this.removeSession(sessionId, entry.client, 'disconnected');
      return undefined;
    }

    // Refresh insertion order so bounded eviction is least-recently-used.
    this.sessions.delete(sessionId);
    entry.lastAccessedAt = Date.now();
    this.sessions.set(sessionId, entry);
    return entry.client;
  }

  discard(client: WebSocketClient): void {
    this.pending.delete(client);
    for (const [sessionId, registered] of this.sessions) {
      if (registered.client === client) {
        this.removeSession(sessionId, client, 'discarded');
        return;
      }
    }
    client.disconnect();
    this.stopSweepTimerIfIdle();
  }

  clear(): void {
    const clients = new Set<WebSocketClient>(this.pending);
    const sessionIds = [...this.sessions.keys()];
    const owners = new Map<string, WebSocketClient>();
    for (const [sessionId, entry] of this.sessions) owners.set(sessionId, entry.client);
    for (const { client } of this.sessions.values()) clients.add(client);
    this.pending.clear();
    this.sessions.clear();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    const releases = new Map<string, TransportRelease>();
    for (const sessionId of sessionIds) {
      releases.set(sessionId, this.buildRelease(owners.get(sessionId), 'context_reset'));
    }
    for (const client of clients) client.disconnect();
    for (const sessionId of sessionIds) {
      this.onEvict?.(
        sessionId,
        releases.get(sessionId) ?? this.buildRelease(undefined, 'context_reset'),
      );
    }
  }

  private evictOldest(): void {
    const oldest = this.sessions.entries().next().value as
      | [string, { client: WebSocketClient; lastAccessedAt: number }]
      | undefined;
    if (oldest) this.removeSession(oldest[0], oldest[1].client, 'capacity');
  }

  private removeSession(
    sessionId: string,
    client: WebSocketClient,
    reason: TransportReleaseReason,
  ): void {
    if (this.sessions.get(sessionId)?.client !== client) return;
    this.sessions.delete(sessionId);
    // Read the close attribution before disconnecting: our own disconnect
    // records a locally-initiated close and would mask Runtime's reason.
    const release = this.buildRelease(client, reason);
    // One transport can serve two ids while a rebuilt session is being retired.
    // Disconnecting on the retired id would kill the live session's socket, and
    // it would only find out on its next lookup.
    const stillInUse = [...this.sessions.values()].some((entry) => entry.client === client);
    if (!stillInUse) client.disconnect();
    this.onEvict?.(sessionId, release);
    this.stopSweepTimerIfIdle();
  }

  private buildRelease(
    client: WebSocketClient | undefined,
    reason: TransportReleaseReason,
  ): TransportRelease {
    const close = client?.getLastClose?.();
    // A 4000 close Runtime sent is a handover, and without this the supersede
    // recorded by the session_replaced notice is overwritten by the generic
    // 'disconnected' of the very next lookup.
    //
    // Only the reasons that mean "we found a dead socket" may be corrected this
    // way. 'capacity', 'discarded' and 'context_reset' name something the
    // DEBUGGER did — evicting for room, throwing the transport away, switching
    // workspace — and reporting those as another client's takeover blames the
    // wrong actor for a teardown the caller triggered. The close attribution
    // still rides along in `close`, so no evidence is lost either way.
    // Only 'disconnected' means "the socket is dead and we want to know why".
    // 'idle_ttl' sweeps a socket that may still be perfectly alive, and the
    // other reasons name something the debugger itself did.
    const correctableReason = reason === 'disconnected';
    const supersededByRuntime =
      correctableReason &&
      close !== undefined &&
      !close.initiatedLocally &&
      close.code === RUNTIME_SUPERSEDE_CLOSE_CODE;
    return {
      at: new Date(),
      reason: supersededByRuntime ? 'superseded' : reason,
      ...(close ? { close } : {}),
    };
  }

  private pruneExpired(): void {
    const expiresBefore = Date.now() - this.idleTtlMs;
    for (const [sessionId, entry] of this.sessions) {
      if (entry.lastAccessedAt <= expiresBefore)
        this.removeSession(sessionId, entry.client, 'idle_ttl');
    }
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.pruneExpired(), this.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  private stopSweepTimerIfIdle(): void {
    if (this.sessions.size > 0 || this.pending.size > 0 || !this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }
}
