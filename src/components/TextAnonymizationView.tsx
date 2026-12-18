import React, { useState } from "react";
import type { TextAnonymizeData } from "../types.ts";

interface TextAnonymizationViewProps {
  token: string;
  onActivityLogged: () => void;
}

const TEXT_EXAMPLES = [
  "Summarize this customer complaint: Hi, I'm Rahul Sharma (rahul.sharma@gmail.com, +91-9876543210). I ordered a laptop on Dec 1st but it arrived damaged.",
  "Dear HR, I'm Priya Patel applying for the Software Engineer role. Contact: priya.patel@outlook.com, Phone: 8765432109, PAN: ABCDE1234F.",
  "Patient John Smith (DOB: 15/03/1985, SSN: 123-45-6789) presented with chest pain. Dr. Sarah Johnson prescribed medication.",
  "Transaction: Rs. 50,000 from account holder Vikram Singh (Account: 12345678901, IFSC: HDFC0001234, Aadhaar: 2345 6789 0123).",
];

export function TextAnonymizationView({
  token,
  onActivityLogged,
}: TextAnonymizationViewProps) {
  const [inputText, setInputText] = useState("");
  const [anonLoading, setAnonLoading] = useState(false);
  const [anonError, setAnonError] = useState<string | null>(null);
  const [anonResult, setAnonResult] = useState<TextAnonymizeData | null>(null);

  const [restoreInput, setRestoreInput] = useState("");
  const [restoreSessionId, setRestoreSessionId] = useState("");
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoredText, setRestoredText] = useState("");

  async function handleAnonymize() {
    if (!inputText.trim()) {
      setAnonError("Please enter text to anonymize.");
      return;
    }
    setAnonLoading(true);
    setAnonError(null);

    try {
      const res = await fetch("/api/anonymize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: inputText }),
      });
      const data = await res.json();
      onActivityLogged();

      if (!res.ok) {
        setAnonError(data.message || "Anonymization failed.");
        return;
      }

      setAnonResult(data);
      setRestoreSessionId(data.request_id);
      setRestoreInput(data.anonymized_text);
      setRestoredText("");
      setRestoreError(null);
    } catch (err) {
      setAnonError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setAnonLoading(false);
    }
  }

  async function handleRestore() {
    if (!restoreInput.trim() || !restoreSessionId.trim()) {
      setRestoreError("Provide both anonymized text and a Request ID.");
      return;
    }
    setRestoreLoading(true);
    setRestoreError(null);

    try {
      const res = await fetch("/api/deanonymize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          text: restoreInput,
          request_id: restoreSessionId.trim(),
        }),
      });
      const data = await res.json();
      onActivityLogged();

      if (!res.ok) {
        setRestoredText("");
        setRestoreError(data.message || "Restoration failed.");
        return;
      }

      setRestoredText(data.original_text);
    } catch (err) {
      setRestoredText("");
      setRestoreError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setRestoreLoading(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Text Anonymization</h1>
          <p className="page-subtitle">
            Detect standard and Indian PII entities, replace them with consistent placeholders, and restore authorized text.
          </p>
        </div>
      </div>

      <div className="grid-2">
        <div className="surface">
          <h2 className="section-heading">Anonymize Text</h2>
          <div className="field">
            <label htmlFor="text-anon-input">Source Text</label>
            <textarea
              id="text-anon-input"
              rows={6}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Paste text containing names, emails, phones, PAN, Aadhaar, IFSC, SSN..."
            />
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={handleAnonymize}
            disabled={anonLoading}
          >
            {anonLoading ? "Scanning..." : "Anonymize Text"}
          </button>

          {anonError && (
            <div className="alert alert-error" style={{ marginTop: 12 }}>
              {anonError}
            </div>
          )}

          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-muted)", marginBottom: 8 }}>
              Examples
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {TEXT_EXAMPLES.map((ex, i) => (
                <button
                  key={i}
                  type="button"
                  className="example-btn"
                  onClick={() => setInputText(ex)}
                  title={ex}
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="surface">
          <h2 className="section-heading">Anonymized Output &amp; Authorized Restoration</h2>
          <div className="field">
            <label htmlFor="text-anon-output">Anonymized Text</label>
            <textarea
              id="text-anon-output"
              rows={5}
              readOnly
              value={anonResult?.anonymized_text ?? ""}
            />
          </div>

          <div className="field">
            <label htmlFor="text-request-id">Encrypted Mapping Request ID</label>
            <input
              id="text-request-id"
              type="text"
              className="mono"
              value={restoreSessionId}
              onChange={(e) => setRestoreSessionId(e.target.value)}
              placeholder="Request ID generated after anonymization"
            />
          </div>

          <div className="field">
            <label htmlFor="text-restore-input">Text With Placeholders to Restore</label>
            <textarea
              id="text-restore-input"
              rows={3}
              value={restoreInput}
              onChange={(e) => setRestoreInput(e.target.value)}
              placeholder="Paste anonymized text or LLM output containing [PERSON_1]..."
            />
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleRestore}
            disabled={restoreLoading}
          >
            {restoreLoading ? "Restoring..." : "Restore Original Text"}
          </button>

          {restoreError && (
            <div className="alert alert-error" style={{ marginTop: 12 }}>
              {restoreError}
            </div>
          )}

          {restoredText && (
            <div className="field" style={{ marginTop: 14, marginBottom: 0 }}>
              <label>Restored Text</label>
              <textarea rows={4} readOnly value={restoredText} />
            </div>
          )}
        </div>
      </div>

      {anonResult && (
        <div className="surface" style={{ marginTop: 20 }}>
          <h2 className="section-heading">
            Detected PII Entities ({anonResult.entities.length})
          </h2>
          {anonResult.entities.length === 0 ? (
            <p style={{ color: "var(--text-muted)", margin: 0 }}>
              No PII entities detected above the configured confidence threshold.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Placeholder</th>
                    <th>Detected Value</th>
                    <th className="num">Confidence</th>
                  </tr>
                </thead>
                <tbody>
                  {anonResult.entities.map((e, idx) => (
                    <tr key={idx}>
                      <td className="mono">{e.type}</td>
                      <td className="mono">{e.placeholder}</td>
                      <td>{e.original}</td>
                      <td className="num">{e.confidence.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
