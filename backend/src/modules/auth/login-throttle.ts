/// A per-address brake on failed sign-ins.
///
/// The per-account lock stops one account being guessed; it does nothing
/// against one address trying many accounts. This keeps a short memory of
/// failures per address and refuses further attempts from it for a while.
/// It lives in memory on purpose: a restart forgets it, which only ever
/// helps a legitimate user, and the server is a single process.
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures = 20,
    private readonly windowMs = 5 * 60_000,
  ) {}

  private recent(key: string, now: number): number[] {
    const kept = (this.failures.get(key) ?? []).filter(
      (at) => now - at < this.windowMs,
    );
    if (kept.length === 0) this.failures.delete(key);
    else this.failures.set(key, kept);
    return kept;
  }

  isBlocked(key: string | undefined, now = Date.now()): boolean {
    if (!key) return false;
    return this.recent(key, now).length >= this.maxFailures;
  }

  recordFailure(key: string | undefined, now = Date.now()): void {
    if (!key) return;
    const kept = this.recent(key, now);
    kept.push(now);
    this.failures.set(key, kept);
    if (this.failures.size > 5000) {
      for (const k of this.failures.keys()) this.recent(k, now);
    }
  }

  clear(key: string | undefined): void {
    if (key) this.failures.delete(key);
  }
}
