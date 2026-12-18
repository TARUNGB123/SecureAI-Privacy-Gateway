import crypto from "node:crypto";
import { decryptMapping, encryptMapping } from "./crypto.ts";
import { cleanupExpiredRecords, getPrivacySettings, initDatabase } from "./database.ts";

export interface StoredMappingMetadata {
  request_id: string;
  user_id: string;
  document_id: string | null;
  source_type: "text" | "chat" | "document";
  document_filename: string | null;
  file_format: string | null;
  entity_count: number;
  categories: string[];
  expires_at: number;
  created_at: string;
}

export type MappingLookupResult =
  | {
      status: "ok";
      mapping: Record<string, string>;
      metadata: StoredMappingMetadata;
    }
  | { status: "not_found" }
  | { status: "expired" }
  | { status: "forbidden_user" }
  | { status: "forbidden_document" };

export class EncryptedStateManager {
  generateRequestId(): string {
    return crypto.randomUUID();
  }

  storeMapping(
    requestId: string,
    mapping: Record<string, string>,
    options?: {
      userId?: string;
      documentId?: string | null;
      sourceType?: "text" | "chat" | "document";
      documentFilename?: string | null;
      fileFormat?: string | null;
      entityCount?: number;
      categories?: string[];
      ttlOverrideSeconds?: number;
    }
  ): boolean {
    const db = initDatabase();
    const settings = getPrivacySettings();
    const ttlSeconds = options?.ttlOverrideSeconds ?? settings.mapping_ttl_seconds;
    const now = Date.now();
    const expiresAt = now + ttlSeconds * 1000;
    const encrypted = encryptMapping(mapping);

    db.prepare(
      `INSERT OR REPLACE INTO encrypted_mappings (
        request_id, user_id, document_id, source_type, document_filename,
        file_format, ciphertext, iv, auth_tag, entity_count,
        categories_json, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      requestId,
      options?.userId || "anonymous",
      options?.documentId ?? null,
      options?.sourceType || "text",
      options?.documentFilename ?? null,
      options?.fileFormat ?? null,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.authTag,
      options?.entityCount ?? Object.keys(mapping).length,
      JSON.stringify(options?.categories || []),
      expiresAt,
      new Date(now).toISOString()
    );

    return true;
  }

  retrieveMappingAuthorized(
    requestId: string,
    userId: string,
    expectedDocumentId?: string | null
  ): MappingLookupResult {
    const db = initDatabase();
    const row = db
      .prepare("SELECT * FROM encrypted_mappings WHERE request_id = ?")
      .get(requestId) as Record<string, unknown> | undefined;

    if (!row) {
      return { status: "not_found" };
    }

    const expiresAt = Number(row.expires_at);
    if (expiresAt <= Date.now()) {
      db.prepare("DELETE FROM encrypted_mappings WHERE request_id = ?").run(requestId);
      return { status: "expired" };
    }

    const ownerUserId = String(row.user_id);
    if (ownerUserId !== userId) {
      return { status: "forbidden_user" };
    }

    const boundDocId = row.document_id ? String(row.document_id) : null;
    if (expectedDocumentId && boundDocId && boundDocId !== expectedDocumentId) {
      return { status: "forbidden_document" };
    }

    const mapping = decryptMapping({
      ciphertext: String(row.ciphertext),
      iv: String(row.iv),
      authTag: String(row.auth_tag),
    });

    let categories: string[] = [];
    try {
      categories = JSON.parse(String(row.categories_json || "[]"));
    } catch {
      categories = [];
    }

    return {
      status: "ok",
      mapping,
      metadata: {
        request_id: String(row.request_id),
        user_id: ownerUserId,
        document_id: boundDocId,
        source_type: String(row.source_type) as "text" | "chat" | "document",
        document_filename: row.document_filename ? String(row.document_filename) : null,
        file_format: row.file_format ? String(row.file_format) : null,
        entity_count: Number(row.entity_count || 0),
        categories,
        expires_at: expiresAt,
        created_at: String(row.created_at),
      },
    };
  }

  // Backward-compatible helper for internal single-turn chat de-anonymization
  retrieveMapping(requestId: string): Record<string, string> | null {
    const db = initDatabase();
    const row = db
      .prepare("SELECT * FROM encrypted_mappings WHERE request_id = ?")
      .get(requestId) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) {
      db.prepare("DELETE FROM encrypted_mappings WHERE request_id = ?").run(requestId);
      return null;
    }
    return decryptMapping({
      ciphertext: String(row.ciphertext),
      iv: String(row.iv),
      authTag: String(row.auth_tag),
    });
  }

  deleteMappingAuthorized(
    requestId: string,
    userId: string
  ): "deleted" | "not_found" | "forbidden" {
    const db = initDatabase();
    const row = db
      .prepare("SELECT user_id FROM encrypted_mappings WHERE request_id = ?")
      .get(requestId) as { user_id: string } | undefined;
    if (!row) return "not_found";
    if (row.user_id !== userId) return "forbidden";
    const res = db
      .prepare("DELETE FROM encrypted_mappings WHERE request_id = ?")
      .run(requestId);
    return Number(res.changes || 0) > 0 ? "deleted" : "not_found";
  }

  deleteMapping(requestId: string): boolean {
    const db = initDatabase();
    const res = db
      .prepare("DELETE FROM encrypted_mappings WHERE request_id = ?")
      .run(requestId);
    return Number(res.changes || 0) > 0;
  }

  listUserMappings(userId: string): StoredMappingMetadata[] {
    cleanupExpiredRecords();
    const db = initDatabase();
    const rows = db
      .prepare(
        `SELECT request_id, user_id, document_id, source_type, document_filename,
                file_format, entity_count, categories_json, expires_at, created_at
         FROM encrypted_mappings
         WHERE user_id = ? AND expires_at > ?
         ORDER BY created_at DESC
         LIMIT 100`
      )
      .all(userId, Date.now()) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      request_id: String(row.request_id),
      user_id: String(row.user_id),
      document_id: row.document_id ? String(row.document_id) : null,
      source_type: String(row.source_type) as "text" | "chat" | "document",
      document_filename: row.document_filename ? String(row.document_filename) : null,
      file_format: row.file_format ? String(row.file_format) : null,
      entity_count: Number(row.entity_count || 0),
      categories: JSON.parse(String(row.categories_json || "[]")) as string[],
      expires_at: Number(row.expires_at),
      created_at: String(row.created_at),
    }));
  }

  getStats(): { active_mappings: number; redis_connected: boolean; mode: string } {
    cleanupExpiredRecords();
    const db = initDatabase();
    const row = db
      .prepare("SELECT COUNT(*) as count FROM encrypted_mappings WHERE expires_at > ?")
      .get(Date.now()) as { count: number };
    return {
      active_mappings: Number(row?.count || 0),
      redis_connected: false,
      mode: "sqlite_aes256_gcm",
    };
  }
}

let stateManagerInstance: EncryptedStateManager | null = null;

export function getStateManager(): EncryptedStateManager {
  if (!stateManagerInstance) {
    stateManagerInstance = new EncryptedStateManager();
  }
  return stateManagerInstance;
}
