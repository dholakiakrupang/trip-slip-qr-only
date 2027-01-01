/**
 * TripSlip QR Fast — Google Apps Script Web App Bridge
 * Zero Google Cloud Console / Zero Service Account JSON keys required!
 *
 * Setup:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Replace Code.gs contents with this file.
 * 3. Go to Project Settings (gear icon) -> Script Properties -> Add:
 *      APP_SECRET = <your strong random secret matching GOOGLE_APPS_SCRIPT_SECRET>
 * 4. Click Deploy -> New deployment -> Select type: Web app
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 5. Copy the Web app URL (ends in /exec) into GOOGLE_APPS_SCRIPT_URL in .env.local / Vercel.
 */

var DEFAULT_TAB_NAME = "Trips";
var SYNC_META_TAB = "_sync_meta";
var HEADERS = [
  "Entry No",
  "Date",
  "Royalty No",
  "Tons",
  "WB Tare",
  "WB Net",
  "WB Gross",
  "Vehicle No",
  "RST No",
  "Warnings",
  "Remarks",
  "Saved At",
];

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function timingSafeEqual(a, b) {
  var sa = String(a || "");
  var sb = String(b || "");
  if (sa.length === 0 || sb.length === 0 || sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function verifySecret(provided) {
  var expected = PropertiesService.getScriptProperties().getProperty("APP_SECRET");
  if (!expected || expected.trim().length < 8) {
    throw new Error("APP_SECRET is not configured in Script Properties (min 8 chars).");
  }
  return timingSafeEqual(String(provided || "").trim(), expected.trim());
}

function ensureSheets(tabName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var mainSheet = ss.getSheetByName(tabName);
  if (!mainSheet) {
    mainSheet = ss.insertSheet(tabName);
  }

  if (mainSheet.getLastRow() === 0) {
    var headerRange = mainSheet.getRange(1, 1, 1, HEADERS.length);
    headerRange.setValues([HEADERS]);
    headerRange
      .setBackground("#0F172A")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");
    mainSheet.getRange("C:C").setNumberFormat("@");
    mainSheet.getRange("H:H").setNumberFormat("@");
    mainSheet.setFrozenRows(1);
  }

  var metaSheet = ss.getSheetByName(SYNC_META_TAB);
  if (!metaSheet) {
    metaSheet = ss.insertSheet(SYNC_META_TAB);
    metaSheet.hideSheet();
  }
  if (metaSheet.getLastRow() === 0) {
    metaSheet.getRange(1, 1, 1, 3).setValues([["clientSubmissionId", "entryNo", "royaltyNo"]]);
  }

  return { mainSheet: mainSheet, metaSheet: metaSheet };
}

function readDisplayRows(sheet, numCols) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  return sheet.getRange(2, 1, lastRow - 1, numCols).getDisplayValues();
}

function computeNextEntryNoFromRows(rows) {
  var maxNum = 0;
  for (var i = 0; i < rows.length; i++) {
    var entry = String(rows[i][0] || "");
    var m = entry.match(/(\d+)$/);
    if (m) {
      var n = Number(m[1]);
      if (isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  var next = Math.max(rows.length + 1, maxNum + 1);
  var padded = String(next);
  while (padded.length < 4) padded = "0" + padded;
  return "TRP-" + padded;
}

function doGet() {
  return jsonResponse({ ok: true, service: "TripSlip QR Apps Script bridge (use POST)" });
}

function doPost(e) {
  try {
    var rawBody = (e && e.postData && e.postData.contents) || "{}";
    var body = JSON.parse(rawBody);

    if (!verifySecret(body.secret)) {
      return jsonResponse({ ok: false, error: "Unauthorized: invalid APP_SECRET." });
    }

    var tabName = String(body.tabName || DEFAULT_TAB_NAME).trim() || DEFAULT_TAB_NAME;
    var action = String(body.action || "");

    if (action === "ping") {
      var info = ensureSheets(tabName);
      return jsonResponse({
        ok: true,
        spreadsheetName: SpreadsheetApp.getActiveSpreadsheet().getName(),
        tabName: info.mainSheet.getName(),
        rowCount: Math.max(0, info.mainSheet.getLastRow() - 1),
      });
    }

    if (action === "cgm_fetch") {
      var targetUrl = String(body.url || "").trim();
      if (!/^https:\/\/cgmatr\.ncode\.in\/RoyaltyPass\//i.test(targetUrl)) {
        return jsonResponse({ ok: false, error: "Only official cgmatr.ncode.in/RoyaltyPass/ URLs are allowed." });
      }
      var fetchRes = UrlFetchApp.fetch(targetUrl, {
        method: "get",
        followRedirects: true,
        muteHttpExceptions: true,
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });
      var statusCode = fetchRes.getResponseCode();
      var htmlBody = fetchRes.getContentText();
      if (statusCode < 200 || statusCode >= 300) {
        return jsonResponse({ ok: false, error: "CGM portal HTTP " + statusCode });
      }
      return jsonResponse({ ok: true, status: statusCode, html: htmlBody });
    }

    if (action === "list") {
      var sheets = ensureSheets(tabName);
      var values = readDisplayRows(sheets.mainSheet, HEADERS.length);
      var metaRows = readDisplayRows(sheets.metaSheet, 3);
      return jsonResponse({ ok: true, values: values, metaRows: metaRows });
    }

    if (action === "append") {
      var lock = LockService.getScriptLock();
      lock.waitLock(10000);
      try {
        var target = ensureSheets(tabName);
        var mainSheet = target.mainSheet;
        var metaSheet = target.metaSheet;
        var clientSubmissionId = String(body.clientSubmissionId || "").trim();
        var existingRows = readDisplayRows(mainSheet, HEADERS.length);
        var metaRowsExisting = readDisplayRows(metaSheet, 3);

        // Idempotency check under lock
        if (clientSubmissionId) {
          for (var i = 0; i < metaRowsExisting.length; i++) {
            if (String(metaRowsExisting[i][0] || "") === clientSubmissionId) {
              var matchedEntry = String(metaRowsExisting[i][1] || "");
              var matchedRow = null;
              for (var j = 0; j < existingRows.length; j++) {
                if (String(existingRows[j][0] || "") === matchedEntry) {
                  matchedRow = existingRows[j];
                  break;
                }
              }
              return jsonResponse({
                ok: true,
                alreadySaved: true,
                entryNo: matchedEntry,
                values: matchedRow,
              });
            }
          }
        }

        var values = Array.isArray(body.values) ? body.values.slice(0, HEADERS.length) : [];
        while (values.length < HEADERS.length) values.push("");

        // Recompute entryNo safely under lock to avoid collisions
        var entryNo = computeNextEntryNoFromRows(existingRows);
        values[0] = entryNo;
        values[2] = String(values[2] === null || values[2] === undefined ? "" : values[2]);
        values[7] = String(values[7] === null || values[7] === undefined ? "" : values[7]);

        var nextRowIndex = mainSheet.getLastRow() + 1;
        var rowRange = mainSheet.getRange(nextRowIndex, 1, 1, HEADERS.length);

        // Force plain text BEFORE writing Royalty No (col C) and Vehicle No (col H)
        mainSheet.getRange(nextRowIndex, 3).setNumberFormat("@");
        mainSheet.getRange(nextRowIndex, 8).setNumberFormat("@");
        rowRange.setValues([values]);

        if (body.isDuplicateRoyalty) {
          rowRange.setBackground("#FEF3C7");
          mainSheet
            .getRange(nextRowIndex, 3)
            .setBackground("#FEE2E2")
            .setFontColor("#B91C1C")
            .setFontWeight("bold");
        }

        var nextMetaRow = metaSheet.getLastRow() + 1;
        metaSheet
          .getRange(nextMetaRow, 1, 1, 3)
          .setValues([[clientSubmissionId, entryNo, String(body.royaltyNo || values[2])]]);

        return jsonResponse({
          ok: true,
          alreadySaved: false,
          entryNo: entryNo,
          values: values,
        });
      } finally {
        lock.releaseLock();
      }
    }

    return jsonResponse({ ok: false, error: "Unknown action: " + action });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? String(err.message) : String(err),
    });
  }
}
