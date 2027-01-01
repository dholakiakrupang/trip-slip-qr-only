import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";

const BASE_URL = process.env.E2E_BASE_URL || "http://127.0.0.1:3105";
const PASSWORD = process.env.APP_PASSWORD || "test-gate-2027";

async function main() {
  // 1. Verify all API routes enforce authentication
  for (const endpoint of ["/api/trips", "/api/trips/check-duplicate?passNo=QP123", "/api/export-xlsx"]) {
    const r = await fetch(`${BASE_URL}${endpoint}`);
    assert.equal(r.status, 401, `Expected 401 on unauthenticated GET ${endpoint}, got ${r.status}`);
  }
  const qrUnauth = await fetch(`${BASE_URL}/api/qr-fallback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageBase64: "x".repeat(200) }),
  });
  assert.equal(qrUnauth.status, 401, "Expected 401 on unauthenticated POST /api/qr-fallback");

  const browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: [
      "--no-sandbox",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    acceptDownloads: true,
  });
  const page = await context.newPage();

  // Mock /api/qr-fallback in headless Chrome (fake camera video doesn't show a paper QR)
  await page.route("**/api/qr-fallback", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        qrInspection: {
          rawCodes: [
            {
              raw: "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=mock",
              kind: "cgm_verification_url",
              roi: "center_top",
            },
            {
              raw: "QP21000931305500000036",
              kind: "geomine_pass_no",
              roi: "bot_right_tight",
            },
          ],
          primaryKind: "geomine_pass_no",
          verifiedPassNo: "QP21000931305500000036",
          verificationUrl: "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=mock",
          encryptedVerificationOnly: true,
          reliableFields: { passNo: "QP21000931305500000036" },
          inspectionNotes: ["GeoMine QR decoded exact Pass No: QP21000931305500000036"],
        },
      }),
    });
  });

  await page.goto(BASE_URL, { waitUntil: "networkidle" });

  // Verify NO file upload UI exists
  const fileInputs = await page.locator('input[type="file"]').count();
  assert.equal(fileInputs, 0, "File upload input must NOT exist in the UI");

  // Sign in
  await page.fill("#operator-password", PASSWORD);
  await page.click('button:has-text("Unlock QR Scanner")');
  await page.waitForSelector(".viewfinder-video", { timeout: 10000 });
  await page.waitForFunction(() => {
    const v = document.querySelector("video.viewfinder-video");
    return v && v.videoWidth > 0;
  });

  // Trigger manual QR snapshot scan -> jumps directly to 3-value entry screen
  await page.click('button[aria-label="Scan QR snapshot now"]');
  await page.waitForSelector('h1:has-text("Enter 3 Weighbridge Values")', { timeout: 10000 });

  const qrCardText = await page.locator(".qr-hero-card").innerText();
  assert.ok(qrCardText.includes("QP21000931305500000036"), "Expected QR Pass No pre-filled");
  assert.ok(qrCardText.includes("QR Verified"), "Expected QR Verified pill");

  // Verify arithmetic block catches mismatch first
  await page.fill("#w-tare", "15260");
  await page.fill("#w-net", "23720");
  await page.fill("#w-gross", "39000");
  const mismatchBlock = await page.locator(".alert-box.block").innerText();
  assert.ok(mismatchBlock.includes("Weight mismatch"), "Expected Tare + Net != Gross block");
  assert.equal(
    await page.locator('button:has-text("Override & Confirm Save")').isDisabled(),
    true,
    "Save button must remain blocked until override reason or matching gross"
  );

  // Fix WB Gross -> exact math badge shows and optional quick details trigger warning when Tons filled
  await page.fill("#w-gross", "38980");
  await page.waitForSelector('.alert-box.ok:has-text("Math verified")', { timeout: 5000 });
  await page.fill("#r-veh", "GJ13TA1177");
  await page.fill("#r-mt", "22");
  await page.waitForSelector('.alert-box.warn:has-text("exceeds Royalty Pass")', { timeout: 5000 });

  // Save Trip 1
  await page.click('button:has-text("Confirm & Save to Sheet")');
  await page.waitForSelector('h1:has-text("Trip Saved")', { timeout: 10000 });

  // Download Excel and check 12 columns & TEXT numFmt
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click('button:has-text("Download Excel (.xlsx)")'),
  ]);
  const dlPath = await download.path();
  assert.ok(dlPath && fs.statSync(dlPath).size > 2000, "Downloaded .xlsx file should be non-empty");

  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(dlPath);
  const ws = wb.getWorksheet("Trip Slips");
  assert.ok(ws, "Expected 'Trip Slips' worksheet");
  const r2 = ws.getRow(2);
  assert.equal(r2.getCell(3).value, "QP21000931305500000036");
  assert.equal(r2.getCell(3).numFmt, "@");
  assert.equal(r2.getCell(8).value, "GJ13TA1177");
  assert.equal(r2.getCell(8).numFmt, "@");

  // Repeat QR scan -> duplicate Royalty Pass block -> override -> Ledger duplicate highlight
  await page.click('button:has-text("Scan Next Royalty QR")');
  await page.waitForSelector(".viewfinder-video", { timeout: 10000 });
  await page.waitForFunction(() => {
    const v = document.querySelector("video.viewfinder-video");
    return v && v.videoWidth > 0;
  });
  await page.click('button[aria-label="Scan QR snapshot now"]');
  await page.waitForSelector('h1:has-text("Enter 3 Weighbridge Values")', { timeout: 10000 });

  await page.fill("#w-tare", "15260");
  await page.fill("#w-net", "23720");
  await page.fill("#w-gross", "38980");

  const dupBlock = await page.locator(".alert-box.block").innerText();
  assert.ok(dupBlock.includes("Duplicate Royalty Pass"), "Expected duplicate royalty block");
  const overrideBtn = page.locator('button:has-text("Override & Confirm Save")');
  assert.equal(await overrideBtn.isDisabled(), true);

  await page.locator('.alert-box.block input[type="checkbox"]').check();
  await page.locator('.alert-box.block textarea').fill("Approved duplicate entry check");
  assert.equal(await overrideBtn.isDisabled(), false);
  await overrideBtn.click();
  await page.waitForSelector('h1:has-text("Trip Saved")', { timeout: 10000 });

  // Ledger duplicate highlight check
  await page.click('button.nav-tab:has-text("Ledger")');
  await page.waitForSelector(".ledger-row-card.duplicate-royalty", { timeout: 10000 });
  assert.equal(await page.locator(".ledger-row-card.duplicate-royalty").count(), 2);

  // Verify manifest
  const manifestRes = await fetch(`${BASE_URL}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  const manifestJson = await manifestRes.json();
  assert.equal(manifestJson.display, "standalone");

  await browser.close();
  console.log("QR_ONLY_BROWSER_E2E_PASSED");
}

main().catch((err) => {
  console.error("QR_ONLY_BROWSER_E2E_FAILED:", err);
  process.exit(1);
});
