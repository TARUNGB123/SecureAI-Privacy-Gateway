import "dotenv/config";
import express from "express";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import multer from "multer";
import {
  ARTIFACTS_DIR,
  cleanupExpiredRecords,
  getPrivacySettings,
  initDatabase,
  resolveArtifactPath,
  updatePrivacySettings,
} from "./server/database.ts";
import { getAnonymizer } from "./server/piiEngine.ts";
import { getStateManager } from "./server/stateManager.ts";
import {
  validateMessage,
  detectPromptInjection,
  checkContentFilter,
} from "./server/security.ts";
import { generateProtectedChatResponse } from "./server/llmClient.ts";
import {
  exportAuditLogsCsv,
  getDashboardMetrics,
  logAuditEvent,
  queryAuditLogs,
} from "./server/auditLogger.ts";
import {
  type AuthenticatedRequest,
  hasRegisteredUsers,
  loginUser,
  optionalAuthMiddleware,
  registerUser,
  requireAuthMiddleware,
  revokeSession,
} from "./server/auth.ts";
import {
  FileValidationError,
  sanitizeFilename,
  validateUploadedFile,
} from "./server/fileSecurity.ts";
import {
  FORMAT_CONTENT_TYPES,
  extractReadableTextFromDocument,
  processDocumentAnonymization,
  restoreDocumentContent,
} from "./server/documentProcessor.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3000;
const HOST = "0.0.0.0";

function getConfiguredAnonymizer() {
  const settings = getPrivacySettings();
  return getAnonymizer({
    useIndianRecognizers: settings.enable_indian_recognizers,
    scoreThreshold: settings.score_threshold,
  });
}

function getEffectiveUserId(req: AuthenticatedRequest): string {
  if (req.user?.id) return req.user.id;
  const sessionHeader = req.headers["x-session-id"];
  if (typeof sessionHeader === "string" && sessionHeader.trim()) {
    return `anon_${sessionHeader.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`;
  }
  return "anonymous";
}

export function createApp() {
  initDatabase();
  const app = express();

  app.use(express.json({ limit: "2mb" }));

  // Security headers & correlation ID middleware
  app.use((_req, res, next) => {
    const correlationId = Math.random().toString(36).slice(2, 10);
    res.setHeader("X-Correlation-ID", correlationId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // Dynamic multer upload handler enforcing current max_upload_mb setting (capped at 50MB hard limit)
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024, files: 10 },
  });

  // === Auth Endpoints ===

  app.get("/api/auth/status", (_req, res) => {
    res.json({ hasUsers: hasRegisteredUsers() });
  });

  app.post("/api/auth/register", (req, res) => {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email : "";
      const name = typeof req.body?.name === "string" ? req.body.name : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const result = registerUser({ email, name, password });
      return res.status(201).json(result);
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      return res.status(error.statusCode || 400).json({
        error: "AuthError",
        message: error.message || "Registration failed",
      });
    }
  });

  app.post("/api/auth/login", (req, res) => {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const result = loginUser({ email, password });
      return res.json(result);
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      return res.status(error.statusCode || 401).json({
        error: "AuthError",
        message: error.message || "Authentication failed",
      });
    }
  });

  app.post("/api/auth/logout", requireAuthMiddleware, (req: AuthenticatedRequest, res) => {
    if (req.sessionTokenHash) {
      revokeSession(req.sessionTokenHash);
    }
    return res.json({ status: "signed_out" });
  });

  app.get("/api/auth/me", requireAuthMiddleware, (req: AuthenticatedRequest, res) => {
    return res.json({ user: req.user });
  });

  // === Health & Entity Info ===

  function handleHealth(_req: express.Request, res: express.Response) {
    const anonymizer = getConfiguredAnonymizer();
    const stateManager = getStateManager();
    const stats = stateManager.getStats();

    res.json({
      status: "healthy",
      redis_connected: stats.redis_connected,
      active_mappings: stats.active_mappings,
      mode: stats.mode,
      supported_entities: anonymizer.getSupportedEntities(),
    });
  }

  function handleEntities(_req: express.Request, res: express.Response) {
    const anonymizer = getConfiguredAnonymizer();
    const entities = anonymizer.getSupportedEntities();
    res.json({
      count: entities.length,
      entities,
    });
  }

  // === Text Anonymize / De-anonymize Endpoints ===

  function handleAnonymize(req: AuthenticatedRequest, res: express.Response) {
    const startedAt = Date.now();
    const userId = getEffectiveUserId(req);
    const text = typeof req.body?.text === "string" ? req.body.text : "";

    if (!text.trim()) {
      logAuditEvent({
        userId,
        operationType: "text_anonymize",
        status: "failed",
        errorCategory: "ValidationError",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "ValidationError",
        message: "Text cannot be empty",
      });
    }
    if (text.length > 100000) {
      logAuditEvent({
        userId,
        operationType: "text_anonymize",
        status: "failed",
        errorCategory: "PayloadTooLarge",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "ValidationError",
        message: "Text exceeds 100000 characters",
      });
    }

    const anonymizer = getConfiguredAnonymizer();
    const stateManager = getStateManager();
    const requestId = stateManager.generateRequestId();

    const result = anonymizer.anonymize(text);
    const categories = Object.keys(result.categoryCounts).sort();

    stateManager.storeMapping(requestId, result.mapping, {
      userId,
      sourceType: "text",
      entityCount: result.entitiesFound.length,
      categories,
    });

    const entities = result.entitiesFound.map((e) => ({
      type: e.type,
      original: e.original,
      placeholder: e.placeholder,
      confidence: e.confidence,
    }));

    logAuditEvent({
      userId,
      operationType: "text_anonymize",
      detectedPiiCount: entities.length,
      piiCategories: categories,
      anonymizedCount: entities.length,
      processingDurationMs: Date.now() - startedAt,
      status: "success",
    });

    return res.json({
      request_id: requestId,
      original_text: text,
      anonymized_text: result.anonymizedText,
      entities,
      category_counts: result.categoryCounts,
    });
  }

  function handleDeAnonymize(req: AuthenticatedRequest, res: express.Response) {
    const startedAt = Date.now();
    const settings = getPrivacySettings();

    if (settings.require_auth_for_restoration && !req.user) {
      logAuditEvent({
        userId: "unauthenticated",
        operationType: "text_deanonymize",
        status: "blocked",
        errorCategory: "UnauthorizedRestoration",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(401).json({
        error: "UnauthorizedError",
        message: "Authentication is required to restore anonymized values.",
      });
    }

    const userId = getEffectiveUserId(req);
    const requestId =
      typeof req.body?.request_id === "string" ? req.body.request_id.trim() : "";
    const text = typeof req.body?.text === "string" ? req.body.text : "";

    if (!text.trim() || !requestId) {
      logAuditEvent({
        userId,
        operationType: "text_deanonymize",
        status: "failed",
        errorCategory: "ValidationError",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "ValidationError",
        message: !text.trim()
          ? "Text cannot be empty"
          : "Please provide a Session ID from a previous anonymization",
      });
    }

    const stateManager = getStateManager();
    const anonymizer = getConfiguredAnonymizer();
    const lookup = stateManager.retrieveMappingAuthorized(requestId, userId);

    if (lookup.status === "not_found" || lookup.status === "expired") {
      logAuditEvent({
        userId,
        operationType: "text_deanonymize",
        status: "failed",
        errorCategory: lookup.status === "expired" ? "MappingExpired" : "MappingNotFound",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(404).json({
        error: "NotFoundError",
        message:
          lookup.status === "expired"
            ? `Mapping for request_id '${requestId}' has expired (TTL: ${settings.mapping_ttl_seconds}s).`
            : `No mapping found for request_id: ${requestId}.`,
      });
    }

    if (lookup.status === "forbidden_user" || lookup.status === "forbidden_document") {
      logAuditEvent({
        userId,
        operationType: "text_deanonymize",
        status: "blocked",
        errorCategory: "CrossUserAccessDenied",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(403).json({
        error: "ForbiddenError",
        message: "Access denied: this mapping belongs to a different user session.",
      });
    }

    const restoredText = anonymizer.deAnonymize(text, lookup.mapping);
    logAuditEvent({
      userId,
      operationType: "text_deanonymize",
      piiCategories: lookup.metadata.categories,
      processingDurationMs: Date.now() - startedAt,
      status: "success",
    });

    return res.json({
      original_text: restoredText,
    });
  }

  function handleDeleteMapping(req: AuthenticatedRequest, res: express.Response) {
    const startedAt = Date.now();
    if (!req.user) {
      logAuditEvent({
        userId: "unauthenticated",
        operationType: "mapping_delete",
        status: "blocked",
        errorCategory: "UnauthorizedError",
      });
      return res.status(401).json({
        error: "UnauthorizedError",
        message: "Authentication required to delete mappings.",
      });
    }

    const rawId = req.params.requestId;
    const requestId = Array.isArray(rawId) ? rawId[0] : rawId;
    const stateManager = getStateManager();
    const outcome = stateManager.deleteMappingAuthorized(requestId, req.user.id);

    if (outcome === "forbidden") {
      logAuditEvent({
        userId: req.user.id,
        operationType: "mapping_delete",
        status: "blocked",
        errorCategory: "CrossUserAccessDenied",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(403).json({
        error: "ForbiddenError",
        message: "Access denied: cannot delete another user's mapping.",
      });
    }

    if (outcome === "not_found") {
      return res.status(404).json({
        error: "NotFoundError",
        message: `No mapping found for request_id: ${requestId}`,
      });
    }

    logAuditEvent({
      userId: req.user.id,
      operationType: "mapping_delete",
      status: "success",
      processingDurationMs: Date.now() - startedAt,
    });

    return res.json({ status: "deleted", request_id: requestId });
  }

  // === Protected AI Chat File Protection & Context Endpoint ===

  app.post(
    "/api/chat/protect-files",
    requireAuthMiddleware,
    upload.array("files", 10),
    async (req: AuthenticatedRequest, res: express.Response) => {
      const userId = req.user!.id;
      const files = (req.files as Express.Multer.File[]) || [];

      if (files.length === 0) {
        return res.status(400).json({
          error: "ValidationError",
          message: "Please select at least one supported file to upload.",
        });
      }

      const settings = getPrivacySettings();
      const anonymizer = getConfiguredAnonymizer();
      const stateManager = getStateManager();

      const existingMappingId =
        typeof req.body?.existing_mapping_request_id === "string"
          ? req.body.existing_mapping_request_id.trim()
          : "";

      let existingMapping: Record<string, string> | undefined;
      if (existingMappingId) {
        const lookup = stateManager.retrieveMappingAuthorized(existingMappingId, userId);
        if (lookup.status === "forbidden_user" || lookup.status === "forbidden_document") {
          logAuditEvent({
            userId,
            operationType: "blocked_request",
            status: "blocked",
            errorCategory: "CrossUserAccessDenied",
          });
          return res.status(403).json({
            error: "ForbiddenError",
            message: "Access denied: this protected chat mapping belongs to another user.",
          });
        }
        if (lookup.status === "ok") {
          existingMapping = lookup.mapping;
        }
      }

      const session = anonymizer.createSession(existingMapping);
      const fileResults: Array<Record<string, unknown>> = [];
      const allCategories = new Set<string>();

      for (const file of files) {
        const startedAt = Date.now();
        const fileId = `chatdoc_${crypto.randomUUID().slice(0, 12)}`;
        const rawFilename = sanitizeFilename(file.originalname);
        const rawExt = path.extname(rawFilename).toLowerCase().replace(/^\./, "") || "unknown";

        try {
          const { safeFilename, format } = await validateUploadedFile(
            file.originalname,
            file.buffer,
            settings.max_upload_mb
          );

          const extracted = await extractReadableTextFromDocument({
            buffer: file.buffer,
            format,
            enableOcr: settings.enable_ocr,
          });

          const beforeIndex = session.getEntitiesFound().length;
          const protectedText = session.anonymizeTextSegment(extracted.extractedText);
          const fileEntities = session.getEntitiesFound().slice(beforeIndex);

          const fileCategories = Array.from(new Set(fileEntities.map((e) => e.type))).sort();
          for (const cat of fileCategories) allCategories.add(cat);

          // Unique Original -> Protected pairs for local inspection UI
          const uniqueMap = new Map<
            string,
            { type: string; original: string; placeholder: string; confidence: number }
          >();
          for (const ent of fileEntities) {
            const key = `${ent.placeholder}::${ent.original}`;
            if (!uniqueMap.has(key)) {
              uniqueMap.set(key, {
                type: ent.type,
                original: ent.original,
                placeholder: ent.placeholder,
                confidence: ent.confidence,
              });
            }
          }

          logAuditEvent({
            userId,
            operationType: "document_anonymize",
            documentFilename: safeFilename,
            fileFormat: format,
            detectedPiiCount: fileEntities.length,
            piiCategories: fileCategories,
            anonymizedCount: fileEntities.length,
            processingDurationMs: Date.now() - startedAt,
            status: "success",
          });

          fileResults.push({
            file_id: fileId,
            filename: safeFilename,
            file_format: format,
            file_size_bytes: file.buffer.length,
            status: "protected",
            ocr_used: extracted.ocrUsed,
            detected_count: fileEntities.length,
            anonymized_count: fileEntities.length,
            categories: fileCategories,
            entities: Array.from(uniqueMap.values()),
            protected_text: protectedText,
          });
        } catch (err) {
          const isValidation = err instanceof FileValidationError;
          const errorCategory = isValidation ? err.errorCategory : "ProcessingFailed";

          let friendlyMessage = "Unable to extract information from this file. Please try another file.";
          if (errorCategory === "UnsupportedFileType") {
            friendlyMessage =
              "Unsupported file type. Please upload PDF, DOCX, TXT, CSV, XLSX, PPTX, JPG, JPEG, or PNG.";
          } else if (errorCategory === "FileTooLarge") {
            friendlyMessage = `File '${rawFilename}' exceeds the maximum upload size of ${settings.max_upload_mb} MB.`;
          }

          logAuditEvent({
            userId,
            operationType: "document_anonymize",
            documentFilename: rawFilename,
            fileFormat: rawExt,
            processingDurationMs: Date.now() - startedAt,
            status: "failed",
            errorCategory,
          });

          fileResults.push({
            file_id: fileId,
            filename: rawFilename,
            file_format: rawExt,
            file_size_bytes: file.buffer?.length || 0,
            status: "failed",
            error_category: errorCategory,
            error: friendlyMessage,
          });
        }
      }

      const combinedMapping = session.getMapping();
      const mappingRequestId = stateManager.generateRequestId();
      stateManager.storeMapping(mappingRequestId, combinedMapping, {
        userId,
        sourceType: "chat",
        entityCount: Object.keys(combinedMapping).length,
        categories: Array.from(allCategories).sort(),
      });

      return res.json({
        mapping_request_id: mappingRequestId,
        files: fileResults,
      });
    }
  );

  // === Protected AI Chat Endpoint ===

  async function handleChat(req: AuthenticatedRequest, res: express.Response) {
    const startedAt = Date.now();
    const userId = getEffectiveUserId(req);
    const message = typeof req.body?.message === "string" ? req.body.message : "";
    const systemPrompt =
      typeof req.body?.system_prompt === "string" ? req.body.system_prompt : undefined;
    const model = typeof req.body?.model === "string" ? req.body.model : undefined;
    const mappingRequestId =
      typeof req.body?.mapping_request_id === "string"
        ? req.body.mapping_request_id.trim()
        : "";
    const rawAttached = Array.isArray(req.body?.attached_documents)
      ? req.body.attached_documents
      : [];
    const attachedDocuments: Array<{
      filename: string;
      file_format: string;
      protected_text: string;
    }> = rawAttached
      .filter(
        (d: unknown): d is { filename: string; file_format: string; protected_text: string } =>
          Boolean(d) &&
          typeof d === "object" &&
          typeof (d as { protected_text?: unknown }).protected_text === "string" &&
          (d as { protected_text: string }).protected_text.trim().length > 0
      )
      .slice(0, 10)
      .map((d: { filename?: unknown; file_format?: unknown; protected_text: string }) => ({
        filename: sanitizeFilename(typeof d.filename === "string" ? d.filename : "document.txt"),
        file_format:
          typeof d.file_format === "string"
            ? d.file_format.replace(/[^a-z0-9]/gi, "").slice(0, 10) || "txt"
            : "txt",
        protected_text: d.protected_text,
      }));

    if (
      attachedDocuments.length === 0 &&
      message.trim().length > 0 &&
      message.trim().length < 220 &&
      !message.includes(":") &&
      /\b(?:this|the|uploaded|attached|these)\s+(?:document|documents|file|files|pdf|docx|report|spreadsheet|csv|xlsx|pptx|slides?|presentation|image|photo)\b/i.test(
        message
      )
    ) {
      logAuditEvent({
        userId,
        operationType: "chat_protected",
        status: "failed",
        errorCategory: "MissingDocumentUpload",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "ValidationError",
        message: "Please upload a document first.",
      });
    }

    const validation = validateMessage(message);
    if (!validation.isValid) {
      logAuditEvent({
        userId,
        operationType: "chat_protected",
        status: "failed",
        errorCategory: "ValidationError",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "ValidationError",
        message: validation.error,
      });
    }

    const injection = detectPromptInjection(message);
    if (injection.isSuspicious) {
      logAuditEvent({
        userId,
        operationType: "blocked_request",
        status: "blocked",
        errorCategory: "PromptInjectionDetected",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "SecurityError",
        message: "Message contains suspicious content patterns",
      });
    }

    const contentCheck = checkContentFilter(message);
    if (contentCheck.shouldBlock) {
      logAuditEvent({
        userId,
        operationType: "blocked_request",
        status: "blocked",
        errorCategory: "ContentPolicyViolation",
        processingDurationMs: Date.now() - startedAt,
      });
      return res.status(400).json({
        error: "ContentPolicyError",
        message: contentCheck.reason,
      });
    }

    const anonymizer = getConfiguredAnonymizer();
    const stateManager = getStateManager();
    const requestId = stateManager.generateRequestId();

    let seedMapping: Record<string, string> | undefined;
    if (mappingRequestId) {
      const lookup = stateManager.retrieveMappingAuthorized(mappingRequestId, userId);
      if (lookup.status === "forbidden_user" || lookup.status === "forbidden_document") {
        logAuditEvent({
          userId,
          operationType: "blocked_request",
          status: "blocked",
          errorCategory: "CrossUserAccessDenied",
          processingDurationMs: Date.now() - startedAt,
        });
        return res.status(403).json({
          error: "ForbiddenError",
          message: "Access denied: protected document mapping belongs to another user.",
        });
      }
      if (lookup.status === "ok") {
        seedMapping = lookup.mapping;
      } else if (attachedDocuments.length > 0) {
        return res.status(404).json({
          error: "MappingExpired",
          message: "Protected document mapping expired. Please re-upload your document.",
        });
      }
    }

    const session = anonymizer.createSession(seedMapping);
    const anonymizedPrompt = session.anonymizeTextSegment(message);

    // Ensure defense-in-depth anonymization on any attached protected document context
    const MAX_TOTAL_CONTEXT_CHARS = 120_000;
    let remainingBudget = MAX_TOTAL_CONTEXT_CHARS;
    const protectedDocSections: string[] = [];

    for (let i = 0; i < attachedDocuments.length; i++) {
      const doc = attachedDocuments[i];
      if (remainingBudget <= 0) break;
      const safeSegment = session.anonymizeTextSegment(doc.protected_text);
      const clipped =
        safeSegment.length > remainingBudget
          ? `${safeSegment.slice(0, remainingBudget)}\n...[truncated for context limit]`
          : safeSegment;
      remainingBudget -= clipped.length;
      protectedDocSections.push(
        `=== Document ${i + 1}: ${doc.filename} (${doc.file_format.toUpperCase()}) ===\n${clipped}`
      );
    }

    const combinedProtectedPayload =
      protectedDocSections.length > 0
        ? `Protected Document Context (all sensitive entities have been replaced with placeholders):\n\n${protectedDocSections.join(
            "\n\n"
          )}\n\nUser Prompt:\n${anonymizedPrompt}`
        : anonymizedPrompt;

    const mergedMapping = session.getMapping();
    const sessionEntities = session.getEntitiesFound();
    const categoriesSet = new Set<string>(Object.keys(session.getCategoryCounts()));
    for (const placeholder of Object.keys(mergedMapping)) {
      const m = /^\[([A-Z0-9_]+)_\d+\]$/.exec(placeholder);
      if (m) categoriesSet.add(m[1]);
    }
    const categories = Array.from(categoriesSet).sort();

    stateManager.storeMapping(requestId, mergedMapping, {
      userId,
      sourceType: "chat",
      entityCount: Object.keys(mergedMapping).length,
      categories,
    });

    const entitiesDetected = sessionEntities.map((e) => ({
      type: e.type,
      original: e.original,
      placeholder: e.placeholder,
      confidence: e.confidence,
    }));

    // Include seeded document mappings in entitiesDetected if not already listed from prompt
    const seenPairs = new Set(entitiesDetected.map((e) => `${e.placeholder}::${e.original}`));
    for (const [placeholder, original] of Object.entries(mergedMapping)) {
      const key = `${placeholder}::${original}`;
      if (!seenPairs.has(key)) {
        const typeMatch = /^\[([A-Z0-9_]+)_\d+\]$/.exec(placeholder);
        entitiesDetected.push({
          type: typeMatch?.[1] || "PII",
          original,
          placeholder,
          confidence: 1.0,
        });
      }
    }

    try {
      // ONLY protected document text + placeholders + anonymized prompt are transmitted to Gemini
      const { text: llmResponse, model: usedModel } = await generateProtectedChatResponse({
        anonymizedMessage: combinedProtectedPayload,
        systemPrompt,
        model,
      });

      const finalResponse = anonymizer.deAnonymize(llmResponse, mergedMapping);

      logAuditEvent({
        userId,
        operationType: "chat_protected",
        documentFilename:
          attachedDocuments.length === 1
            ? attachedDocuments[0].filename
            : attachedDocuments.length > 1
              ? `${attachedDocuments.length}_documents`
              : null,
        fileFormat:
          attachedDocuments.length === 1 ? attachedDocuments[0].file_format : null,
        detectedPiiCount: entitiesDetected.length,
        piiCategories: categories,
        anonymizedCount: entitiesDetected.length,
        llmProvider: `Gemini (${usedModel})`,
        processingDurationMs: Date.now() - startedAt,
        status: "success",
      });

      return res.json({
        request_id: requestId,
        original_message: message,
        anonymized_message: combinedProtectedPayload,
        llm_response: llmResponse,
        final_response: finalResponse,
        model: usedModel,
        entities_detected: entitiesDetected,
      });
    } catch (err) {
      const error = err as Error & { status?: number; statusCode?: number; code?: string };
      const statusCode = error.statusCode || error.status || 500;
      const errorCategory =
        error.code === "MISSING_API_KEY" ? "MissingApiKey" : "GeminiUpstreamError";

      if (error.code === "MISSING_API_KEY") {
        console.warn("Chat request skipped LLM call: GEMINI_API_KEY not configured");
      } else {
        console.error("Chat error:", error.message);
      }

      logAuditEvent({
        userId,
        operationType: "chat_protected",
        detectedPiiCount: entitiesDetected.length,
        piiCategories: categories,
        anonymizedCount: entitiesDetected.length,
        llmProvider: "Gemini",
        processingDurationMs: Date.now() - startedAt,
        status: "failed",
        errorCategory,
      });

      return res.status(statusCode).json({
        error: error.code === "MISSING_API_KEY" ? "ConfigurationError" : "LLMError",
        message: error.message || "Failed to process chat request",
        request_id: requestId,
        original_message: message,
        anonymized_message: combinedProtectedPayload,
        entities_detected: entitiesDetected,
      });
    }
  }

  // === Document Upload & Anonymization Endpoints ===

  app.post(
    "/api/documents/anonymize",
    requireAuthMiddleware,
    upload.array("files", 10),
    async (req: AuthenticatedRequest, res: express.Response) => {
      const userId = req.user!.id;
      const files = (req.files as Express.Multer.File[]) || [];

      if (files.length === 0) {
        return res.status(400).json({
          error: "ValidationError",
          message: "Please select at least one document to upload.",
        });
      }

      const settings = getPrivacySettings();
      const anonymizer = getConfiguredAnonymizer();
      const stateManager = getStateManager();
      const db = initDatabase();

      const results: Array<Record<string, unknown>> = [];

      for (const file of files) {
        const docStartedAt = Date.now();
        const documentId = `doc_${crypto.randomUUID().slice(0, 12)}`;
        const requestId = stateManager.generateRequestId();
        const rawFilename = sanitizeFilename(file.originalname);
        const rawExt = path.extname(rawFilename).toLowerCase().replace(/^\./, "") || "unknown";

        try {
          const { safeFilename, format } = await validateUploadedFile(
            file.originalname,
            file.buffer,
            settings.max_upload_mb
          );

          const processed = await processDocumentAnonymization({
            buffer: file.buffer,
            format,
            anonymizer,
            enableOcr: settings.enable_ocr,
          });

          const expiresAt = Date.now() + settings.mapping_ttl_seconds * 1000;
          const artifactName = `${documentId}_anonymized.${format}`;
          const artifactPath = resolveArtifactPath(artifactName);
          fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
          fs.writeFileSync(artifactPath, processed.outputBuffer);

          stateManager.storeMapping(requestId, processed.mapping, {
            userId,
            documentId,
            sourceType: "document",
            documentFilename: safeFilename,
            fileFormat: format,
            entityCount: processed.entityCount,
            categories: processed.categories,
          });

          db.prepare(
            `INSERT INTO processed_documents (
              document_id, request_id, user_id, filename, file_format, file_size_bytes,
              ocr_used, entity_count, categories_json, category_counts_json, status,
              error_message, anonymized_artifact_name, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            documentId,
            requestId,
            userId,
            safeFilename,
            format,
            file.buffer.length,
            processed.ocrUsed ? 1 : 0,
            processed.entityCount,
            JSON.stringify(processed.categories),
            JSON.stringify(processed.categoryCounts),
            "success",
            null,
            artifactName,
            expiresAt,
            new Date().toISOString()
          );

          logAuditEvent({
            userId,
            operationType: "document_anonymize",
            documentFilename: safeFilename,
            fileFormat: format,
            detectedPiiCount: processed.entityCount,
            piiCategories: processed.categories,
            anonymizedCount: processed.entityCount,
            processingDurationMs: Date.now() - docStartedAt,
            status: "success",
          });

          results.push({
            document_id: documentId,
            request_id: requestId,
            filename: safeFilename,
            file_format: format,
            file_size_bytes: file.buffer.length,
            status: "success",
            ocr_used: processed.ocrUsed,
            entity_count: processed.entityCount,
            categories: processed.categories,
            category_counts: processed.categoryCounts,
            extracted_preview: processed.extractedPreview,
            anonymized_preview: processed.anonymizedPreview,
            download_url: `/api/documents/${documentId}/download`,
            expires_at: expiresAt,
          });
        } catch (err) {
          const isValidation = err instanceof FileValidationError;
          const errorCategory = isValidation ? err.errorCategory : "ProcessingFailed";
          const errorMessage =
            err instanceof Error ? err.message : "Failed to process document";

          db.prepare(
            `INSERT INTO processed_documents (
              document_id, request_id, user_id, filename, file_format, file_size_bytes,
              ocr_used, entity_count, categories_json, category_counts_json, status,
              error_message, anonymized_artifact_name, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            documentId,
            requestId,
            userId,
            rawFilename,
            rawExt,
            file.buffer?.length || 0,
            0,
            0,
            "[]",
            "{}",
            "failed",
            errorMessage,
            null,
            Date.now(),
            new Date().toISOString()
          );

          logAuditEvent({
            userId,
            operationType: "document_anonymize",
            documentFilename: rawFilename,
            fileFormat: rawExt,
            processingDurationMs: Date.now() - docStartedAt,
            status: "failed",
            errorCategory,
          });

          results.push({
            document_id: documentId,
            request_id: requestId,
            filename: rawFilename,
            file_format: rawExt,
            file_size_bytes: file.buffer?.length || 0,
            status: "failed",
            error_category: errorCategory,
            error: errorMessage,
          });
        }
      }

      return res.json({
        processed_count: results.length,
        results,
      });
    }
  );

  app.get(
    "/api/documents/:documentId/download",
    requireAuthMiddleware,
    (req: AuthenticatedRequest, res: express.Response) => {
      const db = initDatabase();
      const rawId = req.params.documentId;
      const documentId = Array.isArray(rawId) ? rawId[0] : rawId;

      const doc = db
        .prepare("SELECT * FROM processed_documents WHERE document_id = ?")
        .get(documentId) as Record<string, unknown> | undefined;

      if (!doc) {
        return res.status(404).json({
          error: "NotFoundError",
          message: "Document not found.",
        });
      }

      if (String(doc.user_id) !== req.user!.id) {
        logAuditEvent({
          userId: req.user!.id,
          operationType: "blocked_request",
          documentFilename: String(doc.filename),
          fileFormat: String(doc.file_format),
          status: "blocked",
          errorCategory: "CrossUserDownloadDenied",
        });
        return res.status(403).json({
          error: "ForbiddenError",
          message: "Access denied: document belongs to another user.",
        });
      }

      if (Number(doc.expires_at) <= Date.now() || !doc.anonymized_artifact_name) {
        return res.status(410).json({
          error: "ExpiredError",
          message: "Anonymized document artifact has expired and was cleaned up.",
        });
      }

      const artifactPath = resolveArtifactPath(String(doc.anonymized_artifact_name));
      if (!fs.existsSync(artifactPath)) {
        return res.status(404).json({
          error: "NotFoundError",
          message: "Anonymized document file is no longer on disk.",
        });
      }

      const format = String(doc.file_format) as keyof typeof FORMAT_CONTENT_TYPES;
      const baseName = path.parse(String(doc.filename)).name;
      const downloadName = `${baseName}_anonymized.${format}`;

      res.setHeader(
        "Content-Type",
        FORMAT_CONTENT_TYPES[format] || "application/octet-stream"
      );
      res.setHeader("Content-Disposition", `attachment; filename="${downloadName}"`);
      return res.sendFile(artifactPath);
    }
  );

  app.post(
    "/api/documents/restore",
    requireAuthMiddleware,
    upload.single("file"),
    async (req: AuthenticatedRequest, res: express.Response) => {
      const startedAt = Date.now();
      const userId = req.user!.id;
      const file = req.file;
      const requestId =
        typeof req.body?.request_id === "string" ? req.body.request_id.trim() : "";
      const expectedDocumentId =
        typeof req.body?.document_id === "string" && req.body.document_id.trim()
          ? req.body.document_id.trim()
          : undefined;

      if (!file) {
        return res.status(400).json({
          error: "ValidationError",
          message: "Please upload an anonymized document to restore.",
        });
      }
      if (!requestId) {
        return res.status(400).json({
          error: "ValidationError",
          message: "Please provide the Session / Request ID associated with this document.",
        });
      }

      const settings = getPrivacySettings();
      const stateManager = getStateManager();
      const anonymizer = getConfiguredAnonymizer();

      try {
        const { safeFilename, format } = await validateUploadedFile(
          file.originalname,
          file.buffer,
          settings.max_upload_mb
        );

        const lookup = stateManager.retrieveMappingAuthorized(
          requestId,
          userId,
          expectedDocumentId
        );

        if (lookup.status === "not_found" || lookup.status === "expired") {
          logAuditEvent({
            userId,
            operationType: "document_deanonymize",
            documentFilename: safeFilename,
            fileFormat: format,
            status: "failed",
            errorCategory:
              lookup.status === "expired" ? "MappingExpired" : "MappingNotFound",
            processingDurationMs: Date.now() - startedAt,
          });
          return res.status(404).json({
            error: "NotFoundError",
            message:
              lookup.status === "expired"
                ? "Document mapping has expired."
                : "No mapping found for the provided Request ID.",
          });
        }

        if (lookup.status === "forbidden_user") {
          logAuditEvent({
            userId,
            operationType: "document_deanonymize",
            documentFilename: safeFilename,
            fileFormat: format,
            status: "blocked",
            errorCategory: "CrossUserAccessDenied",
            processingDurationMs: Date.now() - startedAt,
          });
          return res.status(403).json({
            error: "ForbiddenError",
            message: "Access denied: this document mapping belongs to another user.",
          });
        }

        if (lookup.status === "forbidden_document") {
          logAuditEvent({
            userId,
            operationType: "document_deanonymize",
            documentFilename: safeFilename,
            fileFormat: format,
            status: "blocked",
            errorCategory: "CrossDocumentAccessDenied",
            processingDurationMs: Date.now() - startedAt,
          });
          return res.status(403).json({
            error: "ForbiddenError",
            message: "Access denied: Request ID does not match the specified Document ID.",
          });
        }

        // Prevent cross-format restoration mismatch if mapping came from a different document format
        if (
          lookup.metadata.file_format &&
          lookup.metadata.file_format !== format
        ) {
          logAuditEvent({
            userId,
            operationType: "document_deanonymize",
            documentFilename: safeFilename,
            fileFormat: format,
            status: "blocked",
            errorCategory: "DocumentFormatMismatch",
            processingDurationMs: Date.now() - startedAt,
          });
          return res.status(400).json({
            error: "ValidationError",
            message: `Format mismatch: mapping belongs to a .${lookup.metadata.file_format} document, not .${format}.`,
          });
        }

        const restored = await restoreDocumentContent({
          buffer: file.buffer,
          format,
          mapping: lookup.mapping,
          anonymizer,
        });

        const baseName = path.parse(safeFilename).name.replace(/_anonymized$/i, "");
        const restoredFilename = `${baseName}_restored.${format}`;

        logAuditEvent({
          userId,
          operationType: "document_deanonymize",
          documentFilename: safeFilename,
          fileFormat: format,
          piiCategories: lookup.metadata.categories,
          processingDurationMs: Date.now() - startedAt,
          status: "success",
        });

        return res.json({
          status: "success",
          restored_filename: restoredFilename,
          content_type: restored.contentType,
          restored_preview: restored.restoredPreview,
          file_base64: restored.outputBuffer.toString("base64"),
        });
      } catch (err) {
        const isValidation = err instanceof FileValidationError;
        const errorCategory = isValidation ? err.errorCategory : "RestorationFailed";
        const message = err instanceof Error ? err.message : "Failed to restore document";

        logAuditEvent({
          userId,
          operationType: "document_deanonymize",
          documentFilename: sanitizeFilename(file.originalname),
          status: "failed",
          errorCategory,
          processingDurationMs: Date.now() - startedAt,
        });

        return res.status(isValidation ? err.statusCode : 500).json({
          error: errorCategory,
          message,
        });
      }
    }
  );

  app.get("/api/documents", requireAuthMiddleware, (req: AuthenticatedRequest, res) => {
    cleanupExpiredRecords();
    const db = initDatabase();
    const docs = db
      .prepare(
        `SELECT document_id, request_id, filename, file_format, file_size_bytes,
                ocr_used, entity_count, categories_json, category_counts_json,
                status, error_message, anonymized_artifact_name, expires_at, created_at
         FROM processed_documents
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 100`
      )
      .all(req.user!.id) as Array<Record<string, unknown>>;

    const stateManager = getStateManager();
    const activeMappings = stateManager.listUserMappings(req.user!.id);

    res.json({
      documents: docs.map((d) => ({
        document_id: String(d.document_id),
        request_id: String(d.request_id),
        filename: String(d.filename),
        file_format: String(d.file_format),
        file_size_bytes: Number(d.file_size_bytes),
        ocr_used: Boolean(d.ocr_used),
        entity_count: Number(d.entity_count),
        categories: JSON.parse(String(d.categories_json || "[]")) as string[],
        category_counts: JSON.parse(String(d.category_counts_json || "{}")) as Record<string, number>,
        status: String(d.status),
        error_message: d.error_message ? String(d.error_message) : null,
        download_available:
          Boolean(d.anonymized_artifact_name) && Number(d.expires_at) > Date.now(),
        download_url: `/api/documents/${String(d.document_id)}/download`,
        expires_at: Number(d.expires_at),
        created_at: String(d.created_at),
      })),
      active_mappings: activeMappings,
    });
  });

  // === Dashboard Metrics, Audit Logs & Privacy Settings ===

  app.get("/api/dashboard/metrics", requireAuthMiddleware, (_req, res) => {
    cleanupExpiredRecords();
    res.json(getDashboardMetrics());
  });

  app.get("/api/audit-logs", requireAuthMiddleware, (req, res) => {
    const search = typeof req.query.search === "string" ? req.query.search : undefined;
    const operationType =
      typeof req.query.operationType === "string" ? req.query.operationType : undefined;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined;
    const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const offset = req.query.offset ? Number(req.query.offset) : 0;

    res.json(
      queryAuditLogs({ search, operationType, status, dateFrom, dateTo, limit, offset })
    );
  });

  app.get("/api/audit-logs/export", requireAuthMiddleware, (req, res) => {
    const search = typeof req.query.search === "string" ? req.query.search : undefined;
    const operationType =
      typeof req.query.operationType === "string" ? req.query.operationType : undefined;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined;
    const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo : undefined;

    const csv = exportAuditLogsCsv({ search, operationType, status, dateFrom, dateTo });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="privacy_gateway_audit_logs.csv"');
    res.send(csv);
  });

  app.get("/api/settings", requireAuthMiddleware, (_req, res) => {
    res.json(getPrivacySettings());
  });

  app.put("/api/settings", requireAuthMiddleware, (req: AuthenticatedRequest, res) => {
    const body = req.body || {};
    const updated = updatePrivacySettings({
      mapping_ttl_seconds:
        typeof body.mapping_ttl_seconds === "number" ? body.mapping_ttl_seconds : undefined,
      max_upload_mb: typeof body.max_upload_mb === "number" ? body.max_upload_mb : undefined,
      score_threshold:
        typeof body.score_threshold === "number" ? body.score_threshold : undefined,
      enable_indian_recognizers:
        typeof body.enable_indian_recognizers === "boolean"
          ? body.enable_indian_recognizers
          : undefined,
      enable_ocr: typeof body.enable_ocr === "boolean" ? body.enable_ocr : undefined,
      require_auth_for_restoration:
        typeof body.require_auth_for_restoration === "boolean"
          ? body.require_auth_for_restoration
          : undefined,
      auto_cleanup_temp_files:
        typeof body.auto_cleanup_temp_files === "boolean"
          ? body.auto_cleanup_temp_files
          : undefined,
    });

    logAuditEvent({
      userId: req.user!.id,
      operationType: "auth_access",
      status: "success",
    });

    res.json(updated);
  });

  app.post("/api/maintenance/cleanup", requireAuthMiddleware, (_req, res) => {
    const result = cleanupExpiredRecords();
    res.json(result);
  });

  // === Mount Core & Legacy Routes ===

  app.get("/health", handleHealth);
  app.get("/api/health", handleHealth);

  app.get("/entities", handleEntities);
  app.get("/api/entities", handleEntities);

  app.post("/anonymize", optionalAuthMiddleware, handleAnonymize);
  app.post("/api/anonymize", optionalAuthMiddleware, handleAnonymize);

  app.post("/deanonymize", optionalAuthMiddleware, handleDeAnonymize);
  app.post("/api/deanonymize", optionalAuthMiddleware, handleDeAnonymize);

  app.delete("/mapping/:requestId", optionalAuthMiddleware, handleDeleteMapping);
  app.delete("/api/mapping/:requestId", optionalAuthMiddleware, handleDeleteMapping);

  app.post("/chat", optionalAuthMiddleware, handleChat);
  app.post("/api/chat", optionalAuthMiddleware, handleChat);

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({
            error: "FileTooLarge",
            message: "Uploaded file exceeds the maximum allowed upload size.",
          });
        }
        return res.status(400).json({
          error: "UploadError",
          message: err.message || "Invalid file upload.",
        });
      }
      return next(err);
    }
  );

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === "production";
  const distDir = path.resolve(__dirname, "dist");

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get("/{*path}", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  // Periodic cleanup for expired mappings & temp artifacts
  setInterval(() => {
    try {
      const settings = getPrivacySettings();
      if (settings.auto_cleanup_temp_files) {
        cleanupExpiredRecords();
      }
    } catch {
      // Ignore background cleanup errors
    }
  }, 60_000).unref();

  app.listen(PORT, HOST, () => {
    console.log(`AI Privacy Gateway running on http://${HOST}:${PORT}`);
  });
}

const isEntryPoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  startServer();
}
