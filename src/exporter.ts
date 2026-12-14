import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PNG } from "pngjs";
import { parseHexColor } from "./palette.js";
import type {
  CanvasState,
  DefoldProjectCheckResult,
  ExportResult,
} from "./types.js";

/**
 * Renders an indexed CanvasState to a raw PNG Buffer (RGBA, 8-bit).
 */
export function renderPngBuffer(canvas: CanvasState): Buffer {
  const { width, height, pixels, palette } = canvas;
  const rgbaPalette = palette.map((hex) => parseHexColor(hex).rgba);

  const png = new PNG({
    width,
    height,
    colorType: 6, // RGBA
  });

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const colorIndex = pixels[y][x];
      const color = rgbaPalette[colorIndex] ?? { r: 0, g: 0, b: 0, a: 0 };
      const offset = (y * width + x) * 4;
      png.data[offset] = color.r;
      png.data[offset + 1] = color.g;
      png.data[offset + 2] = color.b;
      png.data[offset + 3] = color.a;
    }
  }

  return PNG.sync.write(png);
}

/**
 * Generates a Defold .atlas file referencing the given project-relative image path.
 * Always sets extrude_borders: 2 to prevent texture bleed.
 */
export function generateAtlasContent(imageResourcePath: string): string {
  return [
    "images {",
    `  image: "${imageResourcePath}"`,
    "}",
    "margin: 0",
    "extrude_borders: 2",
    "inner_padding: 0",
    "",
  ].join("\n");
}

/**
 * Walks up from startDir looking for a Defold `game.project` file.
 * If found, checks whether `default_texture_min_filter` and `default_texture_mag_filter`
 * are set to `nearest` so pixel art does not render blurry.
 */
export async function checkDefoldGameProject(
  startDir: string
): Promise<DefoldProjectCheckResult> {
  let currentDir = path.resolve(startDir);

  while (true) {
    const candidate = path.join(currentDir, "game.project");
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) {
        const content = await fs.readFile(candidate, "utf8");
        const minFilter = extractIniValue(content, "default_texture_min_filter");
        const magFilter = extractIniValue(content, "default_texture_mag_filter");
        const isNearest = minFilter === "nearest" && magFilter === "nearest";

        const result: DefoldProjectCheckResult = {
          found: true,
          projectRoot: currentDir,
          gameProjectPath: candidate,
          minFilter,
          magFilter,
          isNearest,
        };

        if (!isNearest) {
          result.warning =
            `Defold project found at ${candidate}, but texture filtering is not set to 'nearest' ` +
            `(default_texture_min_filter=${minFilter ?? "unset"}, default_texture_mag_filter=${magFilter ?? "unset"}). ` +
            `Sprites will appear blurry in Defold until you set both to 'nearest' under [graphics] in game.project.`;
        }

        return result;
      }
    } catch {
      // Not found in this directory; continue walking up
    }

    const parent = path.dirname(currentDir);
    if (parent === currentDir) {
      break;
    }
    currentDir = parent;
  }

  return {
    found: false,
    isNearest: false,
  };
}

function extractIniValue(content: string, key: string): string | undefined {
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`, "m");
  const match = content.match(regex);
  return match ? match[1].trim() : undefined;
}

/**
 * Exports the active canvas as `<spriteName>.png` and `<spriteName>.atlas` into `outputDir`.
 */
export async function exportToDefold(
  canvas: CanvasState,
  outputDir: string,
  spriteName: string
): Promise<ExportResult> {
  const trimmedName = spriteName.trim();
  if (
    !trimmedName ||
    trimmedName.includes("/") ||
    trimmedName.includes("\\") ||
    trimmedName.includes("..")
  ) {
    throw new Error(
      `Invalid spriteName "${spriteName}": must be a plain filename without path separators.`
    );
  }

  const resolvedOutDir = path.resolve(outputDir);
  await fs.mkdir(resolvedOutDir, { recursive: true });

  const pngPath = path.join(resolvedOutDir, `${trimmedName}.png`);
  const atlasPath = path.join(resolvedOutDir, `${trimmedName}.atlas`);

  const pngBuffer = renderPngBuffer(canvas);
  await fs.writeFile(pngPath, pngBuffer);

  const projectCheck = await checkDefoldGameProject(resolvedOutDir);
  const atlasImageResourcePath =
    projectCheck.found && projectCheck.projectRoot
      ? "/" +
        path
          .relative(projectCheck.projectRoot, pngPath)
          .split(path.sep)
          .join("/")
      : `/assets/generated/${trimmedName}.png`;

  const atlasContent = generateAtlasContent(atlasImageResourcePath);
  await fs.writeFile(atlasPath, atlasContent, "utf8");

  return {
    pngPath,
    atlasPath,
    atlasImageResourcePath,
    projectCheck,
  };
}
