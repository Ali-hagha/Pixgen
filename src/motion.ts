import { flattenFrame, frameCount, getDoc, tagSequence } from "./doc.js";
import type { CanvasState } from "./types.js";

/**
 * Hints about how frames follow each other: things that often look wrong in motion but are sometimes meant. Like the
 * lint hints for single images, each check stays quiet unless one frame stands out from the rest, because most
 * animations change a lot on purpose.
 */

/** Below this many changed pixels, a jump back to the first frame is too small to notice. */
const MIN_SEAM = 12;
/** The jump back to the start must be this many times the biggest step between other frames. */
const SEAM_RATIO = 1.6;
/** Ground that moves further than this is a jump or a fall, not a slip. */
const MAX_SLIP = 2;
/** A colour or shape smaller than this many pixels is a detail that may well come and go (a blink, a glint). */
const MIN_PART = 10;

/** One animation to check: its name, its frames in play order, and whether the last frame is followed by the first. */
interface Loop {
  name: string;
  frames: number[];
  forward: boolean;
}

/** Hints for each tag, or for all the frames when there are no tags. */
export function motionHints(c: CanvasState, only?: { tag?: string }): string[] {
  const { tags } = getDoc(c);
  const loops: Loop[] = tags
    .filter((t) => only?.tag === undefined || t.name === only.tag)
    .map((t) => ({
      name: `${t.name}: `,
      frames: tagSequence(t.from, t.to, t.direction),
      forward: t.direction !== "pingpong",
    }));
  if (tags.length === 0) {
    loops.push({ name: "", frames: Array.from({ length: frameCount(c) }, (_, i) => i), forward: true });
  }
  return loops.flatMap((loop) => checkLoop(c, loop).map((hint) => loop.name + hint));
}

function checkLoop(c: CanvasState, { frames, forward }: Loop): string[] {
  if (frames.length < 2) return [];
  const grids = new Map([...new Set(frames)].map((f) => [f, flattenFrame(c, f)]));
  return [
    ...sameFrames(frames, grids, forward),
    ...seam(frames, grids, forward),
    ...ground(grids),
    ...outliers(c, grids),
  ];
}

type Grids = Map<number, number[][]>;

function changed(a: number[][], b: number[][]): number {
  let n = 0;
  for (let y = 0; y < a.length; y++) for (let x = 0; x < a[y]!.length; x++) if (a[y]![x] !== b[y]![x]) n++;
  return n;
}

function sameFrames(frames: number[], grids: Grids, forward: boolean): string[] {
  const out: string[] = [];
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1]!, frames[i]!];
    if (a !== b && changed(grids.get(a)!, grids.get(b)!) === 0) {
      out.push(`Frames ${a} and ${b} are identical. Was one left undrawn? For a pause, use a longer durationMs.`);
    }
  }
  const [first, last] = [frames[0]!, frames.at(-1)!];
  if (forward && frames.length > 2 && changed(grids.get(first)!, grids.get(last)!) === 0) {
    out.push(`The last frame (${last}) is the same as the first (${first}), so a loop stops for a moment there.`);
  }
  return out;
}

/** Whether going from the last frame back to the first is a far bigger change than any other step. */
function seam(frames: number[], grids: Grids, forward: boolean): string[] {
  if (!forward || frames.length < 3) return [];
  const steps = frames.slice(1).map((f, i) => changed(grids.get(frames[i]!)!, grids.get(f)!));
  const back = changed(grids.get(frames.at(-1)!)!, grids.get(frames[0]!)!);
  const most = Math.max(...steps);
  if (back < MIN_SEAM || back <= most * SEAM_RATIO) return [];
  return [
    `Going from the last frame (${frames.at(-1)}) back to the first (${frames[0]}) changes ${back} pixels, against ${most} at most between other frames. If it loops, it will jump there.`,
  ];
}

/** Frames whose lowest pixel is a little off the row most frames stand on. */
function ground(grids: Grids): string[] {
  const lowest = [...grids].flatMap(([frame, g]) => {
    const row = g.map((r) => r.some((v) => v !== 0)).lastIndexOf(true);
    return row < 0 ? [] : [{ frame, row }];
  });
  if (lowest.length < 2) return [];
  const rows = lowest.map((l) => l.row);
  const count = (row: number) => rows.filter((r) => r === row).length;
  // The row most frames stand on; the lower one when two are as common
  const usual = [...new Set(rows)].sort((a, b) => count(b) - count(a) || b - a)[0]!;
  const off = lowest.filter((l) => l.row !== usual);
  if (off.length === 0 || Math.max(...rows) - Math.min(...rows) > MAX_SLIP || count(usual) * 2 < rows.length) return [];
  const list = off.map((l) => `${l.frame} (y=${l.row})`).join(", ");
  return [
    `The lowest pixel is at y=${usual} in most frames, but not in frame ${list}. Feet that stand on the ground should stay on one row.`,
  ];
}

/** One frame in which a colour, or the whole shape, has a very different size from the frames that agree. */
function outliers(c: CanvasState, grids: Grids): string[] {
  if (grids.size < 4) return [];
  const counts = [...grids].map(([frame, g]) => {
    const byColor = new Map<number, number>();
    for (const row of g) for (const v of row) if (v !== 0) byColor.set(v, (byColor.get(v) ?? 0) + 1);
    return { frame, byColor, all: [...byColor.values()].reduce((a, b) => a + b, 0) };
  });
  const odd = (sizes: number[], tolerance: number, minimum: number): { i: number; usual: number } | undefined => {
    const usual = [...sizes].sort((a, b) => a - b)[Math.floor(sizes.length / 2)]!;
    const off = sizes.flatMap((n, i) => (Math.abs(n - usual) > usual * tolerance ? [i] : []));
    // Everything else has to agree closely, or change is simply part of the animation
    const steady = sizes.every((n, i) => off.includes(i) || Math.abs(n - usual) <= Math.max(1, usual * 0.2));
    // The first frame is where the others came from, so it is rarely the one that slipped
    return usual >= minimum && off.length === 1 && off[0] !== 0 && steady ? { i: off[0]!, usual } : undefined;
  };
  const out: string[] = [];
  const whole = odd(
    counts.map((f) => f.all),
    0.3,
    MIN_PART
  );
  if (whole) {
    const f = counts[whole.i]!;
    out.push(
      `Frame ${f.frame} has ${f.all} pixels drawn, against about ${whole.usual} in the others. Did a part go missing or change size?`
    );
  }
  const colors = new Set(counts.flatMap((f) => [...f.byColor.keys()]));
  for (const color of [...colors].sort((a, b) => a - b)) {
    const sizes = counts.map((f) => f.byColor.get(color) ?? 0);
    const one = odd(sizes, 0.6, MIN_PART);
    if (one) {
      out.push(
        `Colour ${color} (${c.palette[color]!.slice(0, 7)}) covers ${sizes[one.i]} pixels in frame ${counts[one.i]!.frame}, against about ${one.usual} in the others. Did a part change colour or size?`
      );
    }
  }
  return out.slice(0, 4);
}
