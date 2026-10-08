/**
 * Ring Buffer for Trace Events
 *
 * Stores trace events in a fixed-size circular buffer.
 * Oldest events are evicted when the buffer is full.
 */

import type { TraceEventWithId, TraceSearchFilter, TraceEventType } from '../types.js';
import { isTraceWarningEvent, resolveTraceFailureEvent } from './trace-error-signal.js';

export interface EventBufferRetention {
  maxSize: number;
  retainedCount: number;
  evictedCount: number;
  isTruncated: boolean;
}

export class EventBuffer {
  private buffer: TraceEventWithId[] = [];
  private maxSize: number;
  private evictedCount = 0;

  constructor(maxSize = 1000) {
    const normalizedMaxSize = Number.isFinite(maxSize) ? Math.trunc(maxSize) : 1000;
    this.maxSize = Math.max(1, normalizedMaxSize);
  }

  /**
   * Add an event to the buffer
   */
  push(event: TraceEventWithId): void {
    if (this.buffer.length >= this.maxSize) {
      this.buffer.shift(); // Remove oldest
      this.evictedCount += 1;
    }
    this.buffer.push(event);
  }

  /**
   * Get all events
   */
  getAll(): TraceEventWithId[] {
    return [...this.buffer];
  }

  /**
   * Get recent events with optional limit
   */
  getRecent(limit?: number, types?: TraceEventType[]): TraceEventWithId[] {
    let events = [...this.buffer];

    // Filter by types if specified
    if (types && types.length > 0) {
      events = events.filter((e) => types.includes(e.type));
    }

    // Return most recent first
    events.reverse();

    // Apply limit
    if (limit && limit > 0) {
      events = events.slice(0, limit);
    }

    return events;
  }

  /**
   * Get events by session ID
   */
  getBySession(sessionId: string): TraceEventWithId[] {
    return this.buffer.filter((e) => e.sessionId === sessionId);
  }

  /**
   * Search events with filters
   */
  search(filter: TraceSearchFilter): TraceEventWithId[] {
    let events = [...this.buffer];

    // Filter by types
    if (filter.types && filter.types.length > 0) {
      events = events.filter((e) => filter.types!.includes(e.type));
    }

    // Filter by agent name
    if (filter.agentName) {
      events = events.filter((e) => e.agentName === filter.agentName);
    }

    // Filter by time range
    if (filter.startTime) {
      events = events.filter((e) => new Date(e.timestamp) >= filter.startTime!);
    }
    if (filter.endTime) {
      events = events.filter((e) => new Date(e.timestamp) <= filter.endTime!);
    }

    // Filter by text search in data
    if (filter.text) {
      const searchText = filter.text.toLowerCase();
      events = events.filter((e) => {
        const dataStr = JSON.stringify(e.data).toLowerCase();
        return dataStr.includes(searchText);
      });
    }

    // Filter by error presence. ABLP-5772: an event's stored `isFailure`
    // (FR-13) wins over the live rule.
    if (filter.hasError !== undefined) {
      if (filter.hasError) {
        events = events.filter((e) => resolveTraceFailureEvent(e));
      } else {
        events = events.filter((e) => !resolveTraceFailureEvent(e));
      }
    }

    // Search has the same newest-first ordering as getRecent so offset is
    // stable across filtered and unfiltered reads.
    return events.reverse();
  }

  /**
   * Get errors and warnings
   */
  getErrors(): TraceEventWithId[] {
    // ABLP-5737: errors use the event store's rule (errorCode, errorMessage,
    // top-level has_error, ...); escalations and warnings stay listed as before.
    // ABLP-5747: handled conditions and superseded LLM attempts are not errors.
    // ABLP-5772: the platform failure rule decides, preferring a stored
    // `isFailure`; escalations stay listed.
    return this.buffer.filter(
      (e) => resolveTraceFailureEvent(e) || e.type === 'escalation' || isTraceWarningEvent(e),
    );
  }

  /**
   * Get events by span ID
   */
  getBySpan(spanId: string): TraceEventWithId[] {
    return this.buffer.filter((e) => e.spanId === spanId || e.parentSpanId === spanId);
  }

  /**
   * Get event by ID
   */
  getById(id: string): TraceEventWithId | undefined {
    return this.buffer.find((e) => e.id === id);
  }

  /**
   * Clear all events
   */
  clear(): void {
    this.buffer = [];
    this.evictedCount = 0;
  }

  /**
   * Get buffer size
   */
  size(): number {
    return this.buffer.length;
  }

  getRetention(): EventBufferRetention {
    return {
      maxSize: this.maxSize,
      retainedCount: this.buffer.length,
      evictedCount: this.evictedCount,
      isTruncated: this.evictedCount > 0,
    };
  }
}
