import React, { useRef, useState } from "react";
import { Paperclip, X } from "lucide-react";
import type { ChatResponseData, ProtectedChatFile } from "../types.ts";

interface ProtectedChatViewProps {
  token: string;
  maxUploadMb?: number;
  onActivityLogged: () => void;
}

const CHAT_EXAMPLES = [
  "Hi, I'm Rahul Sharma (rahul.sharma@gmail.com, +91-9876543210). Can you help me write a professional bio for LinkedIn?",
  "Summarize this complaint: Customer John Smith (SSN: 123-45-6789) ordered laptop #12345 but it arrived damaged.",
  "Write feedback for student Ananya Krishnan (ananya.k@university.edu) who scored 78/100 on data structures.",
  "Explain why this transaction was flagged: Rs. 50,000 from Vikram Singh (IFSC: HDFC0001234) at 2:30 AM.",
];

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

function getExtension(filename: string): string {
  const parts = filename.toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() || "" : "";
}

export function ProtectedChatView({
  token,
  maxUploadMb = 15,
  onActivityLogged,
}: ProtectedChatViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [model, setModel] = useState("gemini-3.8-flash");
  const [loading, setLoading] = useState(false);
  const [protectingFiles, setProtectingFiles] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<ProtectedChatFile[]>([]);
  const [mappingRequestId, setMappingRequestId] = useState<string>("");
  const [expandedFileIds, setExpandedFileIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChatResponseData | null>(null);

  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;

    const incoming = Array.from(fileList);
    const maxBytes = maxUploadMb * 1024 * 1024;
    const validFiles: File[] = [];

    for (const file of incoming) {
      const ext = getExtension(file.name);
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        setError(
          "Unsupported file type. Please upload PDF, DOCX, TXT, CSV, XLSX, PPTX, JPG, JPEG, or PNG."
        );
        continue;
      }
      if (file.size === 0) {
        setError("Unable to extract information from this file. Please try another file.");
        continue;
      }
      if (file.size > maxBytes) {
        setError(`File '${file.name}' exceeds the maximum upload size of ${maxUploadMb} MB.`);
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) return;

    setProtectingFiles(true);
    setError(null);

    try {
      const formData = new FormData();
      for (const file of validFiles.slice(0, 10)) {
        formData.append("files", file);
      }
      if (mappingRequestId) {
        formData.append("existing_mapping_request_id", mappingRequestId);
      }

      const res = await fetch("/api/chat/protect-files", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      const data = await res.json();
      onActivityLogged();

      if (!res.ok) {
        setError(data.message || "Unable to extract information from this file. Please try another file.");
        return;
      }

      if (data.mapping_request_id) {
        setMappingRequestId(data.mapping_request_id);
      }

      const returnedFiles: ProtectedChatFile[] = data.files || [];
      const succeeded = returnedFiles.filter((f) => f.status === "protected");
      const failed = returnedFiles.filter((f) => f.status === "failed");

      if (succeeded.length > 0) {
        setAttachedFiles((prev) => [...prev, ...succeeded].slice(0, 10));
      }
      if (failed.length > 0) {
        setError(
          failed[0].error || "Unable to extract information from this file. Please try another file."
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to extract information from this file. Please try another file."
      );
    } finally {
      setProtectingFiles(false);
    }
  }

  function removeAttachedFile(fileId: string) {
    setAttachedFiles((prev) => {
      const next = prev.filter((f) => f.file_id !== fileId);
      if (next.length === 0) {
        setMappingRequestId("");
      }
      return next;
    });
    setExpandedFileIds((prev) => {
      const copy = { ...prev };
      delete copy[fileId];
      return copy;
    });
  }

  function toggleFileMappings(fileId: string) {
    setExpandedFileIds((prev) => ({ ...prev, [fileId]: !prev[fileId] }));
  }

  async function handleSend() {
    if (!message.trim()) {
      setError("Please enter a message.");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const protectedDocsPayload = attachedFiles
        .filter((f) => f.status === "protected" && f.protected_text)
        .map((f) => ({
          filename: f.filename,
          file_format: f.file_format,
          protected_text: f.protected_text,
        }));

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          message,
          system_prompt: systemPrompt.trim() || undefined,
          model,
          mapping_request_id: mappingRequestId || undefined,
          attached_documents:
            protectedDocsPayload.length > 0 ? protectedDocsPayload : undefined,
        }),
      });
      
const contentType = res.headers.get("content-type") || "";

if (!contentType.includes("application/json")) {
  const responseText = await res.text();

  throw new Error(
    `Expected JSON but received HTML or another response. HTTP status: ${res.status}. Response: ${responseText.slice(0, 200)}`
  );
}

const data = await res.json();
onActivityLogged();

      

      if (!res.ok) {
        if (data.anonymized_message) {
          setResult({
            request_id: data.request_id || "",
            original_message: data.original_message || message,
            anonymized_message: data.anonymized_message,
            llm_response: "",
            final_response: "",
            entities_detected: data.entities_detected || [],
          });
        } else {
          setResult(null);
        }
        setError(data.message || "Failed to process chat request.");
        return;
      }

      setResult(data);
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : "Network error while contacting server.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Protected AI Chat</h1>
          <p className="page-subtitle">
            Only anonymized placeholders are sent to Gemini. Encrypted mappings stay local and responses are restored locally.
          </p>
        </div>
      </div>

      <div className="surface">
        <div className="grid-2">
          <div className="field">
            <label htmlFor="chat-model">Gemini Model</label>
            <select
              id="chat-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              <option value="gemini-3.8-flash">gemini-3.8-flash</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
              <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="chat-system">Optional System Prompt</label>
            <input
              id="chat-system"
              type="text"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Optional instructions for Gemini..."
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="chat-message">Your Message (with PII)</label>
          <textarea
            id="chat-message"
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Hi, I'm Rahul Sharma (rahul.sharma@gmail.com, PAN: ABCDE1234F). Draft a short summary."
          />
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-accent"
            onClick={handleSend}
            disabled={loading || protectingFiles}
          >
            {loading ? "Processing with Privacy Pipeline..." : "Send to Gemini (Protected)"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading || protectingFiles}
          >
            <Paperclip size={15} />
            {protectingFiles ? "Protecting File(s)..." : "Attach File(s)"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.csv,.xlsx,.pptx,.jpg,.jpeg,.png,image/jpeg,image/jpg,image/png"
            style={{ display: "none" }}
            onChange={(e) => {
              handleFilesSelected(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setMessage("");
              setAttachedFiles([]);
              setMappingRequestId("");
              setExpandedFileIds({});
              setResult(null);
              setError(null);
            }}
          >
            Clear
          </button>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Supported files: PDF, DOCX, TXT, CSV, XLSX, PPTX, JPG, JPEG, PNG
          </span>
        </div>

        {attachedFiles.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
              Protected Document Context ({attachedFiles.length})
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Status</th>
                    <th className="num">Detected PII</th>
                    <th className="num">Replaced</th>
                    <th>Details</th>
                    <th style={{ width: 52 }}>Remove</th>
                  </tr>
                </thead>
                <tbody>
                  {attachedFiles.map((file) => {
                    const isExpanded = Boolean(expandedFileIds[file.file_id]);
                    const entities = file.entities || [];
                    return (
                      <React.Fragment key={file.file_id}>
                        <tr>
                          <td>
                            <div style={{ fontWeight: 500 }}>{file.filename}</div>
                            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                              {file.file_format.toUpperCase()}
                              {file.ocr_used ? " · OCR Extracted" : ""}
                            </div>
                          </td>
                          <td>
                            <span className="status-text status-success">Protected ✓</span>
                          </td>
                          <td className="num">{file.detected_count ?? 0}</td>
                          <td className="num">{file.anonymized_count ?? 0}</td>
                          <td>
                            {entities.length > 0 ? (
                              <button
                                type="button"
                                className="btn btn-secondary"
                                style={{ padding: "4px 10px", minHeight: 28, fontSize: 12 }}
                                onClick={() => toggleFileMappings(file.file_id)}
                              >
                                {isExpanded ? "Hide Mappings" : "View Mappings"}
                              </button>
                            ) : (
                              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                                No PII detected
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ padding: "4px 8px", minHeight: 28 }}
                              onClick={() => removeAttachedFile(file.file_id)}
                              aria-label={`Remove ${file.filename}`}
                            >
                              <X size={14} />
                            </button>
                          </td>
                        </tr>
                        {isExpanded && entities.length > 0 && (
                          <tr>
                            <td colSpan={6} style={{ background: "var(--surface-2)" }}>
                              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                                Original → Protected ({file.filename})
                              </div>
                              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                {entities.map((ent, idx) => (
                                  <div
                                    key={`${file.file_id}-${idx}`}
                                    style={{ fontSize: 12.5, display: "flex", gap: 8, flexWrap: "wrap" }}
                                  >
                                    <span>{ent.original}</span>
                                    <span aria-hidden="true">→</span>
                                    <code className="mono">{ent.placeholder}</code>
                                    <span style={{ color: "var(--text-muted)" }}>({ent.type})</span>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div style={{ marginTop: 18 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-muted)", marginBottom: 8 }}>
            Sample prompts
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {CHAT_EXAMPLES.map((ex, idx) => (
              <button
                key={idx}
                type="button"
                className="example-btn"
                onClick={() => setMessage(ex)}
                title={ex}
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" style={{ marginTop: 16 }} role="alert">
          {error}
        </div>
      )}

      {result && (
        <div className="surface" style={{ marginTop: 20 }}>
          <div className="meta-inline" style={{ marginBottom: 14 }}>
            <span>Request ID: <code className="mono">{result.request_id}</code></span>
            <span aria-hidden="true">·</span>
            <span>Model: {result.model || model}</span>
            <span aria-hidden="true">·</span>
            <span>Entities detected: {result.entities_detected.length}</span>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Step 1: Original Prompt (Local Only)</label>
              <textarea rows={4} readOnly value={result.original_message} />
            </div>
            <div className="field">
              <label>Step 2: Anonymized Payload Sent to Gemini</label>
              <textarea rows={4} readOnly value={result.anonymized_message} />
            </div>
            <div className="field">
              <label>Step 3: Raw Gemini Response (With Placeholders)</label>
              <textarea rows={4} readOnly value={result.llm_response} />
            </div>
            <div className="field">
              <label>Step 4: Locally Restored Final Response</label>
              <textarea rows={4} readOnly value={result.final_response} />
            </div>
          </div>

          {result.entities_detected.length > 0 && (
            <>
              <hr className="divider" />
              <h3 className="section-heading">Entities Protected in Prompt</h3>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Placeholder</th>
                      <th>Original Value</th>
                      <th className="num">Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.entities_detected.map((e, i) => (
                      <tr key={i}>
                        <td className="mono">{e.type}</td>
                        <td className="mono">{e.placeholder}</td>
                        <td>{e.original}</td>
                        <td className="num">{e.confidence.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
