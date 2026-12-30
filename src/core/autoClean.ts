/**
 * One Clean "Auto": start Daikin's One Clean when indoor particles stay bad, stop it early once they are clean again.
 * Pure decision logic (no timers, no I/O) so it can be tested; the accessory feeds it readings and acts on the result.
 *
 * Particles, not the overall rating: One Clean pushes air through the filter, which catches particles (dust, smoke,
 * pollen) but does little for chemicals (VOCs).
 */

export interface AutoCleanSettings {
  /** Daikin particle level that counts as bad: 1 = moderate, 2 = high. */
  startLevel: number;
  /** Bad for this long (minutes, without a break) before starting. */
  startMinutes: number;
  /** Clean (level 0) for this long before stopping a cycle Auto started. */
  stopMinutes: number;
  /** Never stop a cycle earlier than this. */
  minRunMinutes: number;
  /** Stop a cycle Auto started after this long, clean or not. 180 is Daikin's own limit, so it means no limit of ours. */
  maxRunMinutes: number;
  /** Rest after a cycle ends before Auto may start another. */
  restHours: number;
  /** At most this many Auto cycles per calendar day. */
  maxPerDay: number;
}

export const AUTO_CLEAN_DEFAULTS: AutoCleanSettings = {
  startLevel: 1,
  startMinutes: 20,
  stopMinutes: 20,
  minRunMinutes: 30,
  maxRunMinutes: 60,
  restHours: 3,
  maxPerDay: 3,
};

/** What Auto remembers between readings (saved so a restart doesn't reset the limits). */
export interface AutoCleanState {
  armed: boolean; // Auto is on and watching the air (One Clean "on" in Auto mode)
  mode?: 'auto' | 'manual'; // the chosen mode, kept while One Clean is off (missing: auto)
  badSince?: number; // first reading of the current unbroken bad stretch
  cleanSince?: number; // first reading of the current unbroken clean stretch
  autoStartedAt?: number; // the running cycle was started by Auto at this time
  lastEndAt?: number; // the last cycle (any) ended at this time
  day?: string; // local date of `starts`
  starts: number; // Auto cycles started on `day`
  wasRunning?: boolean; // One Clean was running at the previous reading
}

export interface AutoCleanInput {
  now: number;
  particlesLevel?: number; // undefined: no reading (cloud down or no sensor)
  running: boolean; // One Clean is running right now (any cause)
}

export type AutoCleanAction = { do: 'start' | 'stop' | 'none'; why: string };

/** What a tap in Apple Home on One Clean should do. */
export interface OneCleanTapResult {
  mode: 'auto' | 'manual';
  armed: boolean;
  start: boolean;
  stop: boolean;
}

/**
 * One Clean as an air purifier: Active is on/off, TargetAirPurifierState is Auto/Manual.
 * Off keeps the mode, so on again returns to it: in Auto that means waiting (no run), in Manual a run now.
 * A tap carries one of the two values, or both when one request set them together.
 */
export function oneCleanTap(
  now: { mode: 'auto' | 'manual'; armed: boolean; running: boolean },
  tap: { active?: boolean; auto?: boolean },
): OneCleanTapResult {
  const r: OneCleanTapResult = { mode: now.mode, armed: now.armed, start: false, stop: false };
  if (tap.active !== undefined && tap.auto !== undefined) {
    // Both in one request (a scene, Siri): the end state that was asked for, whatever order they came in. "Off"
    // with a mode only stops and notes the mode; it never starts a run on the way.
    const mode = tap.auto ? 'auto' : 'manual';
    if (!tap.active) return { mode, armed: false, start: false, stop: now.running };
    return tap.auto
      ? { mode, armed: true, start: false, stop: false }
      : { ...r, mode, armed: false, start: !now.running };
  }
  if (tap.active !== undefined) {
    if (!tap.active) return { ...r, armed: false, stop: now.running };
    if (now.mode === 'auto') return { ...r, armed: true };
    return { ...r, armed: false, start: !now.running };
  }
  if (tap.auto) return { ...r, mode: 'auto', armed: true };
  // Manual chosen while One Clean was on (Auto watching): clean now.
  return { ...r, mode: 'manual', armed: false, start: now.armed && !now.running };
}

export function settingsFrom(s: Partial<AutoCleanSettings> | undefined): AutoCleanSettings {
  const d = AUTO_CLEAN_DEFAULTS;
  const n = (v: unknown, def: number, min: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : def;
  return {
    startLevel: n(s?.startLevel, d.startLevel, 1, 3),
    startMinutes: n(s?.startMinutes, d.startMinutes, 5, 240),
    stopMinutes: n(s?.stopMinutes, d.stopMinutes, 5, 240),
    minRunMinutes: n(s?.minRunMinutes, d.minRunMinutes, 10, 180),
    maxRunMinutes: n(s?.maxRunMinutes, d.maxRunMinutes, 30, 180),
    restHours: n(s?.restHours, d.restHours, 0, 24),
    maxPerDay: n(s?.maxPerDay, d.maxPerDay, 1, 8),
  };
}

const localDay = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};
const MIN = 60_000;

/** Update `st` with a new reading and say what to do. Mutates `st`. */
export function autoCleanStep(st: AutoCleanState, inp: AutoCleanInput, cfg: AutoCleanSettings): AutoCleanAction {
  const { now, particlesLevel: lvl, running } = inp;
  if (st.day !== localDay(now)) {
    st.day = localDay(now);
    st.starts = 0;
  }

  // Track cycle ends (Daikin stops by itself after its 3 hours, or someone turned it off).
  if (!running && st.wasRunning) st.lastEndAt = now;
  if (!running) st.autoStartedAt = undefined;
  st.wasRunning = running;

  if (lvl === undefined) {
    st.badSince = undefined;
    st.cleanSince = undefined;
    return { do: 'none', why: 'no particle reading' };
  }
  if (lvl >= cfg.startLevel) {
    st.badSince ??= now;
    st.cleanSince = undefined;
  } else if (lvl === 0) {
    st.cleanSince ??= now;
    st.badSince = undefined;
  } else {
    st.badSince = undefined;
    st.cleanSince = undefined;
  } // in between: neither bad nor clean

  if (!st.armed) return { do: 'none', why: 'Auto is off' };

  if (running) {
    if (st.autoStartedAt === undefined) return { do: 'none', why: 'started by hand: left to run' };
    if (now - st.autoStartedAt < cfg.minRunMinutes * MIN) return { do: 'none', why: 'minimum run' };
    if (st.cleanSince !== undefined && now - st.cleanSince >= cfg.stopMinutes * MIN) {
      return { do: 'stop', why: `particles clean for ${cfg.stopMinutes} min` };
    }
    const most = Math.max(cfg.minRunMinutes, cfg.maxRunMinutes);
    if (most < 180 && now - st.autoStartedAt >= most * MIN) return { do: 'stop', why: `ran its ${most} min maximum` };
    return { do: 'none', why: 'running' };
  }

  if (st.badSince === undefined || now - st.badSince < cfg.startMinutes * MIN) return { do: 'none', why: 'air fine' };
  if (st.lastEndAt !== undefined && now - st.lastEndAt < cfg.restHours * 60 * MIN)
    return { do: 'none', why: 'resting' };
  if (st.starts >= cfg.maxPerDay) return { do: 'none', why: 'daily limit reached' };
  return { do: 'start', why: `particles bad for ${cfg.startMinutes} min` };
}

/** Call after a start succeeded. */
export function markAutoStarted(st: AutoCleanState, now: number): void {
  st.autoStartedAt = now;
  st.starts += 1;
  st.badSince = undefined;
}

/**
 * The particle level Auto may act on. None while the sensor is calibrating: the Daikin app says its numbers are
 * not reliable then, so Auto waits as it does without a reading.
 */
export const particlesForAuto = (aq?: { particlesLevel?: number; calibrating?: boolean }): number | undefined =>
  aq?.calibrating ? undefined : aq?.particlesLevel;
