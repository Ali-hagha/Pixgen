import { createHash } from "node:crypto";
import { z } from "zod";
import { LIGHTS, type Light } from "./ops/shape.js";
import { SYMBOLS } from "./sprite.js";
import type { CanvasState } from "./types.js";

/**
 * Recipes: the drawing steps behind a sprite, kept in <name>.recipe.json next to it so one step can be changed and the
 * rest redrawn. The sprite's pixels stay the truth. Each recipe holds a hash of the pixels it made, so art changed any
 * other way no longer matches its recipe and is never drawn over by replaying it.
 */

export const RECIPE_FORMAT = "pixgen-recipe";

/** A step as the caller gave it: names not looked up yet. */
export type RecipeStep = { op: string; id?: string } & Record<string, unknown>;

/** One draw call. */
export interface DrawCall {
  light?: Light;
  tile?: number;
  mask?: { rect?: [number, number, number, number]; colors?: Array<number | string> };
  steps: RecipeStep[];
}

/** The calls that made one frame of one layer. */
export interface CelRecipe {
  frame: number;
  layer: number;
  /** What was there before the first call, as in a sprite file; left out when it was empty. */
  base?: string[];
  /** celHash of the result. */
  hash: string;
  calls: DrawCall[];
}

export interface Recipe {
  format: typeof RECIPE_FORMAT;
  version: 1;
  cels: CelRecipe[];
}

const whole = z.number().int().min(0);
const recipeSchema = z.object({
  format: z.literal(RECIPE_FORMAT),
  version: z.literal(1),
  cels: z.array(
    z.object({
      frame: whole,
      layer: whole,
      base: z.array(z.string()).optional(),
      hash: z.string(),
      calls: z.array(
        z.object({
          light: z.enum(LIGHTS).optional(),
          tile: whole.optional(),
          mask: z
            .strictObject({
              rect: z.tuple([z.int(), z.int(), z.int(), z.int()]).optional(),
              colors: z.array(z.union([whole, z.string()])).optional(),
            })
            .optional(),
          // Checked against the full step schema when they are replayed
          steps: z.array(z.looseObject({ op: z.string(), id: z.string().optional() })),
        })
      ),
    })
  ),
});

/** Whether a file's text is a Pixgen recipe of any version, and so one Pixgen may replace. */
export function isRecipe(text: string): boolean {
  try {
    return (JSON.parse(text) as { format?: unknown } | null)?.format === RECIPE_FORMAT;
  } catch {
    return false;
  }
}

/** The recipe in a file's text; undefined when it can't be used. */
export function parseRecipe(text: string): Recipe | undefined {
  try {
    return recipeSchema.parse(JSON.parse(text)) as Recipe;
  } catch {
    return undefined;
  }
}

/** One step per line, so a change to a recipe is a readable diff. */
export function serializeRecipe(recipe: Recipe): string {
  const cels = recipe.cels.map(({ calls, ...cel }) => {
    const lines = calls.map(({ steps, ...call }) => {
      const head = JSON.stringify(call).slice(1, -1);
      return `      { ${head ? `${head}, ` : ""}"steps": [\n${steps.map((s) => `        ${JSON.stringify(s)}`).join(",\n")}\n      ] }`;
    });
    return `    { ${JSON.stringify(cel).slice(1, -1)}, "calls": [\n${lines.join(",\n")}\n    ] }`;
  });
  return `{\n  "format": "${RECIPE_FORMAT}",\n  "version": 1,\n  "cels": [\n${cels.join(",\n")}\n  ]\n}\n`;
}

/** Where a sprite's recipe is kept. */
export const recipePath = (sprite: string) => `${sprite.replace(/(\.pxdef)?\.json$/i, "")}.recipe.json`;

const toRows = (pixels: number[][]) => pixels.map((row) => row.map((i) => SYMBOLS[i]).join(""));

export function celHash(c: CanvasState): string {
  return createHash("sha256").update(toRows(c.pixels).join("\n")).digest("hex").slice(0, 16);
}

/** The art a recipe starts from, or undefined when it is empty. */
export function baseRows(c: CanvasState): string[] | undefined {
  return c.pixels.some((row) => row.some((v) => v !== 0)) ? toRows(c.pixels) : undefined;
}

/** A canvas like c holding a recipe's base; undefined when the base doesn't fit c's size or palette. */
export function baseCanvas(c: CanvasState, base?: string[]): CanvasState | undefined {
  const pixels = base
    ? base.map((row) => [...row].map((ch) => SYMBOLS.indexOf(ch)))
    : Array.from({ length: c.height }, () => Array<number>(c.width).fill(0));
  const fits =
    pixels.length === c.height &&
    pixels.every((row) => row.length === c.width && row.every((v) => v >= 0 && v < c.palette.length));
  return fits ? { ...c, pixels } : undefined;
}

export const countSteps = (calls: DrawCall[]) => calls.reduce((n, call) => n + call.steps.length, 0);

/** The recipe for one image of a sprite: its own, or one that made exactly the same pixels (a duplicated frame). */
export function findCel(recipe: Recipe | undefined, frame: number, layer: number, hash: string): CelRecipe | undefined {
  const matching = recipe?.cels.filter((cel) => cel.hash === hash) ?? [];
  return matching.find((cel) => cel.frame === frame && cel.layer === layer) ?? matching[0];
}

/** One change to steps drawn earlier. */
export interface RecipeEdit {
  /** A step's id, or "#n" for its number. */
  id: string;
  change?: Record<string, unknown>;
  move?: [number, number];
  remove?: boolean;
  /** Only in this frame, when drawing on several. */
  frame?: number;
}

/** A copy of the calls with the edits made. Step numbers mean the steps as they were before any of the edits. */
export function editCalls(
  calls: DrawCall[],
  edits: RecipeEdit[],
  check: (step: RecipeStep, label: string) => RecipeStep
): DrawCall[] {
  const next = structuredClone(calls);
  const all = next.flatMap((call) => call.steps.map((step, i) => ({ call, i, step: step as RecipeStep | undefined })));
  for (const edit of edits) {
    const found = all
      .map((at, i) => ({ at, label: `#${i + 1}` }))
      .filter(({ at, label }) => at.step && (at.step.id === edit.id || label === edit.id));
    if (found.length === 0) {
      const ids = [...new Set(all.flatMap(({ step }) => (step?.id ? [step.id] : [])))];
      throw new Error(
        `No saved step has id "${edit.id}". There are ${all.length} steps (#1 to #${all.length})` +
          `${ids.length ? `; ids: ${ids.join(", ")}` : ", none with an id"}. preview with recipe: true lists them.`
      );
    }
    if (!edit.change && !edit.move && !edit.remove)
      throw new Error(`Edit of "${edit.id}": give change, move or remove.`);
    if (edit.remove && (edit.change || edit.move)) throw new Error(`Edit of "${edit.id}": remove goes alone.`);
    if (edit.remove) {
      for (const { at } of found) at.step = undefined;
      continue;
    }
    if (edit.change) {
      if (found.length > 1) {
        throw new Error(
          `${found.length} steps share id "${edit.id}" (${found.map((f) => f.label).join(", ")}). Change one by its number.`
        );
      }
      const { at, label } = found[0]!;
      const merged = Object.entries({ ...at.step, ...edit.change }).filter(([, v]) => v !== null);
      at.step = check(Object.fromEntries(merged) as RecipeStep, label);
    }
    if (edit.move) {
      const [dx, dy] = edit.move;
      const moved = found.map(({ at, label }) => {
        const step = moveStep(at.step!, dx, dy);
        if (step) at.step = check(step, label);
        return step !== undefined;
      });
      if (!moved.includes(true)) throw new Error(`Edit of "${edit.id}": that step has no position to move.`);
    }
  }
  for (const call of next) call.steps = all.flatMap((at) => (at.call === call && at.step ? [at.step] : []));
  return next.filter((call) => call.steps.length > 0);
}

/** The call moved by (dx, dy), with its mask. Steps without a position, such as outline, stay as they are. */
export function moveCall(call: DrawCall, dx: number, dy: number): DrawCall {
  const rect = call.mask?.rect;
  return {
    ...call,
    ...(rect ? { mask: { ...call.mask, rect: [rect[0] + dx, rect[1] + dy, rect[2], rect[3]] } } : {}),
    steps: call.steps.map((step) => moveStep(step, dx, dy) ?? step),
  };
}

/** The step moved by (dx, dy), or undefined when nothing in it has a position. */
function moveStep(step: RecipeStep, dx: number, dy: number): RecipeStep | undefined {
  const s = structuredClone(step) as RecipeStep & { clip?: { rect?: number[] } };
  let moved = false;
  const shift = (o: Record<string, unknown>, field: string, by: number) => {
    if (typeof o[field] !== "number") return;
    o[field] = (o[field] as number) + by;
    moved = true;
  };
  if (s.op === "blit" || s.op === "pixmap") [s.x, s.y] = [s.x ?? 0, s.y ?? 0];
  for (const field of ["x", "x1", "x2"]) shift(s, field, dx);
  for (const field of ["y", "y1", "y2"]) shift(s, field, dy);
  for (const list of [s.points, s.pixels])
    if (Array.isArray(list))
      for (const p of list as Array<Array<number | string>>) {
        p[0] = Number(p[0]) + dx;
        p[1] = Number(p[1]) + dy;
        moved = true;
      }
  if (s.clip?.rect) {
    s.clip.rect[0]! += dx;
    s.clip.rect[1]! += dy;
    moved = true;
  }
  return moved ? s : undefined;
}

/** Saved steps as text for an agent, numbered as edits address them. */
export function describeCalls(calls: DrawCall[]): string[] {
  const lines: string[] = [];
  let n = 0;
  for (const { steps, ...call } of calls) {
    const how = JSON.stringify(call);
    if (how !== "{}") lines.push(`(the next ${steps.length} with ${how})`);
    for (const step of steps) {
      n++;
      lines.push(`#${n} ${JSON.stringify(step)}`);
    }
  }
  return lines;
}
