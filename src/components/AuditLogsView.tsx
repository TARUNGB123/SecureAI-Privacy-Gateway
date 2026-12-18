import React, { useEffect, useState } from "react";
import { Download, Search } from "lucide-react";
import type { AuditLogRecord } from "../types.ts";

interface AuditLogsViewProps {
  token: string;
}

export function AuditLogsView({ token }: AuditLogsViewProps) {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedLog, setSelectedLog] = useState<AuditLogRecord | null>(null);

  const [search, setSearch] = useState("");
  const [operationType, setOperationType] = useState("all");
  const [status, setStatus] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  function buildQueryParams() {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (operationType !== "all") params.set("operationType", operationType);
    if (status !== "all") params.set("status", status);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    return params.toString();
  }

  async function fetchLogs() {
    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryParams();
      const res = await fetch(`/api/audit-logs${qs ? `?${qs}` : ""}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || "Failed to load audit logs.");
        return;
      }
      setLogs(data.logs || []);
      setTotal(data.total || 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error loading audit logs.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchLogs();
  }, [operationType, status, dateFrom, dateTo]);

  async function handleExportCsv() {
    try {
      const qs = buildQueryParams();
      const res = await fetch(`/api/audit-logs/export${qs ? `?${qs}` : ""}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setError("Failed to export audit logs CSV.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "privacy_gateway_audit_logs.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "CSV export failed.");
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Audit Logs</h1>
          <p className="page-subtitle">
            Metadata-only audit trail. Original PII, raw documents, prompts, credentials, and mappings are never stored.
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={handleExportCsv}>
          <Download size={15} />
          Export CSV
        </button>
      </div>

      <div className="surface">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "2fr 1fr 1fr 1fr 1fr auto",
            gap: 10,
            alignItems: "end",
          }}
        >
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-search">Search Metadata</label>
            <input
              id="audit-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") fetchLogs();
              }}
              placeholder="Audit ID, user, filename, category..."
            />
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-op">Operation</label>
            <select
              id="audit-op"
              value={operationType}
              onChange={(e) => setOperationType(e.target.value)}
            >
              <option value="all">All Operations</option>
              <option value="text_anonymize">text_anonymize</option>
              <option value="text_deanonymize">text_deanonymize</option>
              <option value="chat_protected">chat_protected</option>
              <option value="document_anonymize">document_anonymize</option>
              <option value="document_deanonymize">document_deanonymize</option>
              <option value="mapping_delete">mapping_delete</option>
              <option value="blocked_request">blocked_request</option>
              <option value="auth_access">auth_access</option>
            </select>
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-status">Status</label>
            <select
              id="audit-status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="all">All Statuses</option>
              <option value="success">Success</option>
              <option value="failed">Failed</option>
              <option value="blocked">Blocked</option>
            </select>
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-from">From Date</label>
            <input
              id="audit-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="audit-to">To Date</label>
            <input
              id="audit-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </div>

          <button type="button" className="btn btn-primary" onClick={fetchLogs}>
            <Search size={15} />
            Filter
          </button>
        </div>

        {error && (
          <div className="alert alert-error" style={{ marginTop: 14 }}>
            {error}
          </div>
        )}

        <div className="meta-inline" style={{ marginTop: 14, marginBottom: 10 }}>
          <span className="tabular">Showing {logs.length} of {total} audit records</span>
          {loading && <span>· Updating...</span>}
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>User ID</th>
                <th>Operation</th>
                <th>File</th>
                <th className="num">Detected</th>
                <th>Categories</th>
                <th>Status</th>
                <th className="num">Duration</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ color: "var(--text-muted)", textAlign: "center", padding: 24 }}>
                    No audit records match the current filters.
                  </td>
                </tr>
              ) : (
                logs.map((row) => (
                  <tr key={row.audit_id}>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {new Date(row.timestamp).toLocaleString()}
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {row.user_id}
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {row.operation_type}
                    </td>
                    <td>
                      {row.document_filename ? (
                        <span>
                          {row.document_filename} · {(row.file_format || "").toUpperCase()}
                        </span>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>—</span>
                      )}
                    </td>
                    <td className="num">{row.detected_pii_count}</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {row.pii_categories.length > 0 ? row.pii_categories.join(", ") : "—"}
                    </td>
                    <td>
                      <span
                        className={`status-text ${
                          row.status === "success"
                            ? "status-success"
                            : row.status === "blocked"
                            ? "status-blocked"
                            : "status-failed"
                        }`}
                      >
                        {row.status === "success"
                          ? "Success"
                          : row.status === "blocked"
                          ? "Blocked"
                          : "Failed"}
                      </span>
                    </td>
                    <td className="num">{row.processing_duration_ms} ms</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: "4px 10px", minHeight: 28, fontSize: 12 }}
                        onClick={() => setSelectedLog(row)}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedLog && (
        <div className="surface" style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h2 className="section-heading" style={{ margin: 0 }}>
              Audit Record Detail
            </h2>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setSelectedLog(null)}
            >
              Close
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <tbody>
                <tr>
                  <td>Audit ID</td>
                  <td className="mono">{selectedLog.audit_id}</td>
                </tr>
                <tr>
                  <td>Timestamp</td>
                  <td className="mono">{selectedLog.timestamp}</td>
                </tr>
                <tr>
                  <td>User ID</td>
                  <td className="mono">{selectedLog.user_id}</td>
                </tr>
                <tr>
                  <td>Operation Type</td>
                  <td className="mono">{selectedLog.operation_type}</td>
                </tr>
                <tr>
                  <td>Document Filename / Format</td>
                  <td>
                    {selectedLog.document_filename || "N/A"} ·{" "}
                    {selectedLog.file_format ? selectedLog.file_format.toUpperCase() : "N/A"}
                  </td>
                </tr>
                <tr>
                  <td>Detected PII / Entities Anonymized</td>
                  <td className="num" style={{ textAlign: "left" }}>
                    {selectedLog.detected_pii_count} detected / {selectedLog.anonymized_count} anonymized
                  </td>
                </tr>
                <tr>
                  <td>PII Categories Detected</td>
                  <td className="mono">
                    {selectedLog.pii_categories.length > 0
                      ? selectedLog.pii_categories.join(", ")
                      : "None"}
                  </td>
                </tr>
                <tr>
                  <td>LLM Provider</td>
                  <td>{selectedLog.llm_provider || "Not Used"}</td>
                </tr>
                <tr>
                  <td>Processing Duration</td>
                  <td className="mono">{selectedLog.processing_duration_ms} ms</td>
                </tr>
                <tr>
                  <td>Operation Status</td>
                  <td>{selectedLog.status}</td>
                </tr>
                <tr>
                  <td>Error Category</td>
                  <td className="mono">{selectedLog.error_category || "None"}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
