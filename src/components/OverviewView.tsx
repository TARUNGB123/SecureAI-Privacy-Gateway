import React from "react";
import { RefreshCw } from "lucide-react";
import type { DashboardMetrics, NavView } from "../types.ts";

interface OverviewViewProps {
  metrics: DashboardMetrics | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onNavigate: (view: NavView) => void;
}

export function OverviewView({
  metrics,
  loading,
  error,
  onRefresh,
  onNavigate,
}: OverviewViewProps) {
  const maxCategoryCount =
    metrics && metrics.category_breakdown.length > 0
      ? Math.max(...metrics.category_breakdown.map((c) => c.count), 1)
      : 1;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Overview Dashboard</h1>
          <p className="page-subtitle">
            Real-time privacy protection metrics, entity detection totals, and recent gateway activity.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw size={15} />
            {loading ? "Refreshing..." : "Refresh Metrics"}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onNavigate("documents")}
          >
            Upload Documents
          </button>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Processed Requests</div>
          <div className="kpi-value">{metrics?.total_requests ?? 0}</div>
          <div className="kpi-meta tabular">
            Avg latency {metrics?.avg_processing_ms ?? 0} ms
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Total Documents Processed</div>
          <div className="kpi-value">{metrics?.total_documents_processed ?? 0}</div>
          <div className="kpi-meta tabular">
            OCR scanned PDFs: {metrics?.ocr_documents_processed ?? 0}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">PII Entities Detected</div>
          <div className="kpi-value">{metrics?.total_pii_detected ?? 0}</div>
          <div className="kpi-meta tabular">
            Entities anonymized: {metrics?.total_entities_anonymized ?? 0}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Operation Outcomes</div>
          <div className="kpi-value">
            <span className="status-success">{metrics?.successful_operations ?? 0}</span>
            {" / "}
            <span className="status-failed">{metrics?.failed_operations ?? 0}</span>
          </div>
          <div className="kpi-meta tabular">
            Successful / Failed ({metrics?.blocked_operations ?? 0} blocked)
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="surface">
          <h2 className="section-heading">Detected PII Categories</h2>
          {!metrics || metrics.category_breakdown.length === 0 ? (
            <p style={{ color: "var(--text-muted)", margin: 0 }}>
              No PII categories recorded yet. Process text, chat prompts, or documents to populate live metrics.
            </p>
          ) : (
            <div>
              {metrics.category_breakdown.slice(0, 8).map((item) => (
                <div className="bar-row" key={item.category}>
                  <span className="mono" style={{ fontSize: 12.5 }}>
                    {item.category}
                  </span>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${Math.max(4, Math.round((item.count / maxCategoryCount) * 100))}%`,
                      }}
                    />
                  </div>
                  <span className="num" style={{ fontSize: 13 }}>
                    {item.count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="surface">
          <h2 className="section-heading">Active Protection Summary</h2>
          <div className="table-wrap">
            <table className="data-table">
              <tbody>
                <tr>
                  <td>Active Encrypted Mappings</td>
                  <td className="num">{metrics?.active_mappings ?? 0}</td>
                </tr>
                <tr>
                  <td>Successful Operations</td>
                  <td className="num status-success">{metrics?.successful_operations ?? 0}</td>
                </tr>
                <tr>
                  <td>Failed Operations</td>
                  <td className="num status-failed">{metrics?.failed_operations ?? 0}</td>
                </tr>
                <tr>
                  <td>Blocked Requests</td>
                  <td className="num status-blocked">{metrics?.blocked_operations ?? 0}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="surface" style={{ marginTop: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 className="section-heading" style={{ margin: 0 }}>
            Recent Privacy Protection Activity
          </h2>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onNavigate("audit")}
          >
            View All Audit Logs
          </button>
        </div>

        {!metrics || metrics.recent_activity.length === 0 ? (
          <p style={{ color: "var(--text-muted)", margin: 0 }}>
            No operations recorded yet.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Operation</th>
                  <th>Document / Source</th>
                  <th className="num">PII Found</th>
                  <th>Status</th>
                  <th className="num">Duration</th>
                </tr>
              </thead>
              <tbody>
                {metrics.recent_activity.map((row) => (
                  <tr key={row.audit_id}>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {new Date(row.timestamp).toLocaleString()}
                    </td>
                    <td>{row.operation_type}</td>
                    <td>
                      {row.document_filename ? (
                        <span>
                          {row.document_filename} · {(row.file_format || "").toUpperCase()}
                        </span>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>Text / Prompt</span>
                      )}
                    </td>
                    <td className="num">{row.detected_pii_count}</td>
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
