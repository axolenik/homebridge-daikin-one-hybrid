/** While somebody watches a page, Daikin's server is read this often instead of every 3 minutes. */
export const FAST_MS = 30_000;
/** At most this many extra readings a day: as many as Daikin's own app makes in one hour. */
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
    if (now < this.pausedUntil || this.used >= FAST_PER_DAY) return false;
    this.used++;
    return true;
  }

  pause(now = Date.now()): void {
    this.pausedUntil = now + FAST_PAUSE_MS;
  }
}
