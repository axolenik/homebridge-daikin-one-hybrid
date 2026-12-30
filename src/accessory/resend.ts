import type { Characteristic, CharacteristicValue } from 'homebridge';

/**
 * Values that a HomeKit controller may hold wrong, and their correction.
 *
 * A read that is refused ("No Response": no reading yet after a start, or the connection is lost) is answered in
 * the accessory list with HomeKit's default value: 0 degrees, 0 %, Off. When the real value then arrives and is the
 * one already stored here, nothing is sent, because a value that did not change is not announced. The controller
 * would keep the default until the value next changes ("Turning on..." for hours, a thermostat shown as Off).
 *
 * So every refused read is noted, and as soon as that value can be read again it is announced once, changed or not.
 */
export class Resend {
  private readonly pending = new Map<Characteristic, () => CharacteristicValue | null | undefined>();

  /** A read handler that notes its characteristic when it refuses. */
  guard<T extends CharacteristicValue | null | undefined>(c: Characteristic, read: () => T): () => T {
    // Handlers are bound again when a thermostat is set up: a value noted under the earlier handler is from now
    // on judged by this one (the earlier one would hand out the saved value before there is a reading).
    if (this.pending.has(c)) this.pending.set(c, read);
    return () => {
      try {
        return read();
      } catch (e) {
        this.pending.set(c, read);
        throw e;
      }
    };
  }

  /** After the values were brought up to date: announce each noted one that answers again. */
  flush(): void {
    for (const [c, read] of this.pending) {
      let v: CharacteristicValue | null | undefined;
      try {
        v = read();
      } catch {
        continue; // still refused: it stays noted
      }
      this.pending.delete(c);
      if (v === null || v === undefined) continue;
      try {
        c.sendEventNotification(v);
      } catch {
        // a value HomeKit does not take for this characteristic: the next change announces it
      }
    }
  }
}

/** One for the whole plugin: the waiting phase after a start and the accessories that follow it share the notes. */
export const resend = new Resend();
