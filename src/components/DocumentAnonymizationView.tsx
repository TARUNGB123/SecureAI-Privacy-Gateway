import React, { useEffect, useRef, useState } from "react";
import { Download, Upload, X } from "lucide-react";
import type { DocumentProcessItem } from "../types.ts";

interface DocumentAnonymizationViewProps {
  token: string;
  maxUploadMb: number;
  onActivityLogged: () => void;
  onSelectForRestore: (requestId: string, documentId: string) => void;
}

interface QueuedFileItem {
  id: string;
  file: File;
  previewUrl: string | null;
}

const ALLOWED_EXTENSIONS = new Set([
  "pdf",
  "docx",
  "txt",
  "csv",
  "xlsx",
  "pptx",
  "jpg",
  "jpeg",
  "png",
]);
const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png"]);
const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/pjpeg",
  "image/png",
]);
const OTHER_IMAGE_EXTENSIONS = new Set([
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

function getExtension(filename: string): string {
  const parts = filename.toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() || "" : "";
}

function checkImageReadable(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0);
    img.onerror = () => resolve(false);
    img.src = url;
  });
}

export function DocumentAnonymizationView({
  token,
  maxUploadMb,
  onActivityLogged,
  onSelectForRestore,
}: DocumentAnonymizationViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const [selectedFiles, setSelectedFiles] = useState<QueuedFileItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<DocumentProcessItem[]>([]);
  const [resultImagePreviews, setResultImagePreviews] = useState<
    Record<string, { uploadedUrl?: string; anonymizedUrl?: string }>
  >({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const u of urls) {
        URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, []);

  function trackUrl(url: string): string {
    objectUrlsRef.current.add(url);
    return url;
  }

  function releaseUrl(url: string | null | undefined) {
    if (!url) return;
    URL.revokeObjectURL(url);
    objectUrlsRef.current.delete(url);
  }

  async function appendFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const incoming = Array.from(fileList);
    const maxBytes = maxUploadMb * 1024 * 1024;
    const validItems: QueuedFileItem[] = [];
    const errors: string[] = [];

    for (const file of incoming) {
      const ext = getExtension(file.name);
      const mime = (file.type || "").toLowerCase();

      if (!ALLOWED_EXTENSIONS.has(ext)) {
        if (mime.startsWith("image/") || OTHER_IMAGE_EXTENSIONS.has(ext)) {
          errors.push(`Unsupported image '${file.name}'. Please upload a JPG, JPEG, or PNG image.`);
        } else {
          errors.push(
            `Unsupported file format '${file.name}'. Please upload a JPG, JPEG, or PNG image, or a supported document (PDF, DOCX, TXT, CSV, XLSX, PPTX).`
          );
        }
        continue;
      }

      if (IMAGE_EXTENSIONS.has(ext) && mime && !ALLOWED_IMAGE_MIMES.has(mime)) {
        errors.push(`Invalid image format for '${file.name}'. Please upload a JPG, JPEG, or PNG image.`);
        continue;
      }

      if (file.size === 0) {
        errors.push(`File '${file.name}' is empty (0 bytes) and cannot be processed.`);
        continue;
      }

      if (file.size > maxBytes) {
        errors.push(`File '${file.name}' exceeds the maximum upload size of ${maxUploadMb} MB.`);
        continue;
      }

      let previewUrl: string | null = null;
      if (IMAGE_EXTENSIONS.has(ext)) {
        const candidateUrl = URL.createObjectURL(file);
        const readable = await checkImageReadable(candidateUrl);
        if (!readable) {
          URL.revokeObjectURL(candidateUrl);
          errors.push(
            `Image '${file.name}' is corrupted or unreadable. Please upload a valid JPG, JPEG, or PNG image.`
          );
          continue;
        }
        previewUrl = trackUrl(candidateUrl);
      }

      validItems.push({
        id: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl,
      });
    }

    if (validItems.length > 0) {
      setSelectedFiles((prev) => {
        const combined = [...prev, ...validItems];
        const kept = combined.slice(0, 10);
        for (const dropped of combined.slice(10)) {
          releaseUrl(dropped.previewUrl);
        }
        return kept;
      });
    }

    if (errors.length > 0) {
      setError(errors[0]);
    } else if (validItems.length > 0) {
      setError(null);
    }
  }

  function removeFile(index: number) {
    setSelectedFiles((prev) => {
      const target = prev[index];
      if (target) releaseUrl(target.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  }

  function clearQueue() {
    setSelectedFiles((prev) => {
      for (const item of prev) {
        releaseUrl(item.previewUrl);
      }
      return [];
    });
  }

  async function handleProcessDocuments() {
    if (selectedFiles.length === 0) {
      setError("Please add one or more documents or images to anonymize.");
      return;
    }

    setProcessing(true);
    setError(null);

    const pendingPreviews = selectedFiles.map((item) => ({
      name: item.file.name,
      previewUrl: item.previewUrl,
    }));

    try {
      const formData = new FormData();
      for (const item of selectedFiles) {
        formData.append("files", item.file);
      }

      const res = await fetch("/api/documents/anonymize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      const data = await res.json();
      onActivityLogged();

      if (!res.ok) {
        setError(data.message || "Document upload failed.");
        return;
      }

      const nextResults: DocumentProcessItem[] = data.results || [];

      // Release prior result image URLs cleanly
      setResultImagePreviews((prev) => {
        for (const entry of Object.values(prev)) {
          releaseUrl(entry.uploadedUrl);
          releaseUrl(entry.anonymizedUrl);
        }
        return {};
      });

      const nextPreviewMap: Record<string, { uploadedUrl?: string; anonymizedUrl?: string }> = {};
      await Promise.all(
        nextResults.map(async (item, idx) => {
          const matchedQueue = pendingPreviews[idx];
          const isImg = IMAGE_EXTENSIONS.has((item.file_format || "").toLowerCase());
          if (!isImg || item.status !== "success") {
            if (matchedQueue?.previewUrl) releaseUrl(matchedQueue.previewUrl);
            return;
          }

          let anonymizedUrl: string | undefined;
          if (item.download_url) {
            try {
              const imgRes = await fetch(item.download_url, {
                headers: { Authorization: `Bearer ${token}` },
              });
              if (imgRes.ok) {
                const blob = await imgRes.blob();
                anonymizedUrl = trackUrl(URL.createObjectURL(blob));
              }
            } catch {
              // Ignore preview fetch failure; download button still works
            }
          }

          nextPreviewMap[item.document_id] = {
            uploadedUrl: matchedQueue?.previewUrl || undefined,
            anonymizedUrl,
          };
        })
      );

      setResultImagePreviews(nextPreviewMap);
      setResults(nextResults);
      setSelectedFiles([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error during upload.");
    } finally {
      setProcessing(false);
    }
  }

  async function handleDownload(item: DocumentProcessItem) {
    if (!item.download_url) return;
    setDownloadingId(item.document_id);
    setError(null);

    try {
      const res = await fetch(item.download_url, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData.message || "Failed to download anonymized document.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dotIdx = item.filename.lastIndexOf(".");
      const base = dotIdx > 0 ? item.filename.slice(0, dotIdx) : item.filename;
      a.href = url;
      a.download = `${base}_anonymized.${item.file_format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Document Anonymization</h1>
          <p className="page-subtitle">
            Upload PDF (with Tesseract OCR for scanned pages), DOCX, TXT, CSV, XLSX, PPTX, or JPG/JPEG/PNG images up to {maxUploadMb} MB each.
          </p>
        </div>
      </div>

      <div className="surface">
        <div
          className={`dropzone ${dragging ? "dragging" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            appendFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              fileInputRef.current?.click();
            }
          }}
        >
          <Upload size={24} style={{ color: "var(--text-secondary)", marginBottom: 8 }} />
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            Drag and drop documents here, or click to select files
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
            Supported: .pdf, .docx, .txt, .csv, .xlsx, .pptx, .jpg, .jpeg, .png · Max 10 files per batch · AES-256-GCM encrypted mapping storage
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.csv,.xlsx,.pptx,.jpg,.jpeg,.png,image/jpeg,image/jpg,image/png"
            style={{ display: "none" }}
            onChange={(e) => {
              appendFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>

        {selectedFiles.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
              Queued Documents ({selectedFiles.length})
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Filename</th>
                    <th className="num">Size</th>
                    <th style={{ width: 60 }}>Remove</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedFiles.map((item, idx) => (
                    <tr key={item.id}>
                      <td>
                        <div>{item.file.name}</div>
                        {item.previewUrl && (
                          <div style={{ marginTop: 8 }}>
                            <img
                              src={item.previewUrl}
                              alt={`Preview of ${item.file.name}`}
                              style={{
                                maxWidth: 220,
                                maxHeight: 140,
                                objectFit: "contain",
                                borderRadius: 4,
                                border: "1px solid var(--border)",
                                background: "var(--surface-2)",
                                display: "block",
                              }}
                            />
                          </div>
                        )}
                      </td>
                      <td className="num">{(item.file.size / 1024).toFixed(1)} KB</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: "4px 8px", minHeight: 28 }}
                          onClick={() => removeFile(idx)}
                          aria-label={`Remove ${item.file.name}`}
                        >
                          <X size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: 14, display: "flex", gap: 10 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleProcessDocuments}
                disabled={processing}
              >
                {processing ? "Extracting & Anonymizing..." : "Anonymize Uploaded Documents"}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={clearQueue}
                disabled={processing}
              >
                Clear Queue
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="alert alert-error" style={{ marginTop: 14 }} role="alert">
            {error}
          </div>
        )}
      </div>

      {results.length > 0 && (
        <div className="surface" style={{ marginTop: 20 }}>
          <h2 className="section-heading">Processing Results ({results.length})</h2>
          {results.map((item) => {
            const imgPreview = resultImagePreviews[item.document_id];
            return (
              <div key={item.document_id} style={{ padding: "14px 0", borderBottom: "1px solid var(--border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14.5 }}>
                      {item.filename}
                    </div>
                    <div className="meta-inline" style={{ marginTop: 4 }}>
                      <span>Format: {item.file_format.toUpperCase()}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">{(item.file_size_bytes / 1024).toFixed(1)} KB</span>
                      <span aria-hidden="true">·</span>
                      <span className={`status-text ${item.status === "success" ? "status-success" : "status-failed"}`}>
                        {item.status === "success" ? "Success" : `Failed (${item.error_category || "Error"})`}
                      </span>
                      {item.ocr_used && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Tesseract OCR Applied</span>
                        </>
                      )}
                    </div>
                  </div>

                  {item.status === "success" && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-accent"
                        onClick={() => handleDownload(item)}
                        disabled={downloadingId === item.document_id}
                      >
                        <Download size={15} />
                        {downloadingId === item.document_id
                          ? "Downloading..."
                          : `Download Anonymized .${item.file_format.toUpperCase()}`}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => onSelectForRestore(item.request_id, item.document_id)}
                      >
                        Use in Restoration
                      </button>
                    </div>
                  )}
                </div>

                {item.status === "failed" ? (
                  <div className="alert alert-error" style={{ marginTop: 10, marginBottom: 0 }}>
                    {item.error}
                  </div>
                ) : (
                  <div style={{ marginTop: 12 }}>
                    <div className="meta-inline" style={{ marginBottom: 10 }}>
                      <span>
                        Request ID: <code className="mono">{item.request_id}</code>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Document ID: <code className="mono">{item.document_id}</code>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">
                        Total Entities Anonymized: <strong>{item.entity_count ?? 0}</strong>
                      </span>
                    </div>

                    {item.category_counts && Object.keys(item.category_counts).length > 0 && (
                      <div className="meta-inline" style={{ marginBottom: 10 }}>
                        <strong style={{ color: "var(--text-primary)" }}>Categories:</strong>
                        {Object.entries(item.category_counts).map(([cat, count], i) => (
                          <span key={cat}>
                            {i > 0 ? " · " : ""}
                            <span className="mono">{cat}</span> ({count})
                          </span>
                        ))}
                      </div>
                    )}

                    {(imgPreview?.uploadedUrl || imgPreview?.anonymizedUrl) && (
                      <div className="grid-2" style={{ marginBottom: 12 }}>
                        {imgPreview.uploadedUrl && (
                          <div className="field" style={{ marginBottom: 0 }}>
                            <label>Uploaded Image Preview</label>
                            <img
                              src={imgPreview.uploadedUrl}
                              alt={`Uploaded ${item.filename}`}
                              style={{
                                maxWidth: "100%",
                                maxHeight: 240,
                                objectFit: "contain",
                                borderRadius: 4,
                                border: "1px solid var(--border)",
                                background: "var(--surface-2)",
                                display: "block",
                              }}
                            />
                          </div>
                        )}
                        {imgPreview.anonymizedUrl && (
                          <div className="field" style={{ marginBottom: 0 }}>
                            <label>Anonymized Image Preview</label>
                            <img
                              src={imgPreview.anonymizedUrl}
                              alt={`Anonymized ${item.filename}`}
                              style={{
                                maxWidth: "100%",
                                maxHeight: 240,
                                objectFit: "contain",
                                borderRadius: 4,
                                border: "1px solid var(--border)",
                                background: "var(--surface-2)",
                                display: "block",
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    <div className="grid-2">
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label>Extracted Content Preview</label>
                        <textarea rows={4} readOnly value={item.extracted_preview || ""} />
                      </div>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label>Anonymized Output Preview</label>
                        <textarea rows={4} readOnly value={item.anonymized_preview || ""} />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
