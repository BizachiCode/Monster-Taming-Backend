export type ViolationKind =
  "speed" | "teleport" | "wall" | "bounds" | "rate" | "invalid" | "range" | "cooldown" | "fly";

export interface ViolationThresholds {
  /** Points lost per second (honest jitter fades out). */
  decayPerSecond: number;
  /** Score that writes an audit report. */
  report: number;
  /** Score that disconnects the player. */
  kick: number;
}

export const DEFAULT_THRESHOLDS: ViolationThresholds = { decayPerSecond: 0.5, report: 15, kick: 40 };

export type ViolationOutcome = "none" | "report" | "kick";

/**
 * Accumulates suspicion points per player. Single events never ban anyone:
 * latency produces occasional small violations, cheats produce a steady stream.
 */
export class ViolationTracker {
  private score = 0;
  private last: number;
  private reportedAt = -Infinity;
  readonly counts: Partial<Record<ViolationKind, number>> = {};

  constructor(
    now: number,
    private readonly t: ViolationThresholds = DEFAULT_THRESHOLDS,
  ) {
    this.last = now;
  }

  get current() {
    return this.score;
  }

  add(kind: ViolationKind, points: number, now: number): ViolationOutcome {
    this.score = Math.max(0, this.score - ((now - this.last) / 1000) * this.t.decayPerSecond);
    this.last = now;
    this.score += Math.max(0, points);
    this.counts[kind] = (this.counts[kind] ?? 0) + 1;
    if (this.score >= this.t.kick) return "kick";
    if (this.score >= this.t.report && now - this.reportedAt > 60_000) {
      this.reportedAt = now;
      return "report";
    }
    return "none";
  }
}
