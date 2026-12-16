/** Classic token bucket: `rate` tokens per second, up to `burst`. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private readonly rate: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.last = now;
  }
  take(now: number, cost = 1): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

export type LimitKind = "move" | "action" | "request" | "chat";

const LIMITS: Record<LimitKind, [rate: number, burst: number]> = {
  move: [25, 35],
  action: [8, 12],
  request: [10, 20],
  chat: [1, 3],
};

export class SessionLimiter {
  private readonly buckets: Record<LimitKind, TokenBucket>;
  constructor(now: number) {
    this.buckets = {
      move: new TokenBucket(...LIMITS.move, now),
      action: new TokenBucket(...LIMITS.action, now),
      request: new TokenBucket(...LIMITS.request, now),
      chat: new TokenBucket(...LIMITS.chat, now),
    };
  }
  allow(kind: LimitKind, now: number) {
    return this.buckets[kind].take(now);
  }
}
