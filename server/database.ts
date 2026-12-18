import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface PrivacySettingsRecord {
  mapping_ttl_seconds: number;
  max_upload_mb: number;
  score_threshold: number;
  enable_indian_recognizers: boolean;
  enable_ocr: boolean;
  require_auth_for_restoration: boolean;
  auto_cleanup_temp_files: boolean;
  updated_at: string;
}

const DATA_DIR = path.resolve(process.cwd(), "data");
export const ARTIFACTS_DIR = path.resolve(DATA_DIR, "artifacts");

let dbInstance: DatabaseSync | null = null;

export function getDbPath(): string {
  const custom = process.env.SQLITE_DB_PATH;
  if (custom && custom.trim()) {
    return path.resolve(custom.trim());
  }
  return path.resolve(DATA_DIR, "privacy_gateway.db");
}

export function initDatabase(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'analyst',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS encrypted_mappings (
      request_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      document_id TEXT NULL,
      source_type TEXT NOT NULL,
      document_filename TEXT NULL,
      file_format TEXT NULL,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      entity_count INTEGER NOT NULL DEFAULT 0,
      categories_json TEXT NOT NULL DEFAULT '[]',
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mappings_user ON encrypted_mappings(user_id);
    CREATE INDEX IF NOT EXISTS idx_mappings_expires ON encrypted_mappings(expires_at);

    CREATE TABLE IF NOT EXISTS processed_documents (
      document_id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      file_format TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      ocr_used INTEGER NOT NULL DEFAULT 0,
      entity_count INTEGER NOT NULL DEFAULT 0,
      categories_json TEXT NOT NULL DEFAULT '[]',
      category_counts_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL,
      error_message TEXT NULL,
      anonymized_artifact_name TEXT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_docs_user ON processed_documents(user_id);
    CREATE INDEX IF NOT EXISTS idx_docs_created ON processed_documents(created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      audit_id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      user_id TEXT NOT NULL,
      operation_type TEXT NOT NULL,
      document_filename TEXT NULL,
      file_format TEXT NULL,
      detected_pii_count INTEGER NOT NULL DEFAULT 0,
      pii_categories TEXT NOT NULL DEFAULT '[]',
      anonymized_count INTEGER NOT NULL DEFAULT 0,
      llm_provider TEXT NULL,
      processing_duration_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      error_category TEXT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_op ON audit_logs(operation_type);
    CREATE INDEX IF NOT EXISTS idx_audit_status ON audit_logs(status);
    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id);

    CREATE TABLE IF NOT EXISTS privacy_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      mapping_ttl_seconds INTEGER NOT NULL DEFAULT 3600,
      max_upload_mb INTEGER NOT NULL DEFAULT 15,
      score_threshold REAL NOT NULL DEFAULT 0.5,
      enable_indian_recognizers INTEGER NOT NULL DEFAULT 1,
      enable_ocr INTEGER NOT NULL DEFAULT 1,
      require_auth_for_restoration INTEGER NOT NULL DEFAULT 1,
      auto_cleanup_temp_files INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
  `);

  const existingSettings = db
    .prepare("SELECT id FROM privacy_settings WHERE id = 1")
    .get();
  if (!existingSettings) {
    const defaultTtl = Number(process.env.REDIS_TTL_SECONDS) || 3600;
    const defaultThreshold = Number(process.env.PRESIDIO_SCORE_THRESHOLD) || 0.5;
    db.prepare(
      `INSERT INTO privacy_settings (
        id, mapping_ttl_seconds, max_upload_mb, score_threshold,
        enable_indian_recognizers, enable_ocr, require_auth_for_restoration,
        auto_cleanup_temp_files, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      1,
      defaultTtl,
      15,
      defaultThreshold,
      1,
      1,
      1,
      1,
      new Date().toISOString()
    );
  }

  dbInstance = db;
  return db;
}

export function getPrivacySettings(): PrivacySettingsRecord {
  const db = initDatabase();
  const row = db
    .prepare("SELECT * FROM privacy_settings WHERE id = 1")
    .get() as Record<string, unknown>;

  return {
    mapping_ttl_seconds: Number(row.mapping_ttl_seconds) || 3600,
    max_upload_mb: Number(row.max_upload_mb) || 15,
    score_threshold: Number(row.score_threshold) || 0.5,
    enable_indian_recognizers: Boolean(row.enable_indian_recognizers),
    enable_ocr: Boolean(row.enable_ocr),
    require_auth_for_restoration: Boolean(row.require_auth_for_restoration),
    auto_cleanup_temp_files: Boolean(row.auto_cleanup_temp_files),
    updated_at: String(row.updated_at),
  };
}

export function updatePrivacySettings(
  patch: Partial<Omit<PrivacySettingsRecord, "updated_at">>
): PrivacySettingsRecord {
  const db = initDatabase();
  const current = getPrivacySettings();
  const next: PrivacySettingsRecord = {
    mapping_ttl_seconds:
      patch.mapping_ttl_seconds !== undefined
        ? Math.max(60, Math.min(604800, Math.round(patch.mapping_ttl_seconds)))
        : current.mapping_ttl_seconds,
    max_upload_mb:
      patch.max_upload_mb !== undefined
        ? Math.max(1, Math.min(50, Math.round(patch.max_upload_mb)))
        : current.max_upload_mb,
    score_threshold:
      patch.score_threshold !== undefined
        ? Math.max(0.1, Math.min(0.95, Number(patch.score_threshold.toFixed(2))))
        : current.score_threshold,
    enable_indian_recognizers:
      patch.enable_indian_recognizers ?? current.enable_indian_recognizers,
    enable_ocr: patch.enable_ocr ?? current.enable_ocr,
    require_auth_for_restoration:
      patch.require_auth_for_restoration ?? current.require_auth_for_restoration,
    auto_cleanup_temp_files:
      patch.auto_cleanup_temp_files ?? current.auto_cleanup_temp_files,
    updated_at: new Date().toISOString(),
  };

  db.prepare(
    `UPDATE privacy_settings SET
      mapping_ttl_seconds = ?,
      max_upload_mb = ?,
      score_threshold = ?,
      enable_indian_recognizers = ?,
      enable_ocr = ?,
      require_auth_for_restoration = ?,
      auto_cleanup_temp_files = ?,
      updated_at = ?
     WHERE id = 1`
  ).run(
    next.mapping_ttl_seconds,
    next.max_upload_mb,
    next.score_threshold,
    next.enable_indian_recognizers ? 1 : 0,
    next.enable_ocr ? 1 : 0,
    next.require_auth_for_restoration ? 1 : 0,
    next.auto_cleanup_temp_files ? 1 : 0,
    next.updated_at
  );

  return next;
}

export function resolveArtifactPath(artifactName: string): string {
  const safeName = path.basename(artifactName);
  const resolved = path.resolve(ARTIFACTS_DIR, safeName);
  if (!resolved.startsWith(ARTIFACTS_DIR + path.sep)) {
    throw new Error("Invalid artifact path");
  }
  return resolved;
}

export function cleanupExpiredRecords(): { expiredMappings: number; removedArtifacts: number } {
  const db = initDatabase();
  const now = Date.now();

  const expiredDocs = db
    .prepare(
      "SELECT document_id, anonymized_artifact_name FROM processed_documents WHERE expires_at <= ? AND anonymized_artifact_name IS NOT NULL"
    )
    .all(now) as Array<{ document_id: string; anonymized_artifact_name: string | null }>;

  let removedArtifacts = 0;
  for (const doc of expiredDocs) {
    if (doc.anonymized_artifact_name) {
      try {
        const artifactPath = resolveArtifactPath(doc.anonymized_artifact_name);
        if (fs.existsSync(artifactPath)) {
          fs.unlinkSync(artifactPath);
          removedArtifacts += 1;
        }
      } catch {
        // Ignore missing or already cleaned files
      }
      db.prepare(
        "UPDATE processed_documents SET anonymized_artifact_name = NULL WHERE document_id = ?"
      ).run(doc.document_id);
    }
  }

  const deletedMappings = db
    .prepare("DELETE FROM encrypted_mappings WHERE expires_at <= ?")
    .run(now);
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);

  return {
    expiredMappings: Number(deletedMappings.changes || 0),
    removedArtifacts,
  };
}

export function resetDatabaseForTests(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
