/** A reading without the Daikin cloud is saved this often, like the cloud's own readings. */
export const NO_CLOUD_ROW_MS = 3 * 60_000;

/** What the next history row holds: everything, only what the thermostat itself says, or only the lost connections. */
export type RowKind = 'full' | 'local' | 'none';

export interface RowPlan {
  kind: RowKind;
  /** Local connection held since the last row; undefined when there is none set up. */
  lc: 0 | 1 | undefined;
  /** Daikin cloud answered since the last row; undefined before its first answer. */
  cc: 0 | 1 | undefined;
}

export interface ConnState {
  localOk: boolean;
  cloudOk: boolean;
  extrasUpdatedAt?: number;
}

/**
 * Decides when a history row is saved and what it says about the two connections. Normally one row per cloud reading.
 * While the cloud does not answer, a row about every 3 minutes with the thermostat's own values, so a cloud outage
 * shows as an outage and not as a hole. Short drops between two rows count for the next row.
 */
export class ConnLog {
  private localSeen = false;
  private localLost = false;
  private cloudSeen = false;
  private cloudLost = false;
  /** A row without the cloud already recorded this outage. */
  private covered = false;
  private lastSample = 0;
  private lastRow = 0;

  /** The row to save for this update, or undefined when it is not time for one. */
  next(s: ConnState, now: number): RowPlan | undefined {
    if (s.localOk) this.localSeen = true;
    else if (this.localSeen) this.localLost = true;
    if (s.cloudOk) this.cloudSeen = true;
    const lc = this.localSeen ? (this.localLost ? 0 : 1) : undefined;
    if (s.cloudOk && s.extrasUpdatedAt && s.extrasUpdatedAt !== this.lastSample) {
      this.lastSample = s.extrasUpdatedAt;
      return { kind: 'full', lc, cc: this.cloudLost ? 0 : 1 };
    }
    if (!this.cloudSeen || s.cloudOk) return undefined;
    if (now - this.lastRow >= NO_CLOUD_ROW_MS) return { kind: s.localOk ? 'local' : 'none', lc, cc: 0 };
    if (!this.covered) this.cloudLost = true;
    return undefined;
  }

  /** The row from `next` was written. */
  saved(plan: RowPlan, s: ConnState, now: number): void {
    this.lastRow = now;
    this.localLost = !s.localOk && this.localSeen;
    this.cloudLost = false;
    this.covered = plan.kind !== 'full';
  }
}
