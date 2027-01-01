import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { decodeQrCodesFromImageBuffer, inspectQrPayload } from "../src/lib/qr";

const UPLOAD_DIR = "/home/antigravity/upload/2bf6a45f-ddf0-4e82-9297-c6cd148e3d0b";
const SAMPLE_CHALLAN = path.join(UPLOAD_DIR, "photo-20270101-215450-1w5lun.jpg");
const SAMPLE_WEIGHBRIDGE = path.join(UPLOAD_DIR, "photo-20270101-215450-n6p29o.jpg");
const SAMPLE_ROYALTY = path.join(UPLOAD_DIR, "photo-20270101-215450-yuznf2.jpg");

describe("Zero-API QR payload inspection & real sample decoding", () => {
  it("inspects encrypted CGM ATR URL without fabricating fields and trusts GeoMine QP pass no", () => {
    const res = inspectQrPayload([
      {
        raw: "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=kczmJ7aDWBEZc0ITPrXsuw%3D%3D&tab=SMfNIU0jLaYgeYcy4wU%2Bmg%3D%3D&year=QQGi9RD0TnqcrVnJG0RQVA%3D%3D",
        kind: "unknown",
        roi: "center_top",
      },
      {
        raw: "QP21000931305500000036",
        kind: "unknown",
        roi: "bot_right",
      },
    ]);

    expect(res.encryptedVerificationOnly).toBe(true);
    expect(res.verificationUrl).toContain("cgmatr.ncode.in");
    expect(res.verifiedPassNo).toBe("QP21000931305500000036");
    expect(res.reliableFields).toEqual({ passNo: "QP21000931305500000036" });
  });

  it("decodes GeoMine Pass No rapidly via early-stop from attached Royalty Pass photo", async () => {
    const buf = fs.readFileSync(SAMPLE_ROYALTY);
    const inspected = await decodeQrCodesFromImageBuffer(buf);

    expect(inspected.verifiedPassNo).toBe("QP21000931305500000036");
    expect(inspected.primaryKind).toBe("geomine_pass_no");
    expect(inspected.reliableFields).toEqual({ passNo: "QP21000931305500000036" });
  });

  it("decodes overlapping GeoMine QR underneath attached Delivery Challan photo", async () => {
    const buf = fs.readFileSync(SAMPLE_CHALLAN);
    const inspected = await decodeQrCodesFromImageBuffer(buf);
    expect(inspected.verifiedPassNo).toBe("QP21000931305500000036");
  });

  it("returns primaryKind 'none' on attached Weighbridge slip photo without QR", async () => {
    const buf = fs.readFileSync(SAMPLE_WEIGHBRIDGE);
    const inspected = await decodeQrCodesFromImageBuffer(buf);
    expect(inspected.primaryKind).toBe("none");
  });

  it("returns instantly on clientHints fast-path when BarcodeDetector already read QP pass", async () => {
    const inspected = await decodeQrCodesFromImageBuffer(Buffer.from("not-an-image"), [
      "https://cgmatr.ncode.in/RoyaltyPass/Dashboard/PassDetail?strId=abc",
      "QP21000931305500000036",
    ]);
    expect(inspected.verifiedPassNo).toBe("QP21000931305500000036");
    expect(inspected.rawCodes.length).toBe(2);
    expect(inspected.primaryKind).toBe("geomine_pass_no");
  });
});
