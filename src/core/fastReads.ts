/**
 * While somebody watches a page, Daikin's server is read this often instead of every 3 minutes: the rhythm of
 * Daikin's own app while it is open, and of the readings over the home network.
 */
export const FAST_MS = 10_000;
/** At most this many extra readings a day: as many as Daikin's own app makes in one hour (one hour of watching). */
export const FAST_PER_DAY = 360;
/** After Daikin refuses or fails a reading, only the normal readings for this long. */
export const FAST_PAUSE_MS = 60 * 60_000;

/** The allowance for extra readings. One for the whole account, however many thermostats and pages there are. */
export class FastReads {
  private day = '';
  private used = 0;
  private pausedUntil = 0;

  /** Takes one extra reading from today's allowance; false when there is none. */
  take(now = Date.now()): boolean {
    const day = new Date(now).toDateString();
    if (day !== this.day) {
      this.day = day;
      this.used = 0;
    }
    this.clock(now);
    if (now < this.pausedUntil || this.used >= FAST_PER_DAY) return false;
    this.used++;
    return true;
  }

  /** Would an extra reading be allowed now? Asks only; takes nothing from the allowance. */
  available(now = Date.now()): boolean {
    this.clock(now);
    const used = new Date(now).toDateString() === this.day ? this.used : 0;
    return now >= this.pausedUntil && used < FAST_PER_DAY;
  }

  /** A pause that would last longer than a pause can (the system clock was set back) is over. */
  private clock(now: number): void {
    if (this.pausedUntil - now > FAST_PAUSE_MS) this.pausedUntil = 0;
  }

  pause(now = Date.now()): void {
    this.pausedUntil = now + FAST_PAUSE_MS;
  }
}
