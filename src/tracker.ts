import { randomUUID } from "node:crypto";
import { calculateCost, detectProvider, priceNote, priceNotes } from "./pricing.js";
import type { ApiCall, Session, TrackerState, CostAlert } from "./types.js";

const alertText = (session: Session, alert: CostAlert): string =>
  `Session cost $${session.totalCost.toFixed(4)} exceeded $${alert.threshold} threshold`;

export class CostTracker {
  private state: TrackerState;

  constructor(alerts: CostAlert[] = []) {
    this.state = {
      sessions: [],
      currentSession: null,
      alerts,
      unpriced: Object.create(null), // see getCostByModel
      startedAt: new Date().toISOString(),
    };
  }

  startSession(id?: string): Session {
    const session: Session = {
      id: id ?? randomUUID().slice(0, 8),
      startedAt: new Date().toISOString(),
      calls: [],
      totalCost: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheTokens: 0,
    };
    this.state.currentSession = session;
    this.state.sessions.push(session);
    return session;
  }

  recordCall(params: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    /** The part of cacheWriteTokens that was written to the one-hour cache. */
    cacheWrite1hTokens?: number;
    durationMs?: number;
    endpoint?: string;
  }): ApiCall {
    if (!this.state.currentSession) {
      this.startSession();
    }
    const session = this.state.currentSession!;

    const costs = calculateCost(
      params.model,
      params.inputTokens,
      params.outputTokens,
      params.cacheReadTokens ?? 0,
      params.cacheWriteTokens ?? 0,
      params.cacheWrite1hTokens ?? 0,
    );

    const note = priceNote(params.model);
    const call: ApiCall = {
      id: randomUUID().slice(0, 8),
      timestamp: new Date().toISOString(),
      provider: detectProvider(params.model),
      model: params.model,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      cacheReadTokens: params.cacheReadTokens ?? 0,
      cacheWriteTokens: params.cacheWriteTokens ?? 0,
      ...costs,
      durationMs: params.durationMs ?? 0,
      endpoint: params.endpoint ?? "/v1/messages",
      sessionId: session.id,
      ...(note && { note }),
    };

    session.calls.push(call);
    session.totalCost += call.totalCost;
    session.totalInputTokens += call.inputTokens;
    session.totalOutputTokens += call.outputTokens;
    session.totalCacheTokens += call.cacheReadTokens + call.cacheWriteTokens;

    // Check alerts
    this.checkAlerts(session);

    return call;
  }

  /** A reply that the provider may charge for, but that carried no token count that can be read. */
  recordUnpriced(endpoint: string): void {
    this.state.unpriced[endpoint] = (this.state.unpriced[endpoint] ?? 0) + 1;
  }

  private passedAlerts(session: Session): CostAlert[] {
    // An alert at $0 is about the first cent, not about a session that has spent nothing.
    const cost = session.totalCost;
    return this.state.alerts.filter((a) => a.type === "session" && cost > 0 && cost >= a.threshold);
  }

  private checkAlerts(session: Session): void {
    for (const alert of this.passedAlerts(session)) {
      const action = alert.action === "pause" ? "PAUSING" : "WARNING";
      console.warn(`[agentmoney] ${action}: ${alertText(session, alert)}`);
    }
  }

  /**
   * What must stand beside the total on every screen and in every report, or the total looks safer than it is: alerts
   * that a session has passed, replies that were not priced, and models that are not in the rate table.
   */
  getWarnings(): string[] {
    const alerts = this.state.sessions.flatMap((s) => this.passedAlerts(s).map((a) => alertText(s, a)));
    const paths = Object.entries(this.state.unpriced).sort((a, b) => b[1] - a[1]);
    const count = paths.reduce((sum, [, n]) => sum + n, 0);
    const listed = paths.slice(0, 3).map(([path, n]) => `${path}: ${n}`);
    if (paths.length > 3) listed.push(`and ${paths.length - 3} more`);
    const unpriced =
      `${count === 1 ? "1 reply" : `${count} replies`} carried no token count that could be read, so what ` +
      `${count === 1 ? "it" : "they"} cost is not in this total (${listed.join(", ")}).`;
    const notes = Object.entries(priceNotes(Object.keys(this.getCostByModel()))).map(
      ([model, note]) => `${model.length > 40 ? `${model.slice(0, 37)}...` : model}: ${note}`,
    );
    return [...alerts, ...(count > 0 ? [unpriced] : []), ...notes];
  }

  getCurrentSession(): Session | null {
    return this.state.currentSession;
  }

  getAllSessions(): Session[] {
    return this.state.sessions;
  }

  getTotalCost(): number {
    return this.state.sessions.reduce((sum, s) => sum + s.totalCost, 0);
  }

  getTotalCalls(): number {
    return this.state.sessions.reduce((sum, s) => sum + s.calls.length, 0);
  }

  getCostByModel(): Record<
    string,
    { calls: number; cost: number; tokens: number }
  > {
    // No prototype: the names come from the provider, and "constructor" or "__proto__" is already there on a plain {}.
    const result: Record<
      string,
      { calls: number; cost: number; tokens: number }
    > = Object.create(null);
    for (const session of this.state.sessions) {
      for (const call of session.calls) {
        if (!result[call.model]) {
          result[call.model] = { calls: 0, cost: 0, tokens: 0 };
        }
        result[call.model].calls += 1;
        result[call.model].cost += call.totalCost;
        result[call.model].tokens += call.inputTokens + call.outputTokens;
      }
    }
    return result;
  }

  getCostByProvider(): Record<string, { calls: number; cost: number }> {
    const result: Record<string, { calls: number; cost: number }> = {};
    for (const session of this.state.sessions) {
      for (const call of session.calls) {
        if (!result[call.provider]) {
          result[call.provider] = { calls: 0, cost: 0 };
        }
        result[call.provider].calls += 1;
        result[call.provider].cost += call.totalCost;
      }
    }
    return result;
  }

  getRunningCostPerMinute(): number {
    const session = this.state.currentSession;
    if (!session || session.calls.length === 0) return 0;

    const startTime = new Date(session.startedAt).getTime();
    const elapsed = (Date.now() - startTime) / 60_000; // minutes
    if (elapsed < 0.1) return 0;

    return session.totalCost / elapsed;
  }

  toJSON(): TrackerState {
    return structuredClone(this.state);
  }
}
