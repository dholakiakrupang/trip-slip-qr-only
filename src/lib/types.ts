export interface QrDecodedItem {
  raw: string;
  kind: "geomine_pass_no" | "cgm_verification_url" | "structured_text" | "unknown";
  roi: string;
}

export interface QrInspectionResult {
  rawCodes: QrDecodedItem[];
  primaryKind: "geomine_pass_no" | "cgm_verification_url" | "structured_text" | "unknown" | "none";
  verifiedPassNo: string | null;
  verificationUrl: string | null;
  encryptedVerificationOnly: boolean;
  reliableFields: {
    passNo?: string;
    vehicleNo?: string;
    weightMt?: number;
    issuedDate?: string;
  };
  inspectionNotes: string[];
}

export type ValidationBlockCode =
  | "WEIGHBRIDGE_ARITHMETIC_MISMATCH"
  | "MISSING_REQUIRED_FIELD"
  | "DUPLICATE_ROYALTY_PASS";

export type ValidationWarnCode = "WB_NET_ABOVE_ROYALTY_MT";

export interface ValidationIssue {
  code: ValidationBlockCode | ValidationWarnCode;
  severity: "block" | "warn";
  message: string;
  fields: string[];
}

export interface ValidationResult {
  blocks: ValidationIssue[];
  warnings: ValidationIssue[];
  hasBlocks: boolean;
  canSave: boolean;
  requiresOverrideReason: boolean;
  isDuplicateRoyalty: boolean;
  formattedWarnings: string;
  formattedRemarks: string;
}

export interface TripSubmissionPayload {
  clientSubmissionId: string;
  royalty: {
    passNo: string | null;
    vehicleNo?: string | null;
    weightMt?: number | null;
  };
  weighbridge: {
    rstNo?: string | null;
    date: string | null;
    tareKg: number | null;
    netKg: number | null;
    grossKg: number | null;
  };
  qrSource?: "geomine_qr" | "manual";
  skipChecks?: boolean;
  overrideReason?: string;
  userRemarks?: string;
  savedAtClient?: string;
}

export interface TripLedgerRow {
  entryNo: string;
  date: string;
  royaltyNo: string; // Stored strictly as text
  tons: number | null; // Optional Royalty MT
  wbTare: number;
  wbNet: number;
  wbGross: number;
  vehicleNo: string; // Stored strictly as text (optional)
  rstNo: string; // Optional RST No
  warnings: string;
  remarks: string;
  savedAt: string;
  isDuplicateRoyalty?: boolean;
  clientSubmissionId?: string;
  syncStatus?: "synced" | "pending" | "error";
}

export const SHEET_COLUMNS = [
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
] as const;
