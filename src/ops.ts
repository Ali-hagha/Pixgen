/**
 * Drawing operations on an indexed canvas, split by kind under ops/. Shapes are clipped at the canvas edge (only single
 * pixels given by coordinate are strict), and every colour index is checked against the palette.
 */

export * from "./ops/colors.js";
export { assertColor } from "./ops/core.js";
export * from "./ops/effects.js";
export * from "./ops/hints.js";
export * from "./ops/lint.js";
export * from "./ops/material.js";
export * from "./ops/primitives.js";
export * from "./ops/shape.js";
export * from "./ops/steps.js";
export * from "./ops/text.js";
export * from "./ops/transform.js";
