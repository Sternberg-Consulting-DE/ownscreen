import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("visible and scrolling PNGs keep HiDPI pixels and only store an opted-in address", async ({
  page,
}) => {
  const source = await readFile(
    new URL("../chrome-extension/offscreen.js", import.meta.url),
    "utf8",
  );
  const capture = source.slice(
    source.indexOf("async function image("),
    source.indexOf("async function captureDisplayImage("),
  );
  await page.addScriptTag({ content: capture });
  const url = "https://fixture.test/private?token=example";
  for (const scrolling of [false, true]) {
    for (const addDateUrl of [false, true]) {
      const result = await page.evaluate(
        async ({ scrolling, addDateUrl, url }) => {
          const canvas = document.createElement("canvas");
          canvas.width = 800;
          canvas.height = 400;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "red";
          ctx.fillRect(0, 0, 800, 400);
          const dataUrl = canvas.toDataURL();
          window.ExtensionStore = {
            async putBlob(metadata, blob) {
              const bitmap = await createImageBitmap(blob);
              const pixels = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
              pixels.drawImage(bitmap, 0, 0);
              bitmap.close();
              const { width, height } = pixels.canvas;
              return {
                metadata,
                width,
                height,
                first: Array.from(pixels.getImageData(0, 0, 1, 1).data),
                last: Array.from(pixels.getImageData(width - 1, height - 1, 1, 1).data),
              };
            },
          };
          const request = scrolling
            ? {
                tiles: [
                  { dataUrl, y: 0 },
                  { dataUrl, y: 200 },
                ],
                totalHeight: 400,
              }
            : { dataUrl };
          return (
            await window.image({
              ...request,
              sourceUrl: url,
              preferences: { addDateUrl },
              viewportWidth: 400,
              viewportHeight: 200,
              devicePixelRatio: 2,
            })
          ).recording;
        },
        { scrolling, addDateUrl, url },
      );
      expect(result.width).toBe(800);
      expect(result.height).toBe((scrolling ? 800 : 400) + (addDateUrl ? 48 : 0));
      expect(result.metadata.height).toBe(result.height);
      expect(result.first).toEqual(addDateUrl ? [255, 255, 255, 255] : [255, 0, 0, 255]);
      expect(result.last).toEqual([255, 0, 0, 255]);
      if (addDateUrl) expect(result.metadata.sourceUrl).toBe(url);
      else expect(result.metadata).not.toHaveProperty("sourceUrl");
    }
  }
});
