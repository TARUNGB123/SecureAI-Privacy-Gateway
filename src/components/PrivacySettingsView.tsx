import React, { useEffect, useState } from "react";
import type { PrivacySettings } from "../types.ts";

interface PrivacySettingsViewProps {
  token: string;
  onSettingsUpdated: (settings: PrivacySettings) => void;
}

export function PrivacySettingsView({
  token,
  onSettingsUpdated,
}: PrivacySettingsViewProps) {
  const [settings, setSettings] = useState<PrivacySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/settings", {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => res.json())
      .then((data) => setSettings(data))
      .catch(() => setError("Failed to load privacy settings."));
  }, [token]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setMessage(null);
    setError(null);

    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(settings),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || "Failed to update settings.");
        return;
      }
      setSettings(data);
      onSettingsUpdated(data);
      setMessage("Privacy settings saved to SQLite database.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error saving settings.");
    } finally {
      setSaving(false);
    }
  }

  async function handleRunCleanup() {
    setCleaning(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/maintenance/cleanup", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || "Cleanup failed.");
        return;
      }
      setMessage(
        `Cleanup completed: removed ${data.expiredMappings} expired mappings and ${data.removedArtifacts} temporary document artifacts.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cleanup request failed.");
    } finally {
      setCleaning(false);
    }
  }

  if (!settings) {
    return (
      <div className="surface">
        <p style={{ color: "var(--text-muted)", margin: 0 }}>Loading privacy settings...</p>
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Privacy Settings</h1>
          <p className="page-subtitle">
            Configure mapping retention TTL, detection confidence thresholds, OCR, and restoration authorization policies.
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}

      <div className="surface">
        <form onSubmit={handleSave}>
          <div className="grid-3">
            <div className="field">
              <label htmlFor="set-ttl">Mapping Retention TTL (Seconds)</label>
              <input
                id="set-ttl"
                type="number"
                min={60}
                max={604800}
                value={settings.mapping_ttl_seconds}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    mapping_ttl_seconds: Number(e.target.value) || 3600,
                  })
                }
              />
            </div>

            <div className="field">
              <label htmlFor="set-max-mb">Max Upload Size (MB)</label>
              <input
                id="set-max-mb"
                type="number"
                min={1}
                max={50}
                value={settings.max_upload_mb}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    max_upload_mb: Number(e.target.value) || 15,
                  })
                }
              />
            </div>

            <div className="field">
              <label htmlFor="set-threshold">PII Confidence Threshold (0.10 – 0.95)</label>
              <input
                id="set-threshold"
                type="number"
                step="0.05"
                min={0.1}
                max={0.95}
                value={settings.score_threshold}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    score_threshold: Number(e.target.value) || 0.5,
                  })
                }
              />
            </div>
          </div>

          <hr className="divider" />

          <div className="switch-row">
            <div>
              <div style={{ fontWeight: 600 }}>Enable Indian PII Recognizers</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Detect PAN, Aadhaar, Indian mobile numbers, IFSC, GSTIN, Voter ID, Passport, Driving License, and Bank Accounts.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.enable_indian_recognizers}
              onChange={(e) =>
                setSettings({ ...settings, enable_indian_recognizers: e.target.checked })
              }
            />
          </div>

          <div className="switch-row">
            <div>
              <div style={{ fontWeight: 600 }}>Enable Scanned PDF OCR (Tesseract)</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Automatically run optical character recognition when a PDF page contains image-only scanned content.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.enable_ocr}
              onChange={(e) =>
                setSettings({ ...settings, enable_ocr: e.target.checked })
              }
            />
          </div>

          <div className="switch-row">
            <div>
              <div style={{ fontWeight: 600 }}>Require Authorization for Restoration</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Enforce authenticated user and document ownership checks before decrypting placeholder mappings.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.require_auth_for_restoration}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  require_auth_for_restoration: e.target.checked,
                })
              }
            />
          </div>

          <div className="switch-row">
            <div>
              <div style={{ fontWeight: 600 }}>Automatic Expired Artifact Cleanup</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Automatically remove expired encrypted mappings and temporary document files according to TTL.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.auto_cleanup_temp_files}
              onChange={(e) =>
                setSettings({ ...settings, auto_cleanup_temp_files: e.target.checked })
              }
            />
          </div>

          <div style={{ marginTop: 18, display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Save Privacy Settings"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleRunCleanup}
              disabled={cleaning}
            >
              {cleaning ? "Purging..." : "Purge Expired Mappings & Temp Files"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
