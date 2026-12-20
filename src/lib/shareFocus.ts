/**
 * Which tile is enlarged? — pure logic (no React, no timers) so it can be tested on its own.
 *
 * A screen somebody else shares is enlarged by itself. Whoever makes it small again keeps it small until that share
 * ends. When the share is over, the view goes back to what it was before.
 */

/** Somebody who is here without a screen for this long has ended the share (while reconnecting it is a moment only). */
const SHARE_OVER_MS = 10000;

export type Room = {
  /** Participants whose shared screen is on. */
  screens: string[];
  /** The id of my own shared screen while it is on. It is never enlarged by itself. */
  own: string | null;
  /** Everyone who is here (without me). */
  people: string[];
};

export class ShareFocus {
  /** Screens the viewer made small, and since when that person has been here without one (null = not so). */
  private small = new Map<string, number | null>();
  /** Screens that are on, in the order they were started. */
  private order: string[] = [];
  /** The enlarged tile that shows a shared screen right now. */
  private watching: string | null = null;
  /** What was enlarged before a screen took over the view. */
  private before: string | null = null;

  /** The viewer enlarged `next`, or made the view small again (null), by hand. */
  byHand(next: string | null, room: Room): void {
    this.before = null;
    if (next !== null && (next === room.own || room.screens.includes(next))) {
      this.small.delete(next);
      this.watching = next;
      return;
    }
    this.watching = null;
    for (const id of room.screens) this.small.set(id, null);
  }

  /** That participant said the share is off: their next one is a new one. */
  ended(id: string): void {
    this.small.delete(id);
  }

  /** What should be enlarged now? */
  next(current: string | null, room: Room, now: number): string | null {
    const { screens, own, people } = room;
    this.order = [...this.order.filter((id) => screens.includes(id)), ...screens.filter((id) => !this.order.includes(id))];
    for (const [id, since] of Array.from(this.small)) {
      if (since !== null && now - since > SHARE_OVER_MS) this.small.delete(id);
      // Somebody who is not here at all is reconnecting: it may well be the same share when they are back.
      else if (screens.includes(id) || !people.includes(id)) this.small.set(id, null);
      else this.small.set(id, since ?? now);
    }

    if (current !== null && (current === own || screens.includes(current))) {
      // Somebody whose tile was enlarged already started sharing: afterwards their tile stays enlarged.
      if (this.watching === null && current !== own) this.before = current;
      this.watching = current;
      return current;
    }

    const over = this.watching !== null;
    const latest = this.order.filter((id) => !this.small.has(id)).pop();
    if (latest !== undefined) {
      if (!over) this.before = current;
      this.watching = latest;
      return latest;
    }
    if (!over) return current;
    const back = this.before;
    this.watching = null;
    this.before = null;
    return back;
  }
}
