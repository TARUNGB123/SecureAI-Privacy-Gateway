import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  FileSearch,
  FileUp,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareLock,
  RotateCcw,
  Settings,
  Type,
  X,
} from "lucide-react";
import type {
  AuthUser,
  DashboardMetrics,
  NavView,
  PrivacySettings,
} from "./types.ts";
import { AuthGate } from "./components/AuthGate.tsx";
import { OverviewView } from "./components/OverviewView.tsx";
import { ProtectedChatView } from "./components/ProtectedChatView.tsx";
import { TextAnonymizationView } from "./components/TextAnonymizationView.tsx";
import { DocumentAnonymizationView } from "./components/DocumentAnonymizationView.tsx";
import { DocumentRestorationView } from "./components/DocumentRestorationView.tsx";
import { ReportsView } from "./components/ReportsView.tsx";
import { AuditLogsView } from "./components/AuditLogsView.tsx";
import { PrivacySettingsView } from "./components/PrivacySettingsView.tsx";

const NAV_ITEMS: Array<{ key: NavView; label: string; icon: React.ReactNode }> = [
  { key: "overview", label: "Overview Dashboard", icon: <LayoutDashboard size={16} /> },
  { key: "chat", label: "Protected AI Chat", icon: <MessageSquareLock size={16} /> },
  { key: "text", label: "Text Anonymization", icon: <Type size={16} /> },
  { key: "documents", label: "Document Anonymization", icon: <FileUp size={16} /> },
  { key: "restore", label: "Document Restoration", icon: <RotateCcw size={16} /> },
  { key: "reports", label: "PII Detection Reports", icon: <BarChart3 size={16} /> },
  { key: "audit", label: "Audit Logs", icon: <FileSearch size={16} /> },
  { key: "settings", label: "Privacy Settings", icon: <Settings size={16} /> },
];

export default function App() {
  // Hold bearer session token strictly in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [hasUsers, setHasUsers] = useState<boolean>(true);
  const [authReady, setAuthReady] = useState(false);

  const [activeView, setActiveView] = useState<NavView>("overview");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [maxUploadMb, setMaxUploadMb] = useState<number>(15);

  const [restorePrefill, setRestorePrefill] = useState<{
    requestId: string;
    documentId: string;
  }>({ requestId: "", documentId: "" });

  useEffect(() => {
    fetch("/api/auth/status")
      .then((res) => res.json())
      .then((data) => setHasUsers(Boolean(data.hasUsers)))
      .catch(() => setHasUsers(true))
      .finally(() => setAuthReady(true));
  }, []);

  const loadMetricsAndSettings = useCallback(async (authToken: string) => {
    setMetricsLoading(true);
    setMetricsError(null);
    try {
      const [metricsRes, settingsRes] = await Promise.all([
        fetch("/api/dashboard/metrics", {
          headers: { Authorization: `Bearer ${authToken}` },
        }),
        fetch("/api/settings", {
          headers: { Authorization: `Bearer ${authToken}` },
        }),
      ]);

      if (metricsRes.ok) {
        const m = await metricsRes.json();
        setMetrics(m);
      } else {
        const errData = await metricsRes.json().catch(() => ({}));
        setMetricsError(errData.message || "Could not load metrics.");
      }

      if (settingsRes.ok) {
        const s = (await settingsRes.json()) as PrivacySettings;
        setMaxUploadMb(s.max_upload_mb || 15);
      }
    } catch {
      setMetricsError("Failed to connect to metrics API.");
    } finally {
      setMetricsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (token) {
      loadMetricsAndSettings(token);
    }
  }, [token, loadMetricsAndSettings]);

  async function handleSignOut() {
    if (token) {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    setToken(null);
    setUser(null);
    setMetrics(null);
    setHasUsers(true);
  }

  function handleSelectForRestore(requestId: string, documentId: string) {
    setRestorePrefill({ requestId, documentId });
    setActiveView("restore");
  }

  if (!authReady) {
    return (
      <div className="auth-wrapper">
        <div style={{ color: "var(--text-secondary)" }}>Initializing Privacy Gateway...</div>
      </div>
    );
  }

  if (!token || !user) {
    return (
      <AuthGate
        hasUsers={hasUsers}
        onAuthenticated={(authUser, authToken) => {
          setUser(authUser);
          setToken(authToken);
          setHasUsers(true);
        }}
      />
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.key === activeView) || NAV_ITEMS[0];

  return (
    <div className="workspace-shell">
      <aside className={`sidebar ${mobileNavOpen ? "open" : ""}`}>
        <div className="sidebar-brand" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="sidebar-brand-title">AI Privacy Gateway</span>
          {mobileNavOpen && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: 4, minHeight: 28 }}
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <nav className="sidebar-nav" aria-label="Primary Workspace Navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-item ${activeView === item.key ? "active" : ""}`}
              onClick={() => {
                setActiveView(item.key);
                setMobileNavOpen(false);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
            <Activity size={13} />
            <span>AES-256-GCM Vault</span>
          </div>
          <div>SQLite Audit Ledger</div>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <button
              type="button"
              className="btn btn-secondary mobile-menu-btn"
              style={{ padding: "6px 10px", minHeight: 34 }}
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={16} />
            </button>
            <div className="topbar-breadcrumb">
              <span>Privacy Gateway</span>
              <span aria-hidden="true">/</span>
              <strong>{currentNav.label}</strong>
            </div>
          </div>

          <div className="topbar-actions">
            <span className="user-meta">
              {user.name} · {user.role}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleSignOut}
            >
              <LogOut size={14} />
              Sign Out
            </button>
          </div>
        </header>

        <main className="content-viewport">
          {activeView === "overview" && (
            <OverviewView
              metrics={metrics}
              loading={metricsLoading}
              error={metricsError}
              onRefresh={() => loadMetricsAndSettings(token)}
              onNavigate={setActiveView}
            />
          )}

          {activeView === "chat" && (
            <ProtectedChatView
              token={token}
              maxUploadMb={maxUploadMb}
              onActivityLogged={() => loadMetricsAndSettings(token)}
            />
          )}

          {activeView === "text" && (
            <TextAnonymizationView
              token={token}
              onActivityLogged={() => loadMetricsAndSettings(token)}
            />
          )}

          {activeView === "documents" && (
            <DocumentAnonymizationView
              token={token}
              maxUploadMb={maxUploadMb}
              onActivityLogged={() => loadMetricsAndSettings(token)}
              onSelectForRestore={handleSelectForRestore}
            />
          )}

          {activeView === "restore" && (
            <DocumentRestorationView
              token={token}
              initialRequestId={restorePrefill.requestId}
              initialDocumentId={restorePrefill.documentId}
              onActivityLogged={() => loadMetricsAndSettings(token)}
            />
          )}

          {activeView === "reports" && (
            <ReportsView
              token={token}
              metrics={metrics}
              onRefresh={() => loadMetricsAndSettings(token)}
              onSelectForRestore={handleSelectForRestore}
            />
          )}

          {activeView === "audit" && <AuditLogsView token={token} />}

          {activeView === "settings" && (
            <PrivacySettingsView
              token={token}
              onSettingsUpdated={(updated) => {
                setMaxUploadMb(updated.max_upload_mb);
                loadMetricsAndSettings(token);
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
