import { rm } from "node:fs/promises";
export default async function () {
  await rm(new URL("../../.test-recordings", import.meta.url), {
    recursive: true,
    force: true,
  });
}
