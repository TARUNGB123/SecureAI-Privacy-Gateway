import React, { useEffect, useState } from "react";
import { Download, Trash2 } from "lucide-react";
import type { MappingMetadata } from "../types.ts";

interface DocumentRestorationViewProps {
  token: string;
  initialRequestId?: string;
  initialDocumentId?: string;
  onActivityLogged: () => void;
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

export function DocumentRestorationView({
  token,
  initialRequestId = "",
  initialDocumentId = "",
  onActivityLogged,
}: DocumentRestorationViewProps) {
  const [file, setFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(initialRequestId);
  const [documentId, setDocumentId] = useState(initialDocumentId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoredData, setRestoredData] = useState<{
    restored_filename: string;
    content_type: string;
    restored_preview: string;
    file_base64: string;
  } | null>(null);

  const [mappings, setMappings] = useState<MappingMetadata[]>([]);
  const [loadingMappings, setLoadingMappings] = useState(false);

  useEffect(() => {
    if (initialRequestId) setRequestId(initialRequestId);
    if (initialDocumentId) setDocumentId(initialDocumentId);
  }, [initialRequestId, initialDocumentId]);

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  }, [imagePreviewUrl]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files?.[0] || null;
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
      setImagePreviewUrl(null);
    }

    if (!selected) {
      setFile(null);
      return;
    }

    const ext = getExtension(selected.name);
    const mime = (selected.type || "").toLowerCase();

    if (!ALLOWED_EXTENSIONS.has(ext)) {
      setFile(null);
      e.target.value = "";
      setError("Unsupported file format. Please upload a JPG, JPEG, or PNG image, or a supported document (PDF, DOCX, TXT, CSV, XLSX, PPTX).");
      return;
    }

    if (IMAGE_EXTENSIONS.has(ext) && mime && !ALLOWED_IMAGE_MIMES.has(mime)) {
      setFile(null);
      e.target.value = "";
      setError("Please upload a JPG, JPEG, or PNG image.");
      return;
    }

    if (selected.size === 0) {
      setFile(null);
      e.target.value = "";
      setError(`File '${selected.name}' is empty (0 bytes) and cannot be processed.`);
      return;
    }

    if (IMAGE_EXTENSIONS.has(ext)) {
      const candidateUrl = URL.createObjectURL(selected);
      const readable = await checkImageReadable(candidateUrl);
      if (!readable) {
        URL.revokeObjectURL(candidateUrl);
        setFile(null);
        e.target.value = "";
        setError(`Image '${selected.name}' is corrupted or unreadable. Please upload a JPG, JPEG, or PNG image.`);
        return;
      }
      setImagePreviewUrl(candidateUrl);
    }

    setError(null);
    setFile(selected);
  }

  async function fetchActiveMappings() {
    setLoadingMappings(true);
    try {
      const res = await fetch("/api/documents", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setMappings(
          (data.active_mappings || []).filter(
            (m: MappingMetadata) => m.source_type === "document"
          )
        );
      }
    } finally {
      setLoadingMappings(false);
    }
  }

  useEffect(() => {
    fetchActiveMappings();
  }, [token]);

  async function handleRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError("Please select the anonymized document file to restore.");
      return;
    }
    if (!requestId.trim()) {
      setError("Please enter the Request ID for the document.");
      return;
    }

    setLoading(true);
    setError(null);
    setRestoredData(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("request_id", requestId.trim());
      if (documentId.trim()) {
        formData.append("document_id", documentId.trim());
      }

      const res = await fetch("/api/documents/restore", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });

      const data = await res.json();
      onActivityLogged();

      if (!res.ok) {
        setError(data.message || "Document restoration failed.");
        return;
      }

      setRestoredData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error during restoration.");
    } finally {
      setLoading(false);
    }
  }

  function downloadRestoredFile() {
    if (!restoredData) return;
    const binary = atob(restoredData.file_base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: restoredData.content_type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = restoredData.restored_filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleRevokeMapping(targetRequestId: string) {
    const res = await fetch(`/api/mapping/${encodeURIComponent(targetRequestId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      fetchActiveMappings();
      onActivityLogged();
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Document Restoration</h1>
          <p className="page-subtitle">
            Restore anonymized documents locally using encrypted, user-isolated and document-bound mappings.
          </p>
        </div>
      </div>

      <div className="grid-2">
        <div className="surface">
          <h2 className="section-heading">Restore Anonymized Document</h2>
          <form onSubmit={handleRestore}>
            <div className="field">
              <label htmlFor="restore-file">Anonymized Document File</label>
              <input
                id="restore-file"
                type="file"
                accept=".pdf,.docx,.txt,.csv,.xlsx,.pptx,.jpg,.jpeg,.png,image/jpeg,image/jpg,image/png"
                onChange={handleFileSelect}
              />
              {imagePreviewUrl && file && (
                <div style={{ marginTop: 8 }}>
                  <img
                    src={imagePreviewUrl}
                    alt={`Preview of ${file.name}`}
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
            </div>

            <div className="field">
              <label htmlFor="restore-req-id">Request ID</label>
              <input
                id="restore-req-id"
                type="text"
                className="mono"
                value={requestId}
                onChange={(e) => setRequestId(e.target.value)}
                placeholder="e.g. 550e8400-e29b-41d4-a716-446655440000"
              />
            </div>

            <div className="field">
              <label htmlFor="restore-doc-id">Document ID (Optional Lock Verification)</label>
              <input
                id="restore-doc-id"
                type="text"
                className="mono"
                value={documentId}
                onChange={(e) => setDocumentId(e.target.value)}
                placeholder="e.g. doc_a1b2c3d4e5f6"
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? "Verifying & Restoring..." : "Restore Document"}
            </button>
          </form>

          {error && (
            <div className="alert alert-error" style={{ marginTop: 14 }} role="alert">
              {error}
            </div>
          )}

          {restoredData && (
            <div style={{ marginTop: 18 }}>
              <div className="alert alert-success">
                Document restored cleanly: <strong>{restoredData.restored_filename}</strong>
              </div>
              <button
                type="button"
                className="btn btn-accent"
                onClick={downloadRestoredFile}
                style={{ marginBottom: 12 }}
              >
                <Download size={15} />
                Download Restored Document
              </button>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Restored Content Preview</label>
                <textarea rows={5} readOnly value={restoredData.restored_preview} />
              </div>
            </div>
          )}
        </div>

        <div className="surface">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h2 className="section-heading" style={{ margin: 0 }}>
              Your Active Encrypted Document Mappings
            </h2>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={fetchActiveMappings}
              disabled={loadingMappings}
            >
              Refresh
            </button>
          </div>

          {mappings.length === 0 ? (
            <p style={{ color: "var(--text-muted)", margin: 0 }}>
              No active encrypted document mappings for your account. Anonymize a document to create a mapping.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th className="num">Entities</th>
                    <th>Expires</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {mappings.map((m) => (
                    <tr key={m.request_id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{m.document_filename || "Document"}</div>
                        <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                          {m.request_id}
                        </div>
                      </td>
                      <td className="num">{m.entity_count}</td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {new Date(m.expires_at).toLocaleTimeString()}
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: "4px 10px", minHeight: 30, fontSize: 12 }}
                            onClick={() => {
                              setRequestId(m.request_id);
                              setDocumentId(m.document_id || "");
                            }}
                          >
                            Select
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger"
                            style={{ padding: "4px 8px", minHeight: 30 }}
                            onClick={() => handleRevokeMapping(m.request_id)}
                            title="Revoke encrypted mapping"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
