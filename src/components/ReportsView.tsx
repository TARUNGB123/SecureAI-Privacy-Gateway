import React, { useState } from "react";
import { Download } from "lucide-react";
import type { DashboardMetrics } from "../types.ts";

interface ReportsViewProps {
  token: string;
  metrics: DashboardMetrics | null;
  onRefresh: () => void;
  onSelectForRestore: (requestId: string, documentId: string) => void;
}

export function ReportsView({
  token,
  metrics,
  onRefresh,
  onSelectForRestore,
}: ReportsViewProps) {
  const [error, setError] = useState<string | null>(null);

  async function handleDownload(documentId: string, filename: string, format: string) {
    setError(null);
    try {
      const res = await fetch(`/api/documents/${documentId}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.message || "Download unavailable.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dotIdx = filename.lastIndexOf(".");
      const base = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
      a.href = url;
      a.download = `${base}_anonymized.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download file.");
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">PII Detection Reports</h1>
          <p className="page-subtitle">
            Database-backed detection breakdowns across entity categories, document formats, and processed files.
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onRefresh}>
          Refresh Report
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="grid-3">
        <div className="surface">
          <h2 className="section-heading">PII Categories Detected</h2>
          {!metrics || metrics.category_breakdown.length === 0 ? (
            <p style={{ color: "var(--text-muted)", margin: 0 }}>No detections recorded yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th className="num">Events</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.category_breakdown.map((row) => (
                    <tr key={row.category}>
                      <td className="mono">{row.category}</td>
                      <td className="num">{row.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="surface">
          <h2 className="section-heading">Document Formats</h2>
          {!metrics || metrics.format_breakdown.length === 0 ? (
            <p style={{ color: "var(--text-muted)", margin: 0 }}>No documents processed yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Format</th>
                    <th className="num">Operations</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.format_breakdown.map((row) => (
                    <tr key={row.format}>
                      <td className="mono">{row.format}</td>
                      <td className="num">{row.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="surface">
          <h2 className="section-heading">Operations Breakdown</h2>
          {!metrics || metrics.operation_breakdown.length === 0 ? (
            <p style={{ color: "var(--text-muted)", margin: 0 }}>No operations logged yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Operation Type</th>
                    <th className="num">Count</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.operation_breakdown.map((row) => (
                    <tr key={row.operation}>
                      <td className="mono">{row.operation}</td>
                      <td className="num">{row.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="surface" style={{ marginTop: 20 }}>
        <h2 className="section-heading">Processed Document Reports</h2>
        {!metrics || metrics.recent_documents.length === 0 ? (
          <p style={{ color: "var(--text-muted)", margin: 0 }}>
            Upload and anonymize documents to generate detection reports.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Filename</th>
                  <th>Format</th>
                  <th>OCR</th>
                  <th className="num">Entities</th>
                  <th>Categories</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {metrics.recent_documents.map((doc) => (
                  <tr key={doc.document_id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{doc.filename}</div>
                      <div className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                        {doc.document_id}
                      </div>
                    </td>
                    <td className="mono">{doc.file_format.toUpperCase()}</td>
                    <td>{doc.ocr_used ? "Yes" : "No"}</td>
                    <td className="num">{doc.entity_count}</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {doc.categories.length > 0 ? doc.categories.join(", ") : "None"}
                    </td>
                    <td>
                      <span
                        className={`status-text ${
                          doc.status === "success" ? "status-success" : "status-failed"
                        }`}
                      >
                        {doc.status === "success" ? "Success" : "Failed"}
                      </span>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {new Date(doc.created_at).toLocaleString()}
                    </td>
                    <td>
                      {doc.status === "success" && (
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: "4px 8px", minHeight: 30, fontSize: 12 }}
                            onClick={() =>
                              handleDownload(doc.document_id, doc.filename, doc.file_format)
                            }
                            title="Download anonymized file"
                          >
                            <Download size={13} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: "4px 10px", minHeight: 30, fontSize: 12 }}
                            onClick={() =>
                              onSelectForRestore(doc.request_id, doc.document_id)
                            }
                          >
                            Restore
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
