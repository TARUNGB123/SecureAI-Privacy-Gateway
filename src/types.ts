export type NavView =
  | "overview"
  | "chat"
  | "text"
  | "documents"
  | "restore"
  | "reports"
  | "audit"
  | "settings";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

export interface EntityInfo {
  type: string;
  original?: string;
  placeholder: string;
  confidence: number;
}

export interface ChatResponseData {
  request_id: string;
  original_message: string;
  anonymized_message: string;
  llm_response: string;
  final_response: string;
  model?: string;
  entities_detected: EntityInfo[];
}

export interface ProtectedChatFile {
  file_id: string;
  filename: string;
  file_format: string;
  file_size_bytes: number;
  status: "protected" | "failed";
  ocr_used?: boolean;
  detected_count?: number;
  anonymized_count?: number;
  categories?: string[];
  entities?: EntityInfo[];
  protected_text?: string;
  error_category?: string;
  error?: string;
}

export interface TextAnonymizeData {
  request_id: string;
  original_text: string;
  anonymized_text: string;
  entities: EntityInfo[];
  category_counts?: Record<string, number>;
}

export interface DocumentProcessItem {
  document_id: string;
  request_id: string;
  filename: string;
  file_format: string;
  file_size_bytes: number;
  status: "success" | "failed";
  ocr_used?: boolean;
  entity_count?: number;
  categories?: string[];
  category_counts?: Record<string, number>;
  extracted_preview?: string;
  anonymized_preview?: string;
  download_url?: string;
  expires_at?: number;
  error_category?: string;
  error?: string;
}

export interface StoredDocumentRecord {
  document_id: string;
  request_id: string;
  filename: string;
  file_format: string;
  file_size_bytes: number;
  ocr_used: boolean;
  entity_count: number;
  categories: string[];
  category_counts: Record<string, number>;
  status: string;
  error_message: string | null;
  download_available: boolean;
  download_url: string;
  expires_at: number;
  created_at: string;
}

export interface MappingMetadata {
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
  status: "success" | "failed" | "blocked";
  error_category: string | null;
}

export interface DashboardMetrics {
  total_requests: number;
  total_documents_processed: number;
  ocr_documents_processed: number;
  total_pii_detected: number;
  total_entities_anonymized: number;
  successful_operations: number;
  failed_operations: number;
  blocked_operations: number;
  active_mappings: number;
  avg_processing_ms: number;
  category_breakdown: Array<{ category: string; count: number }>;
  operation_breakdown: Array<{ operation: string; count: number }>;
  format_breakdown: Array<{ format: string; count: number }>;
  recent_activity: AuditLogRecord[];
  recent_documents: StoredDocumentRecord[];
}

export interface PrivacySettings {
  mapping_ttl_seconds: number;
  max_upload_mb: number;
  score_threshold: number;
  enable_indian_recognizers: boolean;
  enable_ocr: boolean;
  require_auth_for_restoration: boolean;
  auto_cleanup_temp_files: boolean;
  updated_at: string;
}
