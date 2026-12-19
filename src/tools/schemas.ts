import { z } from "zod";
import { MAX_COORD, MAX_IMAGE_SIDE, MAX_PIXELS_PER_STEP } from "../limits.js";
import { MAX_CANVAS_SIZE, MAX_COLORS } from "../sprite.js";
import { DEFAULT_LAYER_SPACING, DEFAULT_STACK_BACKGROUND, DEFAULT_Y_SCALE, MAX_STACK_SLICES } from "../stack.js";

/** Zod schemas shared by several tools. */

// Plainer validation messages for agents: "required (number) at steps[0].width" rather than
// "Invalid input: expected number, received undefined".
z.config({
  customError: (issue) =>
    issue.code === "invalid_type" && issue.input === undefined ? `required (${issue.expected})` : undefined,
});

export const pathArg = z.string().min(1).describe("Sprite file relative to the root, e.g. art/hero.pxdef.json");
/**
 * Integers, bounded by the real limit. Without bounds Zod writes ±9007199254740991 into every field's JSON Schema,
 * which costs agents thousands of tokens per tools/list. The runtime checks in ops/ enforce the same limit.
 */
export const int = () => z.number().int().min(-MAX_COORD).max(MAX_COORD);
/**
 * Draw-step geometry: the same ±MAX_COORD check, but left out of the JSON Schema. There are dozens of these fields,
 * and an out-of-range value gets a clear error naming the field and the limit.
 */
export const coord = () => int().meta({ minimum: undefined, maximum: undefined });
/** A palette index; 0 is transparent. Tool descriptions say so once, instead of on every field. */
export const color = () =>
  z
    .number()
    .int()
    .min(0)
    .max(MAX_COLORS - 1)
    .meta({ maximum: undefined });
/** Image sizes (sheet widths and the like), which can exceed MAX_COORD. */
/** Which frame and layer of an animated or layered sprite to work on. */
export const frameArg = int().min(0).optional().describe("Frame index (default 0)");
export const layerArg = int().min(0).optional().describe("Layer index; required when there are several");

export const imageSide = () => z.number().int().min(1).max(MAX_IMAGE_SIDE);

export const slice9Schema = z
  .tuple([int().min(0), int().min(0), int().min(0), int().min(0)])
  .describe("9-slice insets [left, top, right, bottom]");

export const stackPathsArg = z
  .array(pathArg)
  .min(1)
  .max(MAX_STACK_SLICES)
  .describe("Slice sprites ordered bottom to top, all the same size. A path may repeat.");
export const layerSpacingArg = z
  .number()
  .min(0.5)
  .max(4)
  .optional()
  .default(DEFAULT_LAYER_SPACING)
  .describe("Screen pixels between slices at 1x");
export const yScaleArg = z
  .number()
  .min(0.25)
  .max(1)
  .optional()
  .default(DEFAULT_Y_SCALE)
  .describe("Vertical squash from the camera angle; 1 = straight down");

export const stackLookArgs = {
  layerSpacing: layerSpacingArg,
  yScale: yScaleArg,
  fillGaps: z.boolean().optional().default(true).describe("Repeat slices so layerSpacing above 1 leaves no gaps"),
  groundShadow: z.boolean().optional().default(true),
  background: z
    .string()
    .optional()
    .default(DEFAULT_STACK_BACKGROUND)
    .describe('Opaque hex colour, "checker" or "transparent"'),
  grayscale: z.boolean().optional().default(false).describe("Check light/dark contrast without colour"),
  scale: int().min(1).max(16).optional().default(4),
};

export const stepSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("pixels"),
    pixels: z
      .array(z.tuple([coord(), coord(), coord()]))
      .min(1)
      .max(MAX_PIXELS_PER_STEP)
      .describe("[[x, y, color], ...]"),
  }),
  z.strictObject({
    op: z.literal("rect"),
    x: coord(),
    y: coord(),
    width: coord().min(1),
    height: coord().min(1),
    color: color(),
    filled: z.boolean().optional().describe("false = 1px border"),
  }),
  z.strictObject({
    op: z.literal("rounded_rect"),
    x: coord(),
    y: coord(),
    width: coord().min(1),
    height: coord().min(1),
    radius: coord().min(0),
    color: color(),
    filled: z.boolean().optional().describe("false = 1px border"),
  }),
  z.strictObject({ op: z.literal("line"), x1: coord(), y1: coord(), x2: coord(), y2: coord(), color: color() }),
  z.strictObject({
    op: z.literal("ellipse"),
    x: coord(),
    y: coord(),
    width: coord().min(1),
    height: coord().min(1),
    color: color(),
    filled: z.boolean().optional().describe("false = 1px outline"),
  }),
  z.strictObject({ op: z.literal("fill"), x: coord(), y: coord(), color: color() }),
  z.strictObject({
    op: z.literal("dither"),
    x: coord(),
    y: coord(),
    width: coord().min(1),
    height: coord().min(1),
    colorA: color(),
    colorB: color(),
    pattern: z.enum(["checker", "bayer25", "bayer75"]).optional(),
    onlyNonZero: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal("shift"), dx: coord(), dy: coord(), wrap: z.boolean().optional() }),
  z.strictObject({
    op: z.literal("blit"),
    src: z.string().min(1).describe("Sprite to stamp"),
    x: coord().optional(),
    y: coord().optional(),
    sx: coord().optional(),
    sy: coord().optional(),
    width: coord().min(1).optional(),
    height: coord().min(1).optional(),
    skipZero: z.boolean().optional(),
    mapColors: z.enum(["index", "nearest"]).optional().describe("nearest: map to the closest colours in this palette"),
  }),
  z.strictObject({ op: z.literal("mirror_x"), from: z.enum(["left", "right"]).optional() }),
  z.strictObject({ op: z.literal("mirror_y"), from: z.enum(["top", "bottom"]).optional() }),
  z.strictObject({
    op: z.literal("outline"),
    color: color(),
    corners: z.boolean().optional().describe("Include diagonals"),
  }),
  z.strictObject({
    op: z.literal("sel_outline"),
    map: z.record(z.string(), color()).describe("Neighbour colour -> outline colour"),
    fallbackColor: color(),
    corners: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("bevel"),
    highlight: color(),
    shadow: color(),
    onlyIndex: color().optional(),
  }),
  z.strictObject({
    op: z.literal("drop_shadow"),
    color: color(),
    dx: coord().optional(),
    dy: coord().optional(),
  }),
  z.strictObject({
    op: z.literal("panel"),
    x: coord(),
    y: coord(),
    width: coord().min(3),
    height: coord().min(3),
    fill: color(),
    outline: color(),
    highlight: color(),
    shadow: color(),
    bottom: coord().min(0).optional().describe("Bottom shadow thickness (default 1; 0 = pressed)"),
    cut: coord().min(0).optional().describe("Corner cut (default 1)"),
  }),
  z.strictObject({
    op: z.literal("pixmap"),
    x: coord().optional(),
    y: coord().optional(),
    rows: z
      .array(z.string().max(MAX_CANVAS_SIZE * 4))
      .min(1)
      .max(MAX_CANVAS_SIZE * 4)
      .describe("One char per pixel; '.' or ' ' skips"),
    key: z.record(z.string(), color()).describe("Char -> colour"),
  }),
  z.strictObject({
    op: z.literal("text"),
    x: coord(),
    y: coord(),
    text: z.string().min(1).max(200).describe('A-Z, 0-9 and .,!?:-+/\'()=%<>*_; "\\n" for a new line'),
    color: color(),
    font: z.enum(["3x5", "5x7"]).optional().describe("Letter size (default 3x5)"),
  }),
  z.strictObject({
    op: z.literal("gradient"),
    x: coord(),
    y: coord(),
    width: coord().min(1),
    height: coord().min(1),
    colors: z.array(color()).min(2).max(16).describe("Start to end (centre outwards when radial)"),
    direction: z.enum(["down", "up", "right", "left", "radial"]).optional(),
    dither: z.boolean().optional().describe("Blend bands with ordered dithering (default true)"),
    onlyNonZero: z.boolean().optional(),
  }),
  z.strictObject({ op: z.literal("replace"), from: color(), to: color() }),
  z.strictObject({ op: z.literal("clear") }),
]);

/**
 * create_stack's steps: checked against stepSchema in the handler instead of in the tool's JSON Schema, which would
 * otherwise repeat the whole draw-step schema (about 10,000 characters) in tools/list.
 */
export const looseStepsArg = z
  .array(z.looseObject({ op: z.string() }))
  .max(200)
  .describe("Steps as in the draw tool");

/** Validates loose steps against the full schema, with a readable error. */
export function parseSteps(steps: unknown[]): z.infer<typeof stepSchema>[] {
  const result = z.array(stepSchema).safeParse(steps);
  if (result.success) return result.data;
  const lines = result.error.issues.slice(0, 4).map((issue) => {
    const [index, ...rest] = issue.path;
    const step = typeof index === "number" ? (steps[index] as { op?: unknown } | undefined) : undefined;
    const where = typeof index === "number" ? `Step ${index + 1}${step?.op ? ` (${String(step.op)})` : ""}` : "steps";
    return `${where}${rest.length ? ` ${rest.join(".")}` : ""}: ${issue.message}`;
  });
  throw new Error(lines.join("; "));
}
