import type { CircuitElement } from "../element";
import { type Point, pointKey } from "../geometry";

/** A pin as wiring sees it: where it is and which part's pin it is. */
export type WiredPin = { id: number; at: Point };

/** What a wire ends on: a pin's id, or a junction by its point's key. */
export type WireEnd =
  | { kind: "pin"; id: number }
  | { kind: "junction"; key: string };

/** A wire as Multisim draws it: one line with corners, between two pins or junctions. */
export type RoutedWire = {
  points: readonly Point[];
  from: WireEnd;
  to: WireEnd;
};

/** Everything that meets at one point. */
type Meeting = { at: Point; pins: WiredPin[]; wires: CircuitElement[] };

/** The end of `wire` that is not at `key`. */
function farEnd(wire: CircuitElement, key: string) {
  return pointKey(wire.start) === key ? wire.end : wire.start;
}

/**
 * Turns the circuit's wire elements into Multisim's wires. Multisim joins one wire to a
 * pin and everything else through junctions, so wires that only turn a corner become one
 * line, pins that touch get a wire of no length, and three or more things that meet get a
 * junction.
 */
export function routeWires(
  wires: readonly CircuitElement[],
  pins: readonly WiredPin[],
) {
  const meetings = new Map<string, Meeting>();

  const meetingAt = (at: Point) => {
    const key = pointKey(at);
    const meeting = meetings.get(key) ?? { at, pins: [], wires: [] };

    meetings.set(key, meeting);

    return meeting;
  };

  for (const pin of pins) {
    meetingAt(pin.at).pins.push(pin);
  }

  for (const wire of wires) {
    if (pointKey(wire.start) !== pointKey(wire.end)) {
      meetingAt(wire.start).wires.push(wire);
      meetingAt(wire.end).wires.push(wire);
    }
  }

  const routed: RoutedWire[] = [];
  const junctions = new Map<string, Point>();
  const ends = new Map<string, WireEnd>();

  // Settle what each point is: a corner has no end, the rest a pin or a junction.
  for (const [key, meeting] of meetings) {
    const [first, second] = meeting.pins;
    const count = meeting.pins.length + meeting.wires.length;

    if (!first && meeting.wires.length === 2) {
      continue;
    }

    if (first && count <= 2) {
      const end: WireEnd = { kind: "pin", id: first.id };

      ends.set(key, end);

      if (second) {
        routed.push({
          points: [meeting.at, meeting.at],
          from: end,
          to: { kind: "pin", id: second.id },
        });
      }

      continue;
    }

    const junction: WireEnd = { kind: "junction", key };

    ends.set(key, junction);
    junctions.set(key, meeting.at);

    for (const pin of meeting.pins) {
      routed.push({
        points: [meeting.at, meeting.at],
        from: { kind: "pin", id: pin.id },
        to: junction,
      });
    }
  }

  // Follow each wire from an end, through its corners, to the next end. Loops of wire
  // with nothing on them are never reached, and carry nothing.
  const used = new Set<CircuitElement>();

  for (const [key, from] of ends) {
    for (const first of meetings.get(key)?.wires ?? []) {
      if (used.has(first)) {
        continue;
      }

      const points = [meetings.get(key)?.at ?? first.start];
      let wire: CircuitElement | undefined = first;
      let at = key;

      while (wire) {
        used.add(wire);

        const next = farEnd(wire, at);

        points.push(next);
        at = pointKey(next);
        wire = ends.has(at)
          ? undefined
          : meetings.get(at)?.wires.find((other) => !used.has(other));
      }

      const to = ends.get(at);

      if (to) {
        routed.push({ points, from, to });
      }
    }
  }

  return { wires: routed, junctions };
}
