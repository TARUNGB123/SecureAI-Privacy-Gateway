import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import http from "node:http";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";

const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "privacy-gw-test-"));
process.env.SQLITE_DB_PATH = path.join(tempDbDir, "test_gateway.db");

import { createApp } from "../server.ts";
import { resetDatabaseForTests, updatePrivacySettings } from "../server/database.ts";
import { getStateManager } from "../server/stateManager.ts";

let server: http.Server;
let baseUrl: string;
let userAToken = "";
let userBToken = "";

async function buildSampleDocx(paragraphs: string[], tableRows: string[][] = []): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  const pXml = paragraphs
    .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
    .join("");
  const tblXml =
    tableRows.length > 0
      ? `<w:tbl>${tableRows
          .map(
            (row) =>
              `<w:tr>${row
                .map((cell) => `<w:tc><w:p><w:r><w:t>${cell}</w:t></w:r></w:p></w:tc>`)
                .join("")}</w:tr>`
          )
          .join("")}</w:tbl>`
      : "";

  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${pXml}${tblXml}</w:body>
</w:document>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function buildSamplePptx(slides: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
</Types>`
  );
  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"></p:presentation>`
  );
  slides.forEach((text, i) => {
    zip.file(
      `ppt/slides/slide${i + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`
    );
  });
  return zip.generateAsync({ type: "nodebuffer" });
}

async function buildSampleXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Customers");
  sheet.addRow(["Customer Name", "Email", "PAN", "Aadhaar"]);
  sheet.addRow(["Rahul Sharma", "rahul.sharma@gmail.com", "ABCDE1234F", "2345 6789 0123"]);
  sheet.addRow(["Priya Patel", "priya.patel@outlook.com", "PQRST5678L", "3456 7890 1234"]);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

async function buildSampleTextPdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(text, { x: 50, y: 720, size: 12, font });
  return Buffer.from(await doc.save());
}

async function buildScannedImagePdf(lines: string[]): Promise<Buffer> {
  const svgLines = lines
    .map(
      (line, idx) =>
        `<text x="36" y="${70 + idx * 46}" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" fill="#000000">${line}</text>`
    )
    .join("");
  const svg = `<svg width="960" height="320" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#ffffff"/>
    ${svgLines}
  </svg>`;
  const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 400]);
  const pngImage = await doc.embedPng(pngBuffer);
  page.drawImage(pngImage, { x: 20, y: 120, width: 560, height: 186 });
  return Buffer.from(await doc.save());
}

async function uploadDocument(
  filename: string,
  buffer: Buffer,
  token: string,
  endpoint = "/api/documents/anonymize",
  fieldName = "files",
  extraFields: Record<string, string> = {}
) {
  const form = new FormData();
  form.append(fieldName, new Blob([new Uint8Array(buffer)]), filename);
  for (const [k, v] of Object.entries(extraFields)) {
    form.append(k, v);
  }
  return fetch(`${baseUrl}${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

test.before(async () => {
  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Register User A & User B
  const regA = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Alice Admin",
      email: "alice@enterprise.test",
      password: "StrongPassword!123",
    }),
  });
  assert.equal(regA.status, 201);
  userAToken = (await regA.json()).token;

  const regB = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Bob Analyst",
      email: "bob@enterprise.test",
      password: "StrongPassword!456",
    }),
  });
  assert.equal(regB.status, 201);
  userBToken = (await regB.json()).token;
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  resetDatabaseForTests();
  fs.rmSync(tempDbDir, { recursive: true, force: true });
});

test("1. Repeated entities & multiple entities of same category use consistent placeholders", async () => {
  const text =
    "Hi, I am Rahul Sharma (rahul.sharma@gmail.com). Rahul Sharma also referred Priya Patel (PAN: ABCDE1234F, Aadhaar: 2345 6789 0123).";

  const anonRes = await fetch(`${baseUrl}/api/anonymize`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({ text }),
  });
  assert.equal(anonRes.status, 200);
  const anon = await anonRes.json();

  assert.equal(anon.anonymized_text.includes("Rahul Sharma"), false);
  assert.equal(anon.anonymized_text.includes("Priya Patel"), false);
  assert.equal(anon.anonymized_text.includes("ABCDE1234F"), false);
  assert.equal(anon.anonymized_text.includes("2345 6789 0123"), false);

  // Rahul Sharma repeated twice should share [PERSON_1]
  const person1Matches = anon.anonymized_text.match(/\[PERSON_1\]/g) || [];
  assert.equal(person1Matches.length, 2);
  assert.equal(anon.anonymized_text.includes("[PERSON_2]"), true);

  // Authorized restore returns exact original
  const restoreRes = await fetch(`${baseUrl}/api/deanonymize`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      request_id: anon.request_id,
      text: anon.anonymized_text,
    }),
  });
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assert.equal(restored.original_text, text);
});

test("2. TXT, CSV, XLSX, DOCX, PPTX, and PDF anonymization + download + restoration", async () => {
  const txtBuf = Buffer.from(
    "Customer: Rahul Sharma\nEmail: rahul.sharma@gmail.com\nPAN: ABCDE1234F\nPhone: +91-9876543210",
    "utf8"
  );
  const csvBuf = Buffer.from(
    "Name,Email,SSN,Aadhaar\nJohn Smith,john.smith@company.com,123-45-6789,2345 6789 0123\n",
    "utf8"
  );
  const xlsxBuf = await buildSampleXlsx();
  const docxBuf = await buildSampleDocx(
    ["Agreement between Amit Verma (amit.verma@company.com) and Sunita Reddy."],
    [["PAN", "ABCDE1234F"], ["IFSC", "HDFC0001234"]]
  );
  const pptxBuf = await buildSamplePptx([
    "Slide 1: Applicant Priya Patel (priya.patel@outlook.com)",
    "Slide 2: Follow-up for Priya Patel phone 8765432109",
  ]);
  const pdfBuf = await buildSampleTextPdf(
    "Patient John Smith SSN 123-45-6789 Email john@example.com"
  );

  const cases: Array<{ name: string; buf: Buffer; expectedSecret: string }> = [
    { name: "report.txt", buf: txtBuf, expectedSecret: "ABCDE1234F" },
    { name: "records.csv", buf: csvBuf, expectedSecret: "123-45-6789" },
    { name: "customers.xlsx", buf: xlsxBuf, expectedSecret: "rahul.sharma@gmail.com" },
    { name: "contract.docx", buf: docxBuf, expectedSecret: "HDFC0001234" },
    { name: "deck.pptx", buf: pptxBuf, expectedSecret: "priya.patel@outlook.com" },
    { name: "patient.pdf", buf: pdfBuf, expectedSecret: "123-45-6789" },
  ];

  for (const c of cases) {
    const upRes = await uploadDocument(c.name, c.buf, userAToken);
    assert.equal(upRes.status, 200, `Upload failed for ${c.name}`);
    const upJson = await upRes.json();
    const item = upJson.results[0];
    assert.equal(item.status, "success", `Processing failed for ${c.name}: ${item.error}`);
    assert.ok(item.entity_count >= 2, `Expected >= 2 entities in ${c.name}`);
    assert.equal(item.anonymized_preview.includes(c.expectedSecret), false);

    // Download anonymized document
    const dlRes = await fetch(`${baseUrl}${item.download_url}`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(dlRes.status, 200);
    const anonFileBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.ok(anonFileBuf.length > 0);

    // Restore uploaded anonymized document
    const restoreRes = await uploadDocument(
      `anon_${c.name}`,
      anonFileBuf,
      userAToken,
      "/api/documents/restore",
      "file",
      { request_id: item.request_id, document_id: item.document_id }
    );
    assert.equal(restoreRes.status, 200, `Restore failed for ${c.name}`);
    const restoreJson = await restoreRes.json();
    assert.equal(restoreJson.status, "success");
    assert.equal(
      restoreJson.restored_preview.includes(c.expectedSecret),
      true,
      `Expected restored secret ${c.expectedSecret} in ${c.name}`
    );
  }
});

test("3. Scanned PDF OCR detection and anonymization", async () => {
  const scannedPdf = await buildScannedImagePdf([
    "Applicant: Rahul Sharma",
    "Email: rahul.sharma@gmail.com",
    "PAN: ABCDE1234F",
  ]);
  const res = await uploadDocument("scanned_id.pdf", scannedPdf, userAToken);
  assert.equal(res.status, 200);
  const data = await res.json();
  const item = data.results[0];
  assert.equal(item.status, "success");
  assert.equal(item.ocr_used, true);
  assert.ok(item.entity_count >= 1);
  assert.equal(item.anonymized_preview.includes("ABCDE1234F"), false);
});

test("4. Empty, corrupted, unsupported, and oversized document handling", async () => {
  // Empty TXT
  const emptyRes = await uploadDocument("empty.txt", Buffer.alloc(0), userAToken);
  assert.equal((await emptyRes.json()).results[0].error_category, "EmptyDocument");

  // Corrupted PDF
  const badPdfRes = await uploadDocument(
    "bad.pdf",
    Buffer.from("NOT_A_PDF_HEADER"),
    userAToken
  );
  assert.equal((await badPdfRes.json()).results[0].error_category, "CorruptedOrInvalidFile");

  // Unsupported extension
  const exeRes = await uploadDocument(
    "malware.exe",
    Buffer.from("MZ90"),
    userAToken
  );
  assert.equal((await exeRes.json()).results[0].error_category, "UnsupportedFileType");

  // Size limit enforcement (temporarily lower max_upload_mb to 1 MB and upload 1.2 MB)
  updatePrivacySettings({ max_upload_mb: 1 });
  const bigBuf = Buffer.from("A".repeat(1250 * 1024), "utf8");
  const bigRes = await uploadDocument("large.txt", bigBuf, userAToken);
  assert.equal((await bigRes.json()).results[0].error_category, "FileTooLarge");
  updatePrivacySettings({ max_upload_mb: 15 });

  // Large multi-KB valid document succeeds
  const validLarge = Buffer.from(
    Array.from({ length: 250 }, (_, i) => `Line ${i}: User Rahul Sharma email rahul${i}@example.com`).join("\n"),
    "utf8"
  );
  const largeOk = await uploadDocument("bulk_valid.txt", validLarge, userAToken);
  const largeItem = (await largeOk.json()).results[0];
  assert.equal(largeItem.status, "success");
  assert.ok(largeItem.entity_count >= 250);
});

test("5. Unauthorized restoration, cross-user & cross-document isolation, and TTL expiration", async () => {
  const upRes = await uploadDocument(
    "secret.txt",
    Buffer.from("Confidential PAN ABCDE1234F for Rahul Sharma", "utf8"),
    userAToken
  );
  const item = (await upRes.json()).results[0];

  const dlRes = await fetch(`${baseUrl}${item.download_url}`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  const anonBuf = Buffer.from(await dlRes.arrayBuffer());

  // 1) Unauthenticated restoration -> 401
  const noAuthRes = await fetch(`${baseUrl}/api/deanonymize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: item.request_id, text: "[IN_PAN_1]" }),
  });
  assert.equal(noAuthRes.status, 401);

  // 2) Cross-user restoration attempt -> 403
  const crossUserRestore = await uploadDocument(
    "secret_anon.txt",
    anonBuf,
    userBToken,
    "/api/documents/restore",
    "file",
    { request_id: item.request_id }
  );
  assert.equal(crossUserRestore.status, 403);

  // 3) Cross-user download attempt -> 403
  const crossUserDl = await fetch(`${baseUrl}${item.download_url}`, {
    headers: { Authorization: `Bearer ${userBToken}` },
  });
  assert.equal(crossUserDl.status, 403);

  // 4) Cross-document mapping mismatch -> 403
  const crossDocRestore = await uploadDocument(
    "secret_anon.txt",
    anonBuf,
    userAToken,
    "/api/documents/restore",
    "file",
    { request_id: item.request_id, document_id: "doc_wrong_document_id" }
  );
  assert.equal(crossDocRestore.status, 403);

  // 5) Expired TTL mapping fails cleanly
  const stateManager = getStateManager();
  const expiredReqId = stateManager.generateRequestId();
  stateManager.storeMapping(
    expiredReqId,
    { "[IN_PAN_1]": "ABCDE1234F" },
    { userId: "usr_fake", ttlOverrideSeconds: -5 }
  );
  const expiredLookup = stateManager.retrieveMappingAuthorized(expiredReqId, "usr_fake");
  assert.equal(expiredLookup.status, "expired");
});

test("6. Audit logs capture all operations without leaking raw PII or secrets", async () => {
  const logsRes = await fetch(`${baseUrl}/api/audit-logs?limit=200`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  assert.equal(logsRes.status, 200);
  const data = await logsRes.json();
  assert.ok(data.total >= 10);

  const serialized = JSON.stringify(data.logs);
  // Ensure raw PII values never appear in audit logs
  assert.equal(serialized.includes("ABCDE1234F"), false);
  assert.equal(serialized.includes("2345 6789 0123"), false);
  assert.equal(serialized.includes("rahul.sharma@gmail.com"), false);
  assert.equal(serialized.includes("StrongPassword"), false);

  // Verify CSV export endpoint works
  const csvRes = await fetch(`${baseUrl}/api/audit-logs/export`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.ok(csvText.startsWith("audit_id,timestamp,user_id,operation_type"));
  assert.equal(csvText.includes("ABCDE1234F"), false);

  // Verify dashboard metrics reflect real DB counts
  const metricsRes = await fetch(`${baseUrl}/api/dashboard/metrics`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  assert.equal(metricsRes.status, 200);
  const metrics = await metricsRes.json();
  assert.ok(metrics.total_requests >= 10);
  assert.ok(metrics.total_documents_processed >= 7);
  assert.ok(metrics.blocked_operations >= 3);
});

test("7. JPG, JPEG, and PNG image uploads, OCR anonymization, download, and validation", async () => {
  const svg = `
    <svg width="900" height="240" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="36" y="70" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" fill="#111111">Applicant: Rahul Sharma</text>
      <text x="36" y="130" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" fill="#111111">Email: rahul.sharma@gmail.com</text>
      <text x="36" y="190" font-family="DejaVu Sans, Arial, sans-serif" font-size="28" fill="#111111">PAN: ABCDE1234F</text>
    </svg>
  `;

  const jpgBuf = await sharp(Buffer.from(svg)).jpeg({ quality: 95 }).toBuffer();
  const jpegBuf = await sharp(Buffer.from(svg)).jpeg({ quality: 95 }).toBuffer();
  const pngBuf = await sharp(Buffer.from(svg)).png().toBuffer();

  for (const imgCase of [
    { name: "id_card.jpg", buf: jpgBuf, ext: "jpg", expectedMime: "image/jpeg" },
    { name: "scan_doc.jpeg", buf: jpegBuf, ext: "jpeg", expectedMime: "image/jpeg" },
    { name: "badge.png", buf: pngBuf, ext: "png", expectedMime: "image/png" },
  ]) {
    const upRes = await uploadDocument(imgCase.name, imgCase.buf, userAToken);
    assert.equal(upRes.status, 200);
    const upJson = await upRes.json();
    const item = upJson.results[0];
    assert.equal(item.status, "success", `Failed for ${imgCase.name}: ${item.error}`);
    assert.equal(item.file_format, imgCase.ext);
    assert.equal(item.ocr_used, true);
    assert.ok(item.entity_count >= 1, `Expected PII detected in ${imgCase.name}`);
    assert.equal(item.anonymized_preview.includes("ABCDE1234F"), false);

    // Download anonymized image and verify valid image format & header
    const dlRes = await fetch(`${baseUrl}${item.download_url}`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.ok((dlRes.headers.get("content-type") || "").includes(imgCase.expectedMime));
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    const dlMeta = await sharp(dlBuf).metadata();
    assert.ok((dlMeta.width || 0) > 0 && (dlMeta.height || 0) > 0);

    // Restore endpoint accepts anonymized image cleanly
    const restoreRes = await uploadDocument(
      `anon_${imgCase.name}`,
      dlBuf,
      userAToken,
      "/api/documents/restore",
      "file",
      { request_id: item.request_id, document_id: item.document_id }
    );
    assert.equal(restoreRes.status, 200);
    const restoreJson = await restoreRes.json();
    assert.equal(restoreJson.status, "success");
    assert.equal(restoreJson.content_type, imgCase.expectedMime);
  }

  // Unsupported image format (.webp)
  const webpBuf = await sharp(Buffer.from(svg)).webp().toBuffer();
  const webpRes = await uploadDocument("photo.webp", webpBuf, userAToken);
  const webpItem = (await webpRes.json()).results[0];
  assert.equal(webpItem.error_category, "UnsupportedFileType");
  assert.ok(webpItem.error.includes("Please upload a JPG, JPEG, or PNG image."));

  // Empty PNG (0 bytes)
  const emptyPngRes = await uploadDocument("empty.png", Buffer.alloc(0), userAToken);
  assert.equal((await emptyPngRes.json()).results[0].error_category, "EmptyDocument");

  // Corrupted JPG & PNG
  const badJpgRes = await uploadDocument("corrupt.jpg", Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]), userAToken);
  assert.equal((await badJpgRes.json()).results[0].error_category, "CorruptedOrInvalidFile");
  const badPngRes = await uploadDocument("corrupt.png", Buffer.from("NOT_A_PNG"), userAToken);
  assert.equal((await badPngRes.json()).results[0].error_category, "CorruptedOrInvalidFile");

  // Large image exceeding max_upload_mb
  updatePrivacySettings({ max_upload_mb: 1 });
  const oversizedBuf = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(1200 * 1024, 0xab),
  ]);
  const bigImgRes = await uploadDocument("huge_photo.jpg", oversizedBuf, userAToken);
  assert.equal((await bigImgRes.json()).results[0].error_category, "FileTooLarge");
  updatePrivacySettings({ max_upload_mb: 15 });
});

test("8. Protected AI Chat multi-file & image protection, consistent placeholders, and error handling", async () => {
  // 1) Multi-file upload (PDF + CSV + PNG) sharing consistent placeholders
  const pdfBuf = await buildSampleTextPdf(
    "Report: Rahul Sharma scored 85 marks in Mathematics. Rahul Sharma PAN: ABCDE1234F."
  );
  const csvBuf = Buffer.from(
    "Name,Email,Score\nRahul Sharma,rahul.sharma@gmail.com,85\n",
    "utf8"
  );
  const pngSvg = `
    <svg width="780" height="160" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="24" y="65" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" fill="#111111">Student: Rahul Sharma</text>
      <text x="24" y="115" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" fill="#111111">Phone: +91-9876543210</text>
    </svg>
  `;
  const pngBuf = await sharp(Buffer.from(pngSvg)).png().toBuffer();

  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(pdfBuf)]), "medical_report.pdf");
  form.append("files", new Blob([new Uint8Array(csvBuf)]), "scores.csv");
  form.append("files", new Blob([new Uint8Array(pngBuf)]), "id_badge.png");

  const protectRes = await fetch(`${baseUrl}/api/chat/protect-files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${userAToken}` },
    body: form,
  });
  assert.equal(protectRes.status, 200);
  const protectJson = await protectRes.json();
  assert.ok(protectJson.mapping_request_id);
  assert.equal(protectJson.files.length, 3);

  for (const f of protectJson.files) {
    assert.equal(f.status, "protected", `Expected protected status for ${f.filename}: ${f.error}`);
    assert.ok(f.detected_count >= 1);
    assert.equal(f.detected_count, f.anonymized_count);
    assert.equal(f.protected_text.includes("Rahul Sharma"), false);
    assert.equal(f.protected_text.includes("ABCDE1234F"), false);
    assert.equal(f.protected_text.includes("rahul.sharma@gmail.com"), false);
  }

  // Same entity across all 3 files uses the SAME placeholder ([PERSON_1])
  assert.equal(protectJson.files[0].protected_text.includes("[PERSON_1]"), true);
  assert.equal(protectJson.files[1].protected_text.includes("[PERSON_1]"), true);
  assert.equal(protectJson.files[2].protected_text.includes("[PERSON_1]"), true);

  // 2) Send prompt referencing Rahul Sharma + protected document context to /api/chat
  const chatRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      message: "What marks did Rahul Sharma get in Mathematics?",
      mapping_request_id: protectJson.mapping_request_id,
      attached_documents: protectJson.files.map(
        (f: { filename: string; file_format: string; protected_text: string }) => ({
          filename: f.filename,
          file_format: f.file_format,
          protected_text: f.protected_text,
        })
      ),
    }),
  });
  const chatJson = await chatRes.json();
  // Regardless of whether GEMINI_API_KEY is configured (200 or 503), anonymized_message is verified PII-free
  assert.ok(chatRes.status === 200 || chatRes.status === 503);
  assert.ok(chatJson.anonymized_message);
  assert.equal(chatJson.anonymized_message.includes("Rahul Sharma"), false);
  assert.equal(chatJson.anonymized_message.includes("ABCDE1234F"), false);
  assert.equal(chatJson.anonymized_message.includes("rahul.sharma@gmail.com"), false);
  // Both context AND prompt share [PERSON_1]
  const p1Count = (chatJson.anonymized_message.match(/\[PERSON_1\]/g) || []).length;
  assert.ok(p1Count >= 4, `Expected [PERSON_1] across documents and prompt, got ${p1Count}`);

  // 3) Cross-user mapping access denied -> 403
  const crossUserChat = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${userBToken}`,
    },
    body: JSON.stringify({
      message: "Summarize this document",
      mapping_request_id: protectJson.mapping_request_id,
      attached_documents: [
        {
          filename: "medical_report.pdf",
          file_format: "pdf",
          protected_text: protectJson.files[0].protected_text,
        },
      ],
    }),
  });
  assert.equal(crossUserChat.status, 403);

  // 4) Document-specific question with no uploaded files -> "Please upload a document first."
  const noDocRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      message: "Summarize this document in 5 points.",
    }),
  });
  assert.equal(noDocRes.status, 400);
  assert.equal((await noDocRes.json()).message, "Please upload a document first.");

  // 5) Unsupported & unreadable files in /api/chat/protect-files
  const badForm = new FormData();
  badForm.append("files", new Blob([Buffer.from("MZ")]), "script.exe");
  badForm.append("files", new Blob([Buffer.from("BADPDF")]), "broken.pdf");
  const badRes = await fetch(`${baseUrl}/api/chat/protect-files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${userAToken}` },
    body: badForm,
  });
  assert.equal(badRes.status, 200);
  const badJson = await badRes.json();
  assert.equal(
    badJson.files[0].error,
    "Unsupported file type. Please upload PDF, DOCX, TXT, CSV, XLSX, PPTX, JPG, JPEG, or PNG."
  );
  assert.equal(
    badJson.files[1].error,
    "Unable to extract information from this file. Please try another file."
  );
});
