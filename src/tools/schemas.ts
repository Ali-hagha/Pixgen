import { z } from "zod";
import { MAX_FRAMES } from "../doc.js";
import { MAX_COORD, MAX_IMAGE_SIDE, MAX_PIXELS_PER_STEP, MAX_SHAPE_POINTS } from "../limits.js";
import { TEXTURES } from "../ops.js";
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
/** A shape point: like coord, but between pixels too. */
const point = () => z.number().min(-MAX_COORD).max(MAX_COORD).meta({ minimum: undefined, maximum: undefined });
/** A palette index; 0 is transparent. Tool descriptions say so once, instead of on every field. */
export const paletteIndex = () =>
  z
    .number()
    .int()
    .min(0)
    .max(MAX_COLORS - 1)
    .meta({ maximum: undefined });
/** A colour in a drawing step: its palette index, or its name in the sprite's palette file. */
export const color = () =>
  z
    .union([paletteIndex(), z.string().min(1)], {
      error: (issue) =>
        issue.input === undefined
          ? "required (palette index or colour name)"
          : `must be a palette index (0..${MAX_COLORS - 1}) or a colour name`,
    })
    .meta({ anyOf: undefined, type: ["integer", "string"] });
/** Colours dark to light, or the name of one of the palette's ramps. */
const rampField = (min: number) =>
  z
    .union([z.array(color()).min(min).max(16), z.string().min(1)], {
      error: (issue) =>
        `${issue.input === undefined ? "required: " : "must be "}${min} to 16 colours, dark to light, or a ramp's name`,
    })
    .meta({ anyOf: undefined, type: ["array", "string"], items: { type: ["integer", "string"] } });
/** Image sizes (sheet widths and the like), which can exceed MAX_COORD. */
/** Which frame and layer of an animated or layered sprite to work on. */
export const frameArg = int().min(0).optional().meta({ maximum: undefined }).describe("Frame index (default 0)");
export const framesArg = z
  .union([z.array(int().min(0)).min(1).max(MAX_FRAMES), z.literal("all")], {
    error: 'must be a list of frame numbers or "all"',
  })
  .optional()
  .meta({ anyOf: undefined, type: ["array", "string"], items: { type: "integer" } })
  .describe('Instead of frame: several at once, e.g. [0, 2] or "all"');
export const offsetsArg = z
  .array(z.tuple([coord(), coord()]))
  .min(1)
  .max(MAX_FRAMES)
  .optional()
  .describe("[dx, dy] for each of frames: moves the new steps there, or without steps the whole layer, e.g. for a bob");
export const layerArg = int()
  .min(0)
  .optional()
  .meta({ maximum: undefined })
  .describe("Layer index; required when there are several");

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

const kindField = z
  .enum(["ellipse", "polygon", "blob", "stroke"])
  .describe("blob: smooth closed curve through points. stroke: smooth path with round ends");
const pointsField = z
  .array(z.tuple([point(), point()]))
  .min(2)
  .max(MAX_SHAPE_POINTS)
  .describe("[[x, y], ...] pixels it reaches; halves allowed. ellipse: opposite corners of its box");
const widthsField = z
  .array(z.number().min(1).max(MAX_COORD).meta({ maximum: undefined }))
  .min(1)
  .max(MAX_SHAPE_POINTS);

/** What each step takes, apart from clip. */
const operations = [
  z.strictObject({
    op: z.literal("pixels"),
    pixels: z
      .array(z.tuple([coord(), coord(), color()]))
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
  z.strictObject({
    op: z.literal("shape"),
    kind: kindField,
    points: pointsField,
    ramp: rampField(1).describe("Dark to light, shaded by the light; one colour = flat. Or a palette ramp's name"),
    widths: widthsField.optional().describe("stroke: widths from start to end, e.g. [1, 5, 1] for a leaf"),
    form: z
      .enum(["round", "tube"])
      .optional()
      .describe("round (default): ball or cushion. tube: cylinder along its length"),
    outline: color().optional().describe("1px, on the shape's own edge"),
    dither: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("shade"),
    ramp: rampField(2).describe("dark to light; other colours stay"),
    by: coord().describe("-1 = one ramp place darker, 1 = lighter"),
    kind: kindField.optional().describe("limit it to a shape: kind, points, widths as in shape"),
    points: pointsField.optional().meta({ description: undefined }),
    widths: widthsField.optional(),
  }),
  z.strictObject({
    op: z.literal("texture"),
    pattern: z.enum(TEXTURES),
    ramp: z
      .array(color())
      .min(2)
      .max(16)
      .describe("dark to light; varies pixels already in it, so draw the part first"),
    size: coord().min(2).optional().describe("plank or strand width"),
    direction: z.enum(["horizontal", "vertical"]).optional(),
    seed: coord().optional().describe("moves the grain"),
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
    src: z.string().min(1).describe('Sprite to stamp; "." = this image as it was before the call'),
    x: coord().optional(),
    y: coord().optional(),
    sx: coord().optional(),
    sy: coord().optional(),
    width: coord().min(1).optional(),
    height: coord().min(1).optional(),
    skipZero: z.boolean().optional(),
    mapColors: z.enum(["index", "nearest"]).optional().describe("nearest: map to the closest colours in this palette"),
    flip: z.enum(["h", "v"]).optional(),
    rotate: z
      .union([z.literal(90), z.literal(180), z.literal(270)])
      .optional()
      .describe("90, 180 or 270 clockwise, after flip"),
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
    map: z.record(z.string(), color()).describe("{neighbour colour: outline colour}"),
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
] as const;

const clipField = z
  .strictObject({
    last: z.boolean().optional().describe("Only inside the part drawn before it in this call, within its outline"),
    rect: z.tuple([coord(), coord(), coord().min(1), coord().min(1)]).optional(),
    colors: z.array(color()).min(1).optional(),
  })
  .optional();

const idField = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^#]/, "can't start with #, which is for step numbers")
  .optional()
  .describe("Name for changing the step later with edits; steps may share one");

/** How clip and id are explained wherever the steps are listed. */
export const CLIP_NOTE =
  "Any step also takes clip {last?, rect?, colors?}: change only pixels inside the last part drawn in this call " +
  "(last: true, within its outline), a rect [x, y, width, height] and/or on these colours (0 = behind the art). " +
  "And id: a name for changing it later with edits; steps of one part can share it.";

export const stepSchema = z.discriminatedUnion(
  "op",
  operations.map((o) => o.extend({ id: idField, clip: clipField })) as unknown as typeof operations
);

type JsonSchema = Record<string, unknown> & { properties?: Record<string, JsonSchema>; required?: string[] };

/** Every draw step's own JSON Schema, by op, straight from stepSchema. */
export function stepJsonSchemas(): Map<string, JsonSchema> {
  const { oneOf } = z.toJSONSchema(stepSchema, { target: "draft-7", io: "input" }) as { oneOf: JsonSchema[] };
  return new Map(oneOf.map((v) => [String(v.properties!.op!.const), v]));
}

/** "x, y, dx?, wrap? (boolean)": a step's fields on one line, optional ones marked with "?". */
export function stepSignature(schema: JsonSchema): string {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {})
    .filter(([name]) => name !== "op" && name !== "clip" && name !== "id")
    .map(([name, p]) => {
      const note = [Array.isArray(p.enum) ? p.enum.join("|") : p.type === "boolean" ? "boolean" : "", p.description]
        .filter(Boolean)
        .join(", ");
      return `${name}${required.has(name) ? "" : "?"}${note ? ` (${note})` : ""}`;
    })
    .join(", ");
}

/** Steps agents use less often: tools/list gives them one line each instead of a full schema. */
export const BRIEF_STEPS = [
  "rounded_rect",
  "shade",
  "texture",
  "gradient",
  "dither",
  "shift",
  "blit",
  "sel_outline",
  "bevel",
  "drop_shadow",
  "panel",
  "text",
  "mirror_x",
  "mirror_y",
  "replace",
  "clear",
] as const;

/**
 * What tools/list says about draw's steps. Only the listing is shortened: calls are still checked against stepSchema,
 * and the full schemas are in the pixgen://reference/draw-steps resource and docs/tools.md.
 */
function listedSteps(): JsonSchema {
  const all = stepJsonSchemas();
  for (const schema of all.values()) {
    // Said once for every step, in the steps' own description
    delete schema.properties!.clip;
    delete schema.properties!.id;
    delete schema.additionalProperties;
  }
  const lines: string[] = [];
  for (const op of BRIEF_STEPS) {
    lines.push(`${op}: ${stepSignature(all.get(op)!)}`);
    all.delete(op);
  }
  // rect and ellipse take the same fields
  const rect = all.get("rect")!;
  rect.properties!.op = { type: "string", enum: ["rect", "ellipse"] };
  all.delete("ellipse");
  const brief: JsonSchema = {
    type: "object",
    properties: { op: { type: "string", enum: [...BRIEF_STEPS] } },
    required: ["op"],
    description: `Fields by op (? = optional). ${lines.join("; ")}`,
  };
  const listed = { oneOf: [...all.values(), brief] };
  // Colours can't be negative, and object keys are always strings: not worth repeating dozens of times
  return JSON.parse(
    JSON.stringify(listed, (key, value) => {
      if (key === "propertyNames" || key === "additionalItems" || (key === "minimum" && value === 0)) return undefined;
      // A tuple's length and one item's type say enough: its description names each item
      return key === "items" && Array.isArray(value) ? value.at(-1) : value;
    })
  );
}

/** draw's edits: changes to steps saved in the sprite's recipe. */
export const editsArg = z
  .array(
    z.strictObject({
      id: z.string().min(1).describe("A step's id, or \"#n\": its number in preview's recipe"),
      change: z.record(z.string(), z.unknown()).optional().describe("New values for its fields; null drops one"),
      move: z.tuple([coord(), coord()]).optional().describe("[dx, dy]"),
      remove: z.boolean().optional(),
      frame: int()
        .min(0)
        .optional()
        .meta({ maximum: undefined })
        .describe("Only in this frame, to pose several in one call"),
    })
  )
  .min(1)
  .max(100)
  .optional()
  .describe("Change steps drawn earlier; all the saved steps are then redrawn, before any new steps");

/** draw's steps: validated in full, listed in short. */
export const stepsArg = z.array(stepSchema).min(1).max(200).describe(CLIP_NOTE).meta({ items: listedSteps() });

/**
 * create_stack's steps: checked against stepSchema in the handler instead of in the tool's JSON Schema, which would
 * otherwise repeat the whole draw-step schema (about 10,000 characters) in tools/list.
 */
export const looseStepsArg = z
  .array(z.looseObject({ op: z.string() }))
  .max(200)
  .describe("Steps as in the draw tool");

/** Validates loose steps against the full schema, with a readable error. */
export function parseSteps(
  steps: unknown[],
  label = (index: number) => `Step ${index + 1}`
): z.infer<typeof stepSchema>[] {
  const result = z.array(stepSchema).safeParse(steps);
  if (result.success) return result.data;
  const lines = result.error.issues.slice(0, 4).map((issue) => {
    const [index, ...rest] = issue.path;
    const step = typeof index === "number" ? (steps[index] as { op?: unknown } | undefined) : undefined;
    const where = typeof index === "number" ? `${label(index)}${step?.op ? ` (${String(step.op)})` : ""}` : "steps";
    return `${where}${rest.length ? ` ${rest.join(".")}` : ""}: ${issue.message}`;
  });
  throw new Error(lines.join("; "));
}
