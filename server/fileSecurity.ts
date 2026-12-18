import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";

export const SUPPORTED_FORMATS = [
  "pdf",
  "docx",
  "txt",
  "csv",
  "xlsx",
  "pptx",
  "jpg",
  "jpeg",
  "png",
] as const;
export type SupportedFileFormat = (typeof SUPPORTED_FORMATS)[number];

const IMAGE_LIKE_EXTENSIONS = new Set([
  "gif",
  "webp",
  "bmp",
  "svg",
  "ico",
  "tif",
  "tiff",
  "heic",
  "heif",
  "avif",
]);

export class FileValidationError extends Error {
  statusCode: number;
  errorCategory: string;

  constructor(message: string, errorCategory: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
    this.errorCategory = errorCategory;
  }
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || "document.txt");
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_{2,}/g, "_");
  return cleaned.slice(0, 140) || "document.txt";
}

export function getFileExtension(filename: string): string {
  const ext = path.extname(filename).toLowerCase().replace(/^\./, "");
  return ext;
}

export async function validateUploadedFile(
  filename: string,
  buffer: Buffer,
  maxUploadMb: number
): Promise<{ safeFilename: string; format: SupportedFileFormat }> {
  const safeFilename = sanitizeFilename(filename);
  const ext = getFileExtension(safeFilename);

  if (!SUPPORTED_FORMATS.includes(ext as SupportedFileFormat)) {
    const message = IMAGE_LIKE_EXTENSIONS.has(ext)
      ? `Unsupported image format '.${ext}'. Please upload a JPG, JPEG, or PNG image.`
      : `Unsupported file type '.${ext || "unknown"}'. Allowed formats: PDF, DOCX, TXT, CSV, XLSX, PPTX, JPG, JPEG, PNG. Please upload a JPG, JPEG, or PNG image or a supported document.`;
    throw new FileValidationError(message, "UnsupportedFileType", 400);
  }

  const format = ext as SupportedFileFormat;

  if (!buffer || buffer.length === 0) {
    throw new FileValidationError(
      `File '${safeFilename}' is empty (0 bytes).`,
      "EmptyDocument",
      400
    );
  }

  const maxBytes = maxUploadMb * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new FileValidationError(
      `File '${safeFilename}' exceeds maximum upload size of ${maxUploadMb} MB.`,
      "FileTooLarge",
      413
    );
  }

  if (format === "pdf") {
    const header = buffer.subarray(0, 8).toString("ascii");
    if (!header.includes("%PDF-")) {
      throw new FileValidationError(
        `File '${safeFilename}' does not have a valid PDF signature.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
  } else if (format === "jpg" || format === "jpeg") {
    if (
      buffer.length < 4 ||
      buffer[0] !== 0xff ||
      buffer[1] !== 0xd8 ||
      buffer[2] !== 0xff
    ) {
      throw new FileValidationError(
        `File '${safeFilename}' is not a valid JPG/JPEG image. Please upload a JPG, JPEG, or PNG image.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    try {
      const meta = await sharp(buffer).metadata();
      if (meta.format !== "jpeg" || !meta.width || !meta.height) {
        throw new Error("Invalid JPEG metadata");
      }
      await sharp(buffer).stats();
    } catch {
      throw new FileValidationError(
        `Image '${safeFilename}' is corrupted or unreadable.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
  } else if (format === "png") {
    const isPngSig =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;
    if (!isPngSig) {
      throw new FileValidationError(
        `File '${safeFilename}' is not a valid PNG image. Please upload a JPG, JPEG, or PNG image.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    try {
      const meta = await sharp(buffer).metadata();
      if (meta.format !== "png" || !meta.width || !meta.height) {
        throw new Error("Invalid PNG metadata");
      }
      await sharp(buffer).stats();
    } catch {
      throw new FileValidationError(
        `Image '${safeFilename}' is corrupted or unreadable.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
  } else if (format === "docx" || format === "xlsx" || format === "pptx") {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new FileValidationError(
        `File '${safeFilename}' is not a valid ${format.toUpperCase()} archive.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new FileValidationError(
        `File '${safeFilename}' is corrupted and cannot be opened.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    if (format === "docx" && !zip.file("word/document.xml")) {
      throw new FileValidationError(
        `File '${safeFilename}' is missing required DOCX structure (word/document.xml).`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    if (format === "xlsx" && !zip.file("xl/workbook.xml")) {
      throw new FileValidationError(
        `File '${safeFilename}' is missing required XLSX structure (xl/workbook.xml).`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    if (format === "pptx" && !zip.file("ppt/presentation.xml")) {
      throw new FileValidationError(
        `File '${safeFilename}' is missing required PPTX structure (ppt/presentation.xml).`,
        "CorruptedOrInvalidFile",
        400
      );
    }
  } else if (format === "txt" || format === "csv") {
    if (buffer.includes(0x00)) {
      throw new FileValidationError(
        `File '${safeFilename}' contains binary null bytes and is not valid text.`,
        "CorruptedOrInvalidFile",
        400
      );
    }
    const decoded = buffer.toString("utf8");
    if (!decoded.trim()) {
      throw new FileValidationError(
        `File '${safeFilename}' contains no readable text content.`,
        "EmptyDocument",
        400
      );
    }
  }

  return { safeFilename, format };
}
