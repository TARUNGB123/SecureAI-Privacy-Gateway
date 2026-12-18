import crypto from "node:crypto";
import { initDatabase } from "./database.ts";

export type AuditOperationType =
  | "text_anonymize"
  | "text_deanonymize"
  | "chat_protected"
  | "document_anonymize"
  | "document_deanonymize"
  | "mapping_delete"
  | "auth_access"
  | "blocked_request";

export type AuditStatus = "success" | "failed" | "blocked";

export interface AuditLogInput {
  userId: string;
  operationType: AuditOperationType;
  documentFilename?: string | null;
  fileFormat?: string | null;
  detectedPiiCount?: number;
  piiCategories?: string[];
  anonymizedCount?: number;
  llmProvider?: string | null;
  processingDurationMs?: number;
  status: AuditStatus;
  errorCategory?: string | null;
}

export interface AuditLogRecord {
  audit_id: string;
  timestamp: string;
  user_id: string;
  operation_type: string;
  document_filename: string | null;
  file_format: string | null;
  detected_pii_count: number;
  pii_categories: string[];
  anonymized_count: number;
  llm_provider: string | null;
  processing_duration_ms: number;
  status: string;
  error_category: string | null;
}

function sanitizeSafeMetadata(value: string | null | undefined, maxLen = 120): string | null {
  if (!value) return null;
  // Strip any bracketed placeholders or email/digit sequences from metadata fields
  return value
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, maxLen)
    .trim();
}

export function logAuditEvent(input: AuditLogInput): AuditLogRecord {
  const db = initDatabase();
  const auditId = crypto.randomUUID();
  const timestamp = new Date().toISOString();

  // Enforce strict category-only list (never raw PII values)
  const uniqueCategories = Array.from(
    new Set(
      (input.piiCategories || [])
        .map((c) => String(c).replace(/[^A-Z0-9_]/gi, "").slice(0, 40))
        .filter(Boolean)
    )
  );

  const safeFilename = input.documentFilename
    ? sanitizeSafeMetadata(input.documentFilename.split(/[/\\]/).pop(), 160)
    : null;
  const safeFormat = input.fileFormat
    ? sanitizeSafeMetadata(input.fileFormat.toLowerCase(), 16)
    : null;
  const safeProvider = input.llmProvider
    ? sanitizeSafeMetadata(input.llmProvider, 60)
    : null;
  const safeErrorCategory = input.errorCategory
    ? sanitizeSafeMetadata(input.errorCategory, 80)
    : null;

  const detectedCount = Math.max(0, Math.round(input.detectedPiiCount || 0));
  const anonymizedCount = Math.max(0, Math.round(input.anonymizedCount || 0));
  const durationMs = Math.max(0, Math.round(input.processingDurationMs || 0));

  db.prepare(
    `INSERT INTO audit_logs (
      audit_id, timestamp, user_id, operation_type, document_filename,
      file_format, detected_pii_count, pii_categories, anonymized_count,
      llm_provider, processing_duration_ms, status, error_category
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    auditId,
    timestamp,
    sanitizeSafeMetadata(input.userId, 80) || "anonymous",
    input.operationType,
    safeFilename,
    safeFormat,
    detectedCount,
    JSON.stringify(uniqueCategories),
    anonymizedCount,
    safeProvider,
    durationMs,
    input.status,
    safeErrorCategory
  );

  return {
    audit_id: auditId,
    timestamp,
    user_id: sanitizeSafeMetadata(input.userId, 80) || "anonymous",
    operation_type: input.operationType,
    document_filename: safeFilename,
    file_format: safeFormat,
    detected_pii_count: detectedCount,
    pii_categories: uniqueCategories,
    anonymized_count: anonymizedCount,
    llm_provider: safeProvider,
    processing_duration_ms: durationMs,
    status: input.status,
    error_category: safeErrorCategory,
  };
}

export interface AuditQueryFilters {
  search?: string;
  operationType?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}

export function queryAuditLogs(filters: AuditQueryFilters = {}): {
  logs: AuditLogRecord[];
  total: number;
} {
  const db = initDatabase();
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.operationType && filters.operationType !== "all") {
    conditions.push("operation_type = ?");
    params.push(filters.operationType);
  }
  if (filters.status && filters.status !== "all") {
    conditions.push("status = ?");
    params.push(filters.status);
  }
  if (filters.dateFrom) {
    conditions.push("timestamp >= ?");
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    // Include full end day if only YYYY-MM-DD was provided
    const endBound =
      filters.dateTo.length === 10 ? `${filters.dateTo}T23:59:59.999Z` : filters.dateTo;
    conditions.push("timestamp <= ?");
    params.push(endBound);
  }
  if (filters.search && filters.search.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    conditions.push(
      "(audit_id LIKE ? OR user_id LIKE ? OR document_filename LIKE ? OR pii_categories LIKE ? OR error_category LIKE ? OR operation_type LIKE ?)"
    );
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limit = Math.max(1, Math.min(500, Number(filters.limit) || 100));
  const offset = Math.max(0, Number(filters.offset) || 0);

  const countRow = db
    .prepare(`SELECT COUNT(*) as total FROM audit_logs ${whereClause}`)
    .get(...params) as { total: number };

  const rows = db
    .prepare(
      `SELECT * FROM audit_logs ${whereClause} ORDER BY timestamp DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  const logs: AuditLogRecord[] = rows.map((row) => {
    let parsedCategories: string[] = [];
    try {
      parsedCategories = JSON.parse(String(row.pii_categories || "[]"));
    } catch {
      parsedCategories = [];
    }
    return {
      audit_id: String(row.audit_id),
      timestamp: String(row.timestamp),
      user_id: String(row.user_id),
      operation_type: String(row.operation_type),
      document_filename: row.document_filename ? String(row.document_filename) : null,
      file_format: row.file_format ? String(row.file_format) : null,
      detected_pii_count: Number(row.detected_pii_count || 0),
      pii_categories: parsedCategories,
      anonymized_count: Number(row.anonymized_count || 0),
      llm_provider: row.llm_provider ? String(row.llm_provider) : null,
      processing_duration_ms: Number(row.processing_duration_ms || 0),
      status: String(row.status),
      error_category: row.error_category ? String(row.error_category) : null,
    };
  });

  return {
    logs,
    total: Number(countRow?.total || 0),
  };
}

export function exportAuditLogsCsv(filters: AuditQueryFilters = {}): string {
  const { logs } = queryAuditLogs({ ...filters, limit: 500, offset: 0 });
  const header = [
    "audit_id",
    "timestamp",
    "user_id",
    "operation_type",
    "document_filename",
    "file_format",
    "detected_pii_count",
    "pii_categories",
    "anonymized_count",
    "llm_provider",
    "processing_duration_ms",
    "status",
    "error_category",
  ];

  const escapeCell = (val: string | number | null): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (str.includes(",") || str.includes('"') || str.includes("\n")) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [header.join(",")];
  for (const row of logs) {
    lines.push(
      [
        row.audit_id,
        row.timestamp,
        row.user_id,
        row.operation_type,
        row.document_filename,
        row.file_format,
        row.detected_pii_count,
        row.pii_categories.join("; "),
        row.anonymized_count,
        row.llm_provider,
        row.processing_duration_ms,
        row.status,
        row.error_category,
      ]
        .map(escapeCell)
        .join(",")
    );
  }
  return lines.join("\n");
}

export function getDashboardMetrics() {
  const db = initDatabase();

  const totals = db
    .prepare(
      `SELECT
        COUNT(*) as total_requests,
        COALESCE(SUM(detected_pii_count), 0) as total_pii_detected,
        COALESCE(SUM(anonymized_count), 0) as total_entities_anonymized,
        COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) as successful_operations,
        COALESCE(SUM(CASE WHEN status IN ('failed', 'blocked') THEN 1 ELSE 0 END), 0) as failed_operations,
        COALESCE(SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END), 0) as blocked_operations,
        COALESCE(AVG(processing_duration_ms), 0) as avg_duration_ms
      FROM audit_logs`
    )
    .get() as Record<string, unknown>;

  const docStats = db
    .prepare(
      `SELECT
        COUNT(*) as total_documents,
        COALESCE(SUM(CASE WHEN ocr_used = 1 THEN 1 ELSE 0 END), 0) as ocr_documents
      FROM processed_documents`
    )
    .get() as Record<string, unknown>;

  const activeMappingsRow = db
    .prepare("SELECT COUNT(*) as active_mappings FROM encrypted_mappings WHERE expires_at > ?")
    .get(Date.now()) as { active_mappings: number };

  const allLogsForCategories = db
    .prepare("SELECT pii_categories, operation_type, status, timestamp, file_format FROM audit_logs ORDER BY timestamp DESC LIMIT 500")
    .all() as Array<Record<string, unknown>>;

  const categoryCounts: Record<string, number> = {};
  const operationCounts: Record<string, number> = {};
  const formatCounts: Record<string, number> = {};

  for (const row of allLogsForCategories) {
    const op = String(row.operation_type);
    operationCounts[op] = (operationCounts[op] || 0) + 1;

    if (row.file_format) {
      const fmt = String(row.file_format).toUpperCase();
      formatCounts[fmt] = (formatCounts[fmt] || 0) + 1;
    }

    try {
      const cats = JSON.parse(String(row.pii_categories || "[]")) as string[];
      for (const cat of cats) {
        categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  const recentActivity = queryAuditLogs({ limit: 12, offset: 0 }).logs;

  const recentDocuments = db
    .prepare(
      `SELECT document_id, request_id, user_id, filename, file_format, file_size_bytes,
              ocr_used, entity_count, categories_json, category_counts_json,
              status, error_message, expires_at, created_at
       FROM processed_documents
       ORDER BY created_at DESC
       LIMIT 50`
    )
    .all() as Array<Record<string, unknown>>;

  return {
    total_requests: Number(totals.total_requests || 0),
    total_documents_processed: Number(docStats.total_documents || 0),
    ocr_documents_processed: Number(docStats.ocr_documents || 0),
    total_pii_detected: Number(totals.total_pii_detected || 0),
    total_entities_anonymized: Number(totals.total_entities_anonymized || 0),
    successful_operations: Number(totals.successful_operations || 0),
    failed_operations: Number(totals.failed_operations || 0),
    blocked_operations: Number(totals.blocked_operations || 0),
    active_mappings: Number(activeMappingsRow?.active_mappings || 0),
    avg_processing_ms: Math.round(Number(totals.avg_duration_ms || 0)),
    category_breakdown: Object.entries(categoryCounts)
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count),
    operation_breakdown: Object.entries(operationCounts)
      .map(([operation, count]) => ({ operation, count }))
      .sort((a, b) => b.count - a.count),
    format_breakdown: Object.entries(formatCounts)
      .map(([format, count]) => ({ format, count }))
      .sort((a, b) => b.count - a.count),
    recent_activity: recentActivity,
    recent_documents: recentDocuments.map((d) => ({
      document_id: String(d.document_id),
      request_id: String(d.request_id),
      user_id: String(d.user_id),
      filename: String(d.filename),
      file_format: String(d.file_format),
      file_size_bytes: Number(d.file_size_bytes),
      ocr_used: Boolean(d.ocr_used),
      entity_count: Number(d.entity_count),
      categories: JSON.parse(String(d.categories_json || "[]")) as string[],
      category_counts: JSON.parse(String(d.category_counts_json || "{}")) as Record<string, number>,
      status: String(d.status),
      error_message: d.error_message ? String(d.error_message) : null,
      expires_at: Number(d.expires_at),
      created_at: String(d.created_at),
    })),
  };
}
