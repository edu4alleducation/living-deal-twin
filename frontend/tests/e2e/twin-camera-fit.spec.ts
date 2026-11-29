import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });
test.setTimeout(120_000);

const twin = "/twins/10000000-0000-4000-8000-000000000002?view=overview";

type AlphaStats = {
  width: number;
  height: number;
  visiblePixels: number;
  edgePixels: number;
  edgeMaxAlpha: number;
};

async function readAlpha(dog: Locator): Promise<AlphaStats> {
  return dog.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext("webgl2");
    if (!gl) throw new Error("WebGL2 is unavailable");
    const width = canvas.width;
    const height = canvas.height;
    const pixels = new Uint8Array(width * height * 4);
    gl.finish();
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const edge = Math.max(2, Math.ceil(Math.min(width, height) * 0.06));
    let visiblePixels = 0;
    let edgePixels = 0;
    let edgeMaxAlpha = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const alpha = pixels[(y * width + x) * 4 + 3];
        const edgePixel = x < edge || x >= width - edge || y < edge || y >= height - edge;
        if (alpha > 8) {
          if (edgePixel) edgePixels += 1;
          else visiblePixels += 1;
        }
        if (edgePixel) edgeMaxAlpha = Math.max(edgeMaxAlpha, alpha);
      }
    }
    return { width, height, visiblePixels, edgePixels, edgeMaxAlpha };
  });
}

async function readyDog(page: Page) {
  await page.goto(twin, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("group", { name: "商机分身关联图" })).toBeVisible({ timeout: 60_000 });
  const dog = page.locator("[data-twin-dog]");
  await expect(dog).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
  await expect(dog.locator("canvas")).toBeVisible();
  return dog;
}

test("the fitted dog remains fully inside the transparent canvas at reset, side, tilt, and back poses", async ({ page }) => {
  await page.addInitScript(() => {
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement, contextId: string, attributes?: unknown) {
      if (contextId === "webgl2") {
        const options = {
          ...((attributes ?? {}) as Record<string, unknown>),
          preserveDrawingBuffer: true,
        };
        return Reflect.apply(originalGetContext, this, [contextId, options]) as RenderingContext | null;
      }
      return Reflect.apply(originalGetContext, this, [contextId, attributes]) as RenderingContext | null;
    } as typeof originalGetContext;
  });

  const dog = await readyDog(page);
  await dog.focus();

  const poses: Array<[string, string[]]> = [
    ["home", ["Home"]],
    ["side", ["Home", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft"]],
    ["tilted-side", ["Home", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp"]],
    ["back", ["Home", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft"]],
  ];

  for (const [label, keys] of poses) {
    for (const key of keys) await page.keyboard.press(key);
    await page.waitForTimeout(80);
    const stats = await readAlpha(dog);
    expect(stats.width, label + " canvas width").toBeGreaterThan(0);
    expect(stats.height, label + " canvas height").toBeGreaterThan(0);
    expect(stats.visiblePixels, label + " visible alpha").toBeGreaterThan(100);
    expect(stats.edgePixels, label + " edge alpha").toBe(0);
    expect(stats.edgeMaxAlpha, label + " edge max alpha").toBe(0);
  }
});
