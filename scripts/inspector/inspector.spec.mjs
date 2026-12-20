import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

const fixture = ".cache/inspector-test/fixture.wav";
async function openSong(page) {
  await expect(page.locator("#deck")).toBeHidden();
  await expect(page.getByRole("button", { name: "Open song" })).toBeVisible();
  await page.locator("#file").setInputFiles(fixture);
  await expect(page.locator("#deck")).toBeVisible({ timeout: 75000 });
}

test("compare a passage, loop, flag, reload, export and clear", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const btn = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await openSong(page);
  const post = btn("New model Post-chorus 0:40 – 0:56");
  await expect(post).toBeVisible();
  await post.click();
  await expect(btn("Pause")).toBeVisible();
  await expect
    .poll(async () => Number(await page.locator("#wave").getAttribute("aria-valuenow")))
    .toBeGreaterThan(40.1);
  await page.keyboard.press("b");
  await expect(page.locator("#section")).toHaveText("B · Chorus");
  await expect(page.locator("#range")).toHaveText("0:08 – 0:56");
  await page.keyboard.press("a");
  await expect(page.locator("#section")).toHaveText("A · Post-chorus");
  await page.keyboard.press("l");
  await expect(btn("Loop")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("k");
  await expect(page.locator("#section")).toHaveText("A · Verse");
  await page.keyboard.press("j");
  await page.keyboard.press("f");
  await expect(btn("Play")).toBeVisible();
  await expect(page.locator("#reviewInfo")).toContainText("Post-chorus");
  await btn("Hear start").click();
  await expect(btn("Hear start")).toHaveAttribute("aria-pressed", "true");
  await btn("Hear end").click();
  await expect(btn("Hear start")).toHaveAttribute("aria-pressed", "false");
  await expect(btn("Hear end")).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("End is off").check();
  await page.getByLabel("Notes (optional)").fill("Try the next bar");
  await btn("Save flag").click();
  await expect(btn("Export flags (1)")).toBeEnabled();
  await page.reload();
  await openSong(page);
  const flag = btn("Flag New model Post-chorus 0:40 – 0:56");
  await expect(flag).toHaveAttribute("aria-pressed", "true");
  const download = page.waitForEvent("download");
  await btn("Export flags (1)").click();
  const json = JSON.parse(await readFile(await (await download).path(), "utf8"));
  expect(json.flags["new-2"]).toMatchObject({ issues: ["end"], note: "Try the next bar" });
  expect(json.new[2].label).toBe("postchorus");
  expect(Object.keys(json).sort()).toEqual(["flags", "id", "new", "revision", "title", "v6"]);
  await flag.click();
  await btn("Remove flag").click();
  await expect(btn("Export flags (0)")).toBeDisabled();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await page.locator("#wave").click({ position: { x: 130, y: 65 } });
  await expect(btn("Loop")).toHaveAttribute("aria-pressed", "false");
  expect(errors).toEqual([]);
});

test("upload local PCM, run both real models, recover from bad files", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.locator("#picker")).toBeVisible();
  expect((await request.get("/demo.wav")).status()).toBe(404);
  const wav = await readFile(fixture);
  // Keep the WAV header consistent and change one sample to avoid the demo cache.
  wav[1000] ^= 1;
  const file = page.locator("#file");
  await file.setInputFiles({ name: "Test track.wav", mimeType: "audio/wav", buffer: wav });
  await expect(page.locator("#title")).toHaveText("Test track", { timeout: 75000 });
  for (const name of ["new", "v6"])
    await expect(page.locator("#" + name + " button").first()).toBeVisible();
  await file.setInputFiles({
    name: "Broken.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from("bad file"),
  });
  await expect(page.locator("#status")).toContainText("decode");
  await expect(page.locator("#title")).toHaveText("Test track");

  const denied = await request.post("/analyze", {
    data: Buffer.from([1, 2, 3, 4]),
    headers: { "X-Inspector": "1", Origin: "https://example.org" },
  });
  expect(denied.status()).toBe(403);
});
