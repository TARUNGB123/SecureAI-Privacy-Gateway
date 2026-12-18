import JSZip from "jszip";
import ExcelJS from "exceljs";
import Papa from "papaparse";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import sharp from "sharp";
import { createWorker } from "tesseract.js";
import type { EntityFound, PIIAnonymizer } from "./piiEngine.ts";
import { FileValidationError, type SupportedFileFormat } from "./fileSecurity.ts";

export interface ProcessedDocumentResult {
  outputBuffer: Buffer;
  contentType: string;
  ocrUsed: boolean;
  extractedPreview: string;
  anonymizedPreview: string;
  mapping: Record<string, string>;
  entitiesFound: EntityFound[];
  entityCount: number;
  categoryCounts: Record<string, number>;
  categories: string[];
}

export interface RestoredDocumentResult {
  outputBuffer: Buffer;
  contentType: string;
  restoredPreview: string;
}

export const FORMAT_CONTENT_TYPES: Record<SupportedFileFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function encodeXmlEntities(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function transformOfficeXmlParagraphs(
  xml: string,
  paragraphTag: "w:p" | "a:p",
  textTag: "w:t" | "a:t",
  transformFn: (text: string) => string
): { xml: string; extractedTexts: string[]; transformedTexts: string[] } {
  const extractedTexts: string[] = [];
  const transformedTexts: string[] = [];

  const paragraphRegex = new RegExp(
    `<${paragraphTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${paragraphTag}>`,
    "g"
  );
  const textRegex = new RegExp(
    `<${textTag}(\\s[^>]*)?>([\\s\\S]*?)<\\/${textTag}>`,
    "g"
  );

  const updatedXml = xml.replace(paragraphRegex, (fullPara) => {
    const runs: string[] = [];
    let match: RegExpExecArray | null;
    textRegex.lastIndex = 0;
    while ((match = textRegex.exec(fullPara)) !== null) {
      runs.push(decodeXmlEntities(match[2] || ""));
    }
    const combined = runs.join("");
    if (!combined.trim()) {
      return fullPara;
    }

    extractedTexts.push(combined);
    const transformed = transformFn(combined);
    transformedTexts.push(transformed);

    if (transformed === combined) {
      return fullPara;
    }

    let firstReplaced = false;
    textRegex.lastIndex = 0;
    return fullPara.replace(textRegex, (_fullTag, attrs: string | undefined) => {
      if (!firstReplaced) {
        firstReplaced = true;
        const cleanAttrs = attrs && attrs.includes("xml:space")
          ? attrs
          : `${attrs || ""} xml:space="preserve"`;
        return `<${textTag}${cleanAttrs}>${encodeXmlEntities(transformed)}</${textTag}>`;
      }
      return `<${textTag}${attrs || ""}></${textTag}>`;
    });
  });

  return { xml: updatedXml, extractedTexts, transformedTexts };
}

function sanitizeForWinAnsiPdf(text: string): string {
  // Standard PDF Helvetica supports WinAnsi; replace unsupported symbols gracefully
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u20B9/g, "Rs. ")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "?");
}

function wrapTextLines(text: string, maxCharsPerLine: number): string[] {
  const result: string[] = [];
  const rawLines = text.split(/\r?\n/);
  for (const rawLine of rawLines) {
    if (rawLine.length <= maxCharsPerLine) {
      result.push(rawLine);
      continue;
    }
    const words = rawLine.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxCharsPerLine) {
        current += " " + word;
      } else {
        result.push(current);
        current = word;
      }
    }
    if (current) result.push(current);
  }
  return result;
}

async function renderTextToPdfBuffer(
  pagesText: string[],
  pageSizes?: Array<{ width: number; height: number }>
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const fontSize = 10.5;
  const lineHeight = 14.5;
  const margin = 48;

  for (let i = 0; i < pagesText.length; i++) {
    const dim = pageSizes?.[i] || { width: 612, height: 792 };
    const width = Math.max(400, dim.width);
    const height = Math.max(500, dim.height);
    let page = pdfDoc.addPage([width, height]);
    let y = height - margin;

    const maxChars = Math.max(45, Math.floor((width - margin * 2) / 5.6));
    const safePageText = sanitizeForWinAnsiPdf(pagesText[i] || "");
    const lines = wrapTextLines(safePageText, maxChars);

    for (const line of lines) {
      if (y < margin + lineHeight) {
        page = pdfDoc.addPage([width, height]);
        y = height - margin;
      }
      const isHeading = line.trim().length > 0 && line.trim().length < 55 && line === line.toUpperCase();
      page.drawText(line, {
        x: margin,
        y,
        size: fontSize,
        font: isHeading ? boldFont : font,
        color: rgb(0.08, 0.1, 0.14),
      });
      y -= lineHeight;
    }
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

async function runOcrOnPdfPage(
  page: pdfjs.PDFPageProxy,
  worker: Awaited<ReturnType<typeof createWorker>>
): Promise<string> {
  const opList = await page.getOperatorList();
  const imageNames = new Set<string>();

  for (let i = 0; i < opList.fnArray.length; i++) {
    if (opList.fnArray[i] === pdfjs.OPS.paintImageXObject) {
      const name = opList.argsArray[i]?.[0];
      if (typeof name === "string") {
        imageNames.add(name);
      }
    }
  }

  const ocrFragments: string[] = [];

  for (const name of imageNames) {
    try {
      const imgObj = await new Promise<{
        width: number;
        height: number;
        kind?: number;
        data?: Uint8ClampedArray | Uint8Array;
      } | null>((resolve) => {
        const timeout = setTimeout(() => resolve(null), 1500);
        page.objs.get(name, (obj: unknown) => {
          clearTimeout(timeout);
          resolve(
            obj as {
              width: number;
              height: number;
              kind?: number;
              data?: Uint8ClampedArray | Uint8Array;
            } | null
          );
        });
      });

      if (!imgObj || !imgObj.data || !imgObj.width || !imgObj.height) {
        continue;
      }

      const pixelCount = imgObj.width * imgObj.height;
      let channels: 1 | 3 | 4 = 3;
      if (imgObj.data.length === pixelCount * 4) channels = 4;
      else if (imgObj.data.length === pixelCount) channels = 1;
      else if (imgObj.data.length === pixelCount * 3) channels = 3;
      else continue;

      const pngBuffer = await sharp(Buffer.from(imgObj.data), {
        raw: {
          width: imgObj.width,
          height: imgObj.height,
          channels,
        },
      })
        .png()
        .toBuffer();

      const { data } = await worker.recognize(pngBuffer);
      if (data.text && data.text.trim()) {
        ocrFragments.push(data.text.trim());
      }
    } catch {
      // Skip individual image extraction errors on page
    }
  }

  return ocrFragments.join("\n");
}

async function extractPdfPages(
  buffer: Buffer,
  enableOcr: boolean
): Promise<{
  pages: string[];
  pageSizes: Array<{ width: number; height: number }>;
  ocrUsed: boolean;
}> {
  let doc: pdfjs.PDFDocumentProxy;
  let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null;
  try {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    doc = await loadingTask.promise;
  } catch {
    throw new FileValidationError(
      "Could not parse PDF document. The file may be corrupted or encrypted.",
      "CorruptedOrInvalidFile",
      400
    );
  }

  if (doc.numPages === 0) {
    if (loadingTask && typeof loadingTask.destroy === "function") {
      await loadingTask.destroy().catch(() => {});
    }
    throw new FileValidationError("PDF document contains 0 pages.", "EmptyDocument", 400);
  }

  const pages: string[] = [];
  const pageSizes: Array<{ width: number; height: number }> = [];
  let ocrUsed = false;
  let ocrWorker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      pageSizes.push({ width: viewport.width, height: viewport.height });

      const textContent = await page.getTextContent();
      // Group text items by rounded Y coordinate to preserve lines & table rows
      const lineMap = new Map<number, Array<{ x: number; text: string }>>();
      for (const item of textContent.items) {
        if (!("str" in item) || !item.str) continue;
        const y = Math.round((item.transform?.[5] ?? 0) / 4) * 4;
        const x = item.transform?.[4] ?? 0;
        if (!lineMap.has(y)) lineMap.set(y, []);
        lineMap.get(y)!.push({ x, text: item.str });
      }

      const sortedY = Array.from(lineMap.keys()).sort((a, b) => b - a);
      const reconstructed = sortedY
        .map((y) => {
          const items = lineMap.get(y)!.sort((a, b) => a.x - b.x);
          return items.map((i) => i.text).join(" ").replace(/\s{2,}/g, " ").trim();
        })
        .filter(Boolean)
        .join("\n");

      if (reconstructed.trim().length < 20 && enableOcr) {
        if (!ocrWorker) {
          ocrWorker = await createWorker("eng");
        }
        const ocrText = await runOcrOnPdfPage(page, ocrWorker);
        if (ocrText.trim().length > 0) {
          ocrUsed = true;
          pages.push(ocrText.trim());
          continue;
        }
      }

      pages.push(reconstructed);
    }
  } finally {
    if (ocrWorker) {
      await ocrWorker.terminate();
    }
    const maybeDestroy = (doc as { destroy?: () => Promise<void>; cleanup?: () => void });
    if (typeof maybeDestroy.destroy === "function") {
      await maybeDestroy.destroy();
    } else if (loadingTask && typeof loadingTask.destroy === "function") {
      await loadingTask.destroy();
    } else if (typeof maybeDestroy.cleanup === "function") {
      maybeDestroy.cleanup();
    }
  }

  const totalText = pages.join("").trim();
  if (!totalText) {
    throw new FileValidationError(
      "PDF contains no extractable text or recognizable scanned text.",
      "EmptyDocument",
      400
    );
  }

  return { pages, pageSizes, ocrUsed };
}

export async function processDocumentAnonymization(params: {
  buffer: Buffer;
  format: SupportedFileFormat;
  anonymizer: PIIAnonymizer;
  enableOcr: boolean;
}): Promise<ProcessedDocumentResult> {
  const { buffer, format, anonymizer, enableOcr } = params;
  const session = anonymizer.createSession();

  let outputBuffer: Buffer;
  let ocrUsed = false;
  let extractedTextAll = "";
  let anonymizedTextAll = "";

  if (format === "txt") {
    const raw = buffer.toString("utf8");
    const anonymized = session.anonymizeTextSegment(raw);
    extractedTextAll = raw;
    anonymizedTextAll = anonymized;
    outputBuffer = Buffer.from(anonymized, "utf8");
  } else if (format === "csv") {
    const raw = buffer.toString("utf8");
    const parsed = Papa.parse<string[]>(raw, {
      header: false,
      skipEmptyLines: false,
    });
    if (!parsed.data || parsed.data.length === 0) {
      throw new FileValidationError("CSV file has no rows.", "EmptyDocument", 400);
    }
    const extractedRows: string[] = [];
    const transformedRows: string[][] = parsed.data.map((row) =>
      row.map((cell) => {
        const str = cell ?? "";
        if (str.trim()) extractedRows.push(str);
        return session.anonymizeTextSegment(str);
      })
    );
    extractedTextAll = extractedRows.join(" | ");
    const unparsed = Papa.unparse(transformedRows);
    anonymizedTextAll = unparsed;
    outputBuffer = Buffer.from(unparsed, "utf8");
  } else if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    } catch {
      throw new FileValidationError(
        "Could not parse XLSX workbook. File may be corrupted.",
        "CorruptedOrInvalidFile",
        400
      );
    }
    if (workbook.worksheets.length === 0) {
      throw new FileValidationError("XLSX workbook has no worksheets.", "EmptyDocument", 400);
    }

    const extractedCells: string[] = [];
    const anonymizedCells: string[] = [];

    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          if (typeof cell.value === "string" && cell.value.trim()) {
            extractedCells.push(cell.value);
            const anon = session.anonymizeTextSegment(cell.value);
            cell.value = anon;
            anonymizedCells.push(anon);
          } else if (
            cell.value &&
            typeof cell.value === "object" &&
            "richText" in cell.value &&
            Array.isArray(cell.value.richText)
          ) {
            const combined = cell.value.richText.map((r) => r.text).join("");
            if (combined.trim()) {
              extractedCells.push(combined);
              const anon = session.anonymizeTextSegment(combined);
              cell.value = anon;
              anonymizedCells.push(anon);
            }
          }
        });
      });
    }

    if (extractedCells.length === 0) {
      throw new FileValidationError(
        "XLSX workbook contains no text cells to scan.",
        "EmptyDocument",
        400
      );
    }

    extractedTextAll = extractedCells.join("\n");
    anonymizedTextAll = anonymizedCells.join("\n");
    const outArrayBuffer = await workbook.xlsx.writeBuffer();
    outputBuffer = Buffer.from(outArrayBuffer);
  } else if (format === "docx") {
    const zip = await JSZip.loadAsync(buffer);
    const xmlTargets = Object.keys(zip.files).filter(
      (name) =>
        name === "word/document.xml" ||
        /^word\/header\d*\.xml$/.test(name) ||
        /^word\/footer\d*\.xml$/.test(name)
    );
    const extractedParts: string[] = [];
    const anonymizedParts: string[] = [];

    for (const fileName of xmlTargets) {
      const fileObj = zip.file(fileName);
      if (!fileObj) continue;
      const xml = await fileObj.async("string");
      const res = transformOfficeXmlParagraphs(xml, "w:p", "w:t", (txt) =>
        session.anonymizeTextSegment(txt)
      );
      zip.file(fileName, res.xml);
      extractedParts.push(...res.extractedTexts);
      anonymizedParts.push(...res.transformedTexts);
    }

    if (extractedParts.length === 0) {
      throw new FileValidationError("DOCX file contains no readable text.", "EmptyDocument", 400);
    }

    extractedTextAll = extractedParts.join("\n");
    anonymizedTextAll = anonymizedParts.join("\n");
    outputBuffer = await zip.generateAsync({ type: "nodebuffer" });
  } else if (format === "pptx") {
    const zip = await JSZip.loadAsync(buffer);
    const xmlTargets = Object.keys(zip.files)
      .filter(
        (name) =>
          /^ppt\/slides\/slide\d+\.xml$/.test(name) ||
          /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)
      )
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const extractedParts: string[] = [];
    const anonymizedParts: string[] = [];

    for (const fileName of xmlTargets) {
      const fileObj = zip.file(fileName);
      if (!fileObj) continue;
      const xml = await fileObj.async("string");
      const res = transformOfficeXmlParagraphs(xml, "a:p", "a:t", (txt) =>
        session.anonymizeTextSegment(txt)
      );
      zip.file(fileName, res.xml);
      extractedParts.push(...res.extractedTexts);
      anonymizedParts.push(...res.transformedTexts);
    }

    if (extractedParts.length === 0) {
      throw new FileValidationError("PPTX file contains no readable slide text.", "EmptyDocument", 400);
    }

    extractedTextAll = extractedParts.join("\n");
    anonymizedTextAll = anonymizedParts.join("\n");
    outputBuffer = await zip.generateAsync({ type: "nodebuffer" });
  } else if (format === "jpg" || format === "jpeg" || format === "png") {
    const normalizedPng = await sharp(buffer).rotate().png().toBuffer();
    const meta = await sharp(normalizedPng).metadata();
    const imgWidth = Math.max(1, meta.width || 1);
    const imgHeight = Math.max(1, meta.height || 1);

    let redactionSvgOverlay: Buffer | null = null;

    if (enableOcr) {
      const worker = await createWorker("eng");
      try {
        const result = await worker.recognize(normalizedPng, {}, { blocks: true });
        const ocrText = (result.data.text || "").trim();
        ocrUsed = true;

        if (ocrText.length > 0) {
          extractedTextAll = ocrText;
          anonymizedTextAll = session.anonymizeTextSegment(ocrText);

          // Locate bounding boxes for detected entities so we visually redact them on the image
          const detectedEntities = session.getEntitiesFound();
          const redactions: Array<{ x: number; y: number; w: number; h: number; label: string }> = [];

          interface OcrWord {
            text?: string;
            bbox?: { x0: number; y0: number; x1: number; y1: number };
          }

          const allLines: OcrWord[][] = [];
          const blocks = (result.data as {
            blocks?: Array<{
              paragraphs?: Array<{
                lines?: Array<{ words?: OcrWord[] }>;
              }>;
            }> | null;
          }).blocks;

          if (Array.isArray(blocks)) {
            for (const block of blocks) {
              for (const para of block.paragraphs || []) {
                for (const line of para.lines || []) {
                  if (Array.isArray(line.words) && line.words.length > 0) {
                    allLines.push(line.words);
                  }
                }
              }
            }
          }

          const normalizeToken = (s: string) =>
            s.replace(/^[\s.,:;()[\]"']+|[\s.,:;()[\]"']+$/g, "").replace(/\s+/g, " ");

          for (const ent of detectedEntities) {
            const targetNorm = normalizeToken(ent.original);
            if (!targetNorm) continue;

            for (const words of allLines) {
              for (let start = 0; start < words.length; start++) {
                let joined = "";
                let minX = Infinity;
                let minY = Infinity;
                let maxX = -Infinity;
                let maxY = -Infinity;

                for (let end = start; end < Math.min(words.length, start + 6); end++) {
                  const w = words[end];
                  const wText = (w.text || "").trim();
                  if (!wText || !w.bbox) break;
                  joined = joined ? `${joined} ${wText}` : wText;
                  minX = Math.min(minX, w.bbox.x0);
                  minY = Math.min(minY, w.bbox.y0);
                  maxX = Math.max(maxX, w.bbox.x1);
                  maxY = Math.max(maxY, w.bbox.y1);

                  const joinedNorm = normalizeToken(joined);
                  if (
                    joinedNorm === targetNorm ||
                    (targetNorm.length >= 4 && joinedNorm.includes(targetNorm))
                  ) {
                    const pad = 3;
                    const x = Math.max(0, Math.floor(minX - pad));
                    const y = Math.max(0, Math.floor(minY - pad));
                    const x2 = Math.min(imgWidth, Math.ceil(maxX + pad));
                    const y2 = Math.min(imgHeight, Math.ceil(maxY + pad));
                    const wBox = Math.max(8, x2 - x);
                    const hBox = Math.max(8, y2 - y);
                    redactions.push({ x, y, w: wBox, h: hBox, label: ent.placeholder });
                    break;
                  }
                }
              }
            }
          }

          if (redactions.length > 0) {
            const rectsXml = redactions
              .map((r) => {
                const fontSize = Math.max(9, Math.min(18, Math.floor(r.h * 0.65)));
                const textY = Math.min(imgHeight - 2, r.y + Math.floor(r.h * 0.72));
                const textX = Math.min(imgWidth - 4, r.x + 4);
                return `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="2" fill="#0f172a"/><text x="${textX}" y="${textY}" font-family="monospace, sans-serif" font-size="${fontSize}" fill="#f8fafc">${encodeXmlEntities(r.label)}</text>`;
              })
              .join("");
            redactionSvgOverlay = Buffer.from(
              `<svg width="${imgWidth}" height="${imgHeight}" xmlns="http://www.w3.org/2000/svg">${rectsXml}</svg>`
            );
          }
        }
      } finally {
        await worker.terminate();
      }
    }

    let pipeline = sharp(normalizedPng);
    if (redactionSvgOverlay) {
      pipeline = pipeline.composite([{ input: redactionSvgOverlay, top: 0, left: 0 }]);
    }

    outputBuffer =
      format === "png"
        ? await pipeline.png().toBuffer()
        : await pipeline.jpeg({ quality: 92 }).toBuffer();
  } else {
    // PDF
    const extracted = await extractPdfPages(buffer, enableOcr);
    ocrUsed = extracted.ocrUsed;
    const anonymizedPages = extracted.pages.map((p) =>
      session.anonymizeTextSegment(p)
    );
    extractedTextAll = extracted.pages.join("\n\n");
    anonymizedTextAll = anonymizedPages.join("\n\n");
    outputBuffer = await renderTextToPdfBuffer(anonymizedPages, extracted.pageSizes);
  }

  const mapping = session.getMapping();
  const entitiesFound = session.getEntitiesFound();
  const categoryCounts = session.getCategoryCounts();
  const categories = Object.keys(categoryCounts).sort();

  return {
    outputBuffer,
    contentType: FORMAT_CONTENT_TYPES[format],
    ocrUsed,
    extractedPreview: extractedTextAll.slice(0, 1200),
    anonymizedPreview: anonymizedTextAll.slice(0, 1200),
    mapping,
    entitiesFound,
    entityCount: session.getTotalOccurrences(),
    categoryCounts,
    categories,
  };
}

export async function restoreDocumentContent(params: {
  buffer: Buffer;
  format: SupportedFileFormat;
  mapping: Record<string, string>;
  anonymizer: PIIAnonymizer;
}): Promise<RestoredDocumentResult> {
  const { buffer, format, mapping, anonymizer } = params;
  let outputBuffer: Buffer;
  let restoredPreview = "";

  if (format === "txt") {
    const raw = buffer.toString("utf8");
    const restored = anonymizer.deAnonymize(raw, mapping);
    restoredPreview = restored.slice(0, 1200);
    outputBuffer = Buffer.from(restored, "utf8");
  } else if (format === "csv") {
    const raw = buffer.toString("utf8");
    const parsed = Papa.parse<string[]>(raw, {
      header: false,
      skipEmptyLines: false,
    });
    const restoredRows = parsed.data.map((row) =>
      row.map((cell) => anonymizer.deAnonymize(cell ?? "", mapping))
    );
    const csvText = Papa.unparse(restoredRows);
    restoredPreview = csvText.slice(0, 1200);
    outputBuffer = Buffer.from(csvText, "utf8");
  } else if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const previewParts: string[] = [];

    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          if (typeof cell.value === "string") {
            const restored = anonymizer.deAnonymize(cell.value, mapping);
            cell.value = restored;
            if (previewParts.length < 30 && restored.trim()) {
              previewParts.push(restored);
            }
          }
        });
      });
    }

    restoredPreview = previewParts.join("\n").slice(0, 1200);
    const outArrayBuffer = await workbook.xlsx.writeBuffer();
    outputBuffer = Buffer.from(outArrayBuffer);
  } else if (format === "docx") {
    const zip = await JSZip.loadAsync(buffer);
    const xmlTargets = Object.keys(zip.files).filter(
      (name) =>
        name === "word/document.xml" ||
        /^word\/header\d*\.xml$/.test(name) ||
        /^word\/footer\d*\.xml$/.test(name)
    );
    const restoredParts: string[] = [];

    for (const fileName of xmlTargets) {
      const fileObj = zip.file(fileName);
      if (!fileObj) continue;
      const xml = await fileObj.async("string");
      const res = transformOfficeXmlParagraphs(xml, "w:p", "w:t", (txt) =>
        anonymizer.deAnonymize(txt, mapping)
      );
      zip.file(fileName, res.xml);
      restoredParts.push(...res.transformedTexts);
    }

    restoredPreview = restoredParts.join("\n").slice(0, 1200);
    outputBuffer = await zip.generateAsync({ type: "nodebuffer" });
  } else if (format === "pptx") {
    const zip = await JSZip.loadAsync(buffer);
    const xmlTargets = Object.keys(zip.files)
      .filter(
        (name) =>
          /^ppt\/slides\/slide\d+\.xml$/.test(name) ||
          /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)
      )
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const restoredParts: string[] = [];

    for (const fileName of xmlTargets) {
      const fileObj = zip.file(fileName);
      if (!fileObj) continue;
      const xml = await fileObj.async("string");
      const res = transformOfficeXmlParagraphs(xml, "a:p", "a:t", (txt) =>
        anonymizer.deAnonymize(txt, mapping)
      );
      zip.file(fileName, res.xml);
      restoredParts.push(...res.transformedTexts);
    }

    restoredPreview = restoredParts.join("\n").slice(0, 1200);
    outputBuffer = await zip.generateAsync({ type: "nodebuffer" });
  } else if (format === "jpg" || format === "jpeg" || format === "png") {
    const normalizedPng = await sharp(buffer).rotate().png().toBuffer();
    const worker = await createWorker("eng");
    try {
      const result = await worker.recognize(normalizedPng);
      const ocrText = (result.data.text || "").trim();
      const restored = ocrText ? anonymizer.deAnonymize(ocrText, mapping) : "";
      restoredPreview = restored.slice(0, 1200);
    } finally {
      await worker.terminate();
    }
    outputBuffer =
      format === "png"
        ? await sharp(normalizedPng).png().toBuffer()
        : await sharp(normalizedPng).jpeg({ quality: 92 }).toBuffer();
  } else {
    const extracted = await extractPdfPages(buffer, false);
    const restoredPages = extracted.pages.map((p) =>
      anonymizer.deAnonymize(p, mapping)
    );
    restoredPreview = restoredPages.join("\n\n").slice(0, 1200);
    outputBuffer = await renderTextToPdfBuffer(restoredPages, extracted.pageSizes);
  }

  return {
    outputBuffer,
    contentType: FORMAT_CONTENT_TYPES[format],
    restoredPreview,
  };
}

function formatExcelCellValue(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString().split("T")[0];
  }
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((r) => r.text).join("");
    }
    if ("result" in value && value.result !== undefined && value.result !== null) {
      return String(value.result);
    }
    if ("text" in value && typeof value.text === "string") {
      return value.text;
    }
  }
  return "";
}

export async function extractReadableTextFromDocument(params: {
  buffer: Buffer;
  format: SupportedFileFormat;
  enableOcr: boolean;
}): Promise<{ extractedText: string; ocrUsed: boolean }> {
  const { buffer, format, enableOcr } = params;
  let extractedText = "";
  let ocrUsed = false;

  if (format === "txt") {
    extractedText = buffer.toString("utf8");
  } else if (format === "csv") {
    const raw = buffer.toString("utf8");
    const parsed = Papa.parse<string[]>(raw, {
      header: false,
      skipEmptyLines: true,
    });
    if (!parsed.data || parsed.data.length === 0) {
      throw new FileValidationError(
        "Unable to extract information from this file. Please try another file.",
        "EmptyDocument",
        400
      );
    }
    extractedText = parsed.data
      .map((row) => row.map((c) => (c ?? "").trim()).join(" | "))
      .filter((line) => line.replace(/\|/g, "").trim().length > 0)
      .join("\n");
  } else if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    } catch {
      throw new FileValidationError(
        "Unable to extract information from this file. Please try another file.",
        "CorruptedOrInvalidFile",
        400
      );
    }
    const sheetSections: string[] = [];
    for (const sheet of workbook.worksheets) {
      const rowLines: string[] = [];
      sheet.eachRow((row) => {
        const vals: string[] = [];
        row.eachCell({ includeEmpty: false }, (cell) => {
          const text = formatExcelCellValue(cell.value).trim();
          if (text) vals.push(text);
        });
        if (vals.length > 0) {
          rowLines.push(vals.join(" | "));
        }
      });
      if (rowLines.length > 0) {
        sheetSections.push(`[Sheet: ${sheet.name}]\n${rowLines.join("\n")}`);
      }
    }
    extractedText = sheetSections.join("\n\n");
  } else if (format === "docx") {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new FileValidationError(
        "Unable to extract information from this file. Please try another file.",
        "CorruptedOrInvalidFile",
        400
      );
    }
    const xmlTargets = Object.keys(zip.files).filter(
      (name) =>
        name === "word/document.xml" ||
        /^word\/header\d*\.xml$/.test(name) ||
        /^word\/footer\d*\.xml$/.test(name)
    );
    const parts: string[] = [];
    for (const fileName of xmlTargets) {
      const fileObj = zip.file(fileName);
      if (!fileObj) continue;
      const xml = await fileObj.async("string");
      const res = transformOfficeXmlParagraphs(xml, "w:p", "w:t", (txt) => txt);
      parts.push(...res.extractedTexts);
    }
    extractedText = parts.join("\n");
  } else if (format === "pptx") {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new FileValidationError(
        "Unable to extract information from this file. Please try another file.",
        "CorruptedOrInvalidFile",
        400
      );
    }
    const xmlTargets = Object.keys(zip.files)
      .filter(
        (name) =>
          /^ppt\/slides\/slide\d+\.xml$/.test(name) ||
          /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)
      )
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const sections: string[] = [];
    for (const fileName of xmlTargets) {
      const fileObj = zip.file(fileName);
      if (!fileObj) continue;
      const xml = await fileObj.async("string");
      const res = transformOfficeXmlParagraphs(xml, "a:p", "a:t", (txt) => txt);
      if (res.extractedTexts.length > 0) {
        const labelMatch = /(?:slide|notesSlide)(\d+)\.xml$/.exec(fileName);
        const label = fileName.includes("notesSlides")
          ? `[Slide ${labelMatch?.[1] || ""} Notes]`
          : `[Slide ${labelMatch?.[1] || ""}]`;
        sections.push(`${label}\n${res.extractedTexts.join("\n")}`);
      }
    }
    extractedText = sections.join("\n\n");
  } else if (format === "jpg" || format === "jpeg" || format === "png") {
    const normalizedPng = await sharp(buffer).rotate().png().toBuffer();
    const worker = await createWorker("eng");
    try {
      const result = await worker.recognize(normalizedPng);
      extractedText = (result.data.text || "").trim();
      ocrUsed = true;
    } finally {
      await worker.terminate();
    }
  } else {
    const extracted = await extractPdfPages(buffer, enableOcr);
    ocrUsed = extracted.ocrUsed;
    extractedText = extracted.pages
      .map((pageText, idx) =>
        extracted.pages.length > 1 ? `[Page ${idx + 1}]\n${pageText}` : pageText
      )
      .join("\n\n");
  }

  if (!extractedText.trim()) {
    throw new FileValidationError(
      "Unable to extract information from this file. Please try another file.",
      "EmptyDocument",
      400
    );
  }

  return { extractedText: extractedText.trim(), ocrUsed };
}
