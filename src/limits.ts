/**
 * Upper bounds on what one tool call may ask for, so a bad or hostile request gets a clear error instead of hanging
 * the server or running it out of memory.
 */

/** Largest sprite, palette or config JSON file Pixgen will read. A 128x128 sprite is about 20 KB. */
export const MAX_JSON_FILE_BYTES = 1024 * 1024;

/** Largest PNG file import_png will read. */
export const MAX_PNG_FILE_BYTES = 16 * 1024 * 1024;

/** Coordinates and sizes in drawing steps must be within ±this. Shapes are clipped to the canvas anyway. */
export const MAX_COORD = 4096;

/** Drawing steps in one call, summed over every slice of create_stack. */
export const MAX_STEPS_PER_CALL = 2000;

/** Pixels in a set_pixels list or a pixels step. */
export const MAX_PIXELS_PER_STEP = 128 * 128;

/** Points in one shape step, and widths along one stroke. */
export const MAX_SHAPE_POINTS = 32;

/** Items in list arguments such as export_variants variants or export_defold_atlas images. */
export const MAX_LIST_ITEMS = 500;

/** Largest image (preview, contact sheet, spritesheet) Pixgen will build: 16 megapixels. */
export const MAX_IMAGE_PIXELS = 4096 * 4096;

/** Longest side of any image Pixgen will build. */
export const MAX_IMAGE_SIDE = 16384;

export function assertImageSize(width: number, height: number, what: string, hint: string): void {
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
    throw new Error(
      `The ${what} would be ${width}x${height}px; the limit is ${MAX_IMAGE_SIDE}px per side and ` +
        `${MAX_IMAGE_PIXELS / 1024 / 1024} megapixels. ${hint}`
    );
  }
}
