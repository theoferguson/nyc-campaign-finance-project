import { useState, useEffect, useCallback } from "react";

interface ProcessRun {
  id: string;
  process_type: string;
  status: "pending" | "running" | "completed" | "failed";
  started_at: string;
  completed_at: string | null;
  duration_seconds: number | null;
  stats: Record<string, any> | null;
  error_message: string | null;
}

interface StatusData {
  active_run: ProcessRun | null;
  last_resolution: ProcessRun | null;
  last_sync: ProcessRun | null;
  newest_data: { donor: string | null; contribution: string | null };
  counts: {
    total_donors: number;
    linked_donors: number;
    total_entities: number;
    total_contributions: number;
    total_candidates: number;
    total_communities: number;
  };
}

const STATUS_COLORS: Record<string, { bg: string; text: string; dot: string }> = {
  pending: { bg: "#fef9c3", text: "#854d0e", dot: "#eab308" },
  running: { bg: "#dbeafe", text: "#1e40af", dot: "#3b82f6" },
  completed: { bg: "#dcfce7", text: "#166534", dot: "#22c55e" },
  failed: { bg: "#fee2e2", text: "#991b1b", dot: "#ef4444" },
};

function StatusBadge({ status }: { status: string }) {
  const colors = STATUS_COLORS[status] || STATUS_COLORS.pending;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 6,
      padding: "4px 10px", borderRadius: 12, fontSize: 12, fontWeight: 600,
      background: colors.bg, color: colors.text,
    }}>
      <span style={{
        width: 7, height: 7, borderRadius: "50%", background: colors.dot,
        animation: status === "running" ? "pulse 1.5s infinite" : undefined,
      }} />
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}m ${secs}s`;
}

function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return "-";
  return n.toLocaleString();
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "Never";
  return new Date(dateStr).toLocaleString();
}

function timeAgo(dateStr: string | null): string {
  if (!dateStr) return "never";
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function processLabel(type: string): string {
  switch (type) {
    case "resolution": return "Entity Resolution";
    case "data_sync": return "Data Sync";
    default: return type;
  }
}

export function Resolution() {
  const [status, setStatus] = useState<StatusData | null>(null);
  const [runs, setRuns] = useState<ProcessRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [triggeringRes, setTriggeringRes] = useState(false);
  const [triggeringSync, setTriggeringSync] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [statusRes, runsRes] = await Promise.all([
        fetch("/api/resolution/status"),
        fetch("/api/resolution/runs"),
      ]);
      if (!statusRes.ok || !runsRes.ok) throw new Error("Failed to fetch");
      const statusJson = await statusRes.json();
      const runsJson = await runsRes.json();
      setStatus(statusJson.data);
      setRuns(runsJson.data);
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Poll while any run is active
  useEffect(() => {
    const hasActive = runs.some((r) => r.status === "running" || r.status === "pending");
    if (!hasActive) return;
    const interval = setInterval(fetchData, 3000);
    return () => clearInterval(interval);
  }, [runs, fetchData]);

  const triggerRun = async (endpoint: string, setter: (v: boolean) => void) => {
    setter(true);
    try {
      const res = await fetch(`/api/resolution/${endpoint}`, { method: "POST" });
      if (res.status === 409) {
        const body = await res.json();
        setError(body.error);
        return;
      }
      if (!res.ok) throw new Error("Failed to trigger");
      await fetchData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setter(false);
    }
  };

  if (loading) return <div style={{ color: "#64748b", padding: 20 }}>Loading...</div>;

  const counts = status?.counts;
  const isRunning = runs.some((r) => r.status === "running" || r.status === "pending");

  return (
    <div>
      <style>{`@keyframes pulse { 0%,100% { opacity:1 } 50% { opacity:0.4 } }`}</style>

      <div style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>
          Operations &amp; Status
        </h1>
        <p style={{ fontSize: 13, color: "#64748b" }}>
          Data pipeline status, sync, and entity resolution management
        </p>
      </div>

      {error && (
        <div style={{
          background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8,
          padding: "12px 16px", marginBottom: 16, fontSize: 13, color: "#991b1b",
          display: "flex", justifyContent: "space-between", alignItems: "center",
        }}>
          {error}
          <button onClick={() => setError(null)} style={{
            background: "none", border: "none", cursor: "pointer", color: "#991b1b", fontWeight: 600,
          }}>Dismiss</button>
        </div>
      )}

      {/* Database Overview */}
      <div style={{
        background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: 20, marginBottom: 16,
      }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "#475569", marginBottom: 16 }}>
          Database Overview
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 12 }}>
          <StatCard label="Candidates" value={formatNumber(counts?.total_candidates)} />
          <StatCard label="Raw Donors" value={formatNumber(counts?.total_donors)} />
          <StatCard label="Contributions" value={formatNumber(counts?.total_contributions)} />
          <StatCard label="Resolved Entities" value={formatNumber(counts?.total_entities)} />
          <StatCard label="Linked Donors" value={formatNumber(counts?.linked_donors)} />
          <StatCard label="Communities" value={formatNumber(counts?.total_communities)} />
        </div>
        {counts && counts.total_donors > 0 && (
          <div style={{ marginTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
              <span style={{ fontSize: 11, color: "#94a3b8" }}>Resolution coverage</span>
              <span style={{ fontSize: 11, color: "#64748b", fontWeight: 600 }}>
                {Math.round((counts.linked_donors / counts.total_donors) * 100)}%
              </span>
            </div>
            <div style={{ height: 6, background: "#e2e8f0", borderRadius: 3, overflow: "hidden" }}>
              <div style={{
                height: "100%", borderRadius: 3, transition: "width 0.5s",
                width: `${Math.round((counts.linked_donors / counts.total_donors) * 100)}%`,
                background: counts.linked_donors > 0 ? "#22c55e" : "#e2e8f0",
              }} />
            </div>
          </div>
        )}
      </div>

      {/* Process Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 24 }}>
        {/* Data Sync */}
        <ProcessCard
          title="Data Sync"
          description="Import donor and contribution records from NYC CFB CSV data"
          lastRun={status?.last_sync ?? null}
          lastDataTimestamp={status?.newest_data?.donor ?? null}
          isActive={runs.some((r) => r.process_type === "data_sync" && (r.status === "running" || r.status === "pending"))}
          activeRun={runs.find((r) => r.process_type === "data_sync" && r.status === "running") ?? null}
          onTrigger={() => triggerRun("sync", setTriggeringSync)}
          triggering={triggeringSync}
          buttonLabel="Run Data Sync"
        />

        {/* Entity Resolution */}
        <ProcessCard
          title="Entity Resolution"
          description="Blocking, clustering, community detection, and temporal burst analysis"
          lastRun={status?.last_resolution ?? null}
          lastDataTimestamp={null}
          isActive={runs.some((r) => r.process_type === "resolution" && (r.status === "running" || r.status === "pending"))}
          activeRun={runs.find((r) => r.process_type === "resolution" && r.status === "running") ?? null}
          onTrigger={() => triggerRun("run", setTriggeringRes)}
          triggering={triggeringRes}
          buttonLabel="Run Resolution"
        />
      </div>

      {/* Active Run Banner */}
      {isRunning && (
        <div style={{
          background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 8,
          padding: "14px 20px", marginBottom: 16, display: "flex", alignItems: "center", gap: 10,
        }}>
          <div style={{
            width: 10, height: 10, borderRadius: "50%", background: "#3b82f6",
            animation: "pulse 1.5s infinite",
          }} />
          <span style={{ fontSize: 13, color: "#1e40af" }}>
            Process running — auto-refreshing every 3 seconds
          </span>
        </div>
      )}

      {/* Run History */}
      <div style={{
        background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden",
      }}>
        <div style={{
          padding: "14px 20px", borderBottom: "1px solid #e2e8f0",
          display: "flex", justifyContent: "space-between", alignItems: "center",
        }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: "#1e293b" }}>Run History</span>
          <button onClick={fetchData} style={{
            padding: "4px 12px", borderRadius: 4, border: "1px solid #d1d5db",
            background: "#fff", fontSize: 12, color: "#475569", cursor: "pointer",
          }}>Refresh</button>
        </div>

        {runs.length === 0 ? (
          <div style={{ padding: 40, textAlign: "center", color: "#94a3b8", fontSize: 13 }}>
            No runs yet. Use the buttons above to start a process.
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f8fafc" }}>
                {["Process", "Status", "Started", "Duration", "Details"].map((h) => (
                  <th key={h} style={{
                    padding: "10px 14px", fontSize: 11, fontWeight: 600, color: "#64748b",
                    textAlign: "left", borderBottom: "1px solid #e2e8f0", textTransform: "uppercase",
                    letterSpacing: "0.04em",
                  }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Last Completed Stats Breakdown */}
      {status?.last_resolution?.stats && (
        <div style={{
          background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8,
          padding: 20, marginTop: 16,
        }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: "#475569", marginBottom: 12 }}>
            Last Resolution Breakdown
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
            {Object.entries(status.last_resolution.stats).map(([key, value]) => (
              <div key={key} style={{
                padding: "8px 12px", background: "#f8fafc", borderRadius: 6,
                border: "1px solid #f1f5f9",
              }}>
                <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 2 }}>
                  {key.replace(/_/g, " ")}
                </div>
                <div style={{ fontSize: 14, fontWeight: 600, color: "#1e293b" }}>
                  {typeof value === "number"
                    ? (key.includes("time") ? `${value}s` : formatNumber(value))
                    : String(value)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ProcessCard({
  title, description, lastRun, lastDataTimestamp, isActive, activeRun,
  onTrigger, triggering, buttonLabel,
}: {
  title: string;
  description: string;
  lastRun: ProcessRun | null;
  lastDataTimestamp: string | null;
  isActive: boolean;
  activeRun: ProcessRun | null;
  onTrigger: () => void;
  triggering: boolean;
  buttonLabel: string;
}) {
  return (
    <div style={{
      background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: 20,
      display: "flex", flexDirection: "column",
    }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: "#1e293b", marginBottom: 4 }}>
        {title}
      </div>
      <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 16 }}>
        {description}
      </div>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
        {lastRun && (
          <div style={{ fontSize: 12, color: "#475569" }}>
            Last run: <strong>{timeAgo(lastRun.completed_at)}</strong>
            {lastRun.duration_seconds != null && (
              <span style={{ color: "#94a3b8" }}> ({formatDuration(lastRun.duration_seconds)})</span>
            )}
          </div>
        )}
        {lastDataTimestamp && (
          <div style={{ fontSize: 12, color: "#475569" }}>
            Newest data: <strong>{formatDate(lastDataTimestamp)}</strong>
          </div>
        )}
        {!lastRun && !lastDataTimestamp && (
          <div style={{ fontSize: 12, color: "#94a3b8" }}>No runs recorded yet</div>
        )}
      </div>

      <div style={{ marginTop: 16 }}>
        {isActive ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <StatusBadge status={activeRun?.status || "running"} />
            <span style={{ fontSize: 11, color: "#94a3b8" }}>
              Started {timeAgo(activeRun?.started_at ?? null)}
            </span>
          </div>
        ) : (
          <button
            onClick={onTrigger}
            disabled={triggering}
            style={{
              padding: "8px 20px", borderRadius: 6, border: "none",
              background: triggering ? "#94a3b8" : "#2563eb", color: "#fff",
              fontSize: 13, fontWeight: 600, cursor: triggering ? "not-allowed" : "pointer",
              transition: "background 0.15s", width: "100%",
            }}
            onMouseEnter={(e) => { if (!triggering) e.currentTarget.style.background = "#1d4ed8"; }}
            onMouseLeave={(e) => { if (!triggering) e.currentTarget.style.background = "#2563eb"; }}
          >
            {triggering ? "Starting..." : buttonLabel}
          </button>
        )}
      </div>
    </div>
  );
}

function RunRow({ run }: { run: ProcessRun }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = run.stats || run.error_message;

  return (
    <>
      <tr
        style={{ borderBottom: "1px solid #f1f5f9", cursor: hasDetails ? "pointer" : "default" }}
        onClick={() => hasDetails && setExpanded(!expanded)}
      >
        <td style={{ padding: "10px 14px", fontSize: 12, color: "#475569" }}>
          {processLabel(run.process_type)}
        </td>
        <td style={{ padding: "10px 14px" }}>
          <StatusBadge status={run.status} />
        </td>
        <td style={{ padding: "10px 14px", fontSize: 12, color: "#475569" }}>
          {formatDate(run.started_at)}
        </td>
        <td style={{ padding: "10px 14px", fontSize: 12, color: "#475569" }}>
          {run.duration_seconds != null ? formatDuration(run.duration_seconds) : "-"}
        </td>
        <td style={{ padding: "10px 14px", fontSize: 12, color: "#94a3b8" }}>
          {run.stats && summarizeStats(run)}
          {run.error_message && (
            <span style={{ color: "#dc2626" }}>Error</span>
          )}
          {hasDetails && (
            <span style={{ marginLeft: 6, fontSize: 10 }}>{expanded ? "▼" : "▶"}</span>
          )}
        </td>
      </tr>
      {expanded && hasDetails && (
        <tr>
          <td colSpan={5} style={{
            padding: "12px 20px", background: "#f8fafc", borderBottom: "1px solid #e2e8f0",
          }}>
            {run.error_message && (
              <div style={{
                fontSize: 12, color: "#991b1b", background: "#fef2f2",
                padding: "8px 12px", borderRadius: 4, marginBottom: run.stats ? 8 : 0,
              }}>
                {run.error_message}
              </div>
            )}
            {run.stats && (
              <div style={{
                display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 8,
              }}>
                {Object.entries(run.stats).map(([key, value]) => (
                  <div key={key} style={{ fontSize: 12 }}>
                    <span style={{ color: "#94a3b8" }}>{key.replace(/_/g, " ")}: </span>
                    <span style={{ color: "#1e293b", fontWeight: 500 }}>
                      {typeof value === "number"
                        ? (key.includes("time") ? `${value}s` : formatNumber(value))
                        : String(value)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function summarizeStats(run: ProcessRun): string {
  if (!run.stats) return "";
  if (run.process_type === "resolution") {
    const s = run.stats;
    const parts: string[] = [];
    if (s.clusters_found) parts.push(`${formatNumber(s.clusters_found)} clusters`);
    if (s.communities_detected) parts.push(`${formatNumber(s.communities_detected)} communities`);
    return parts.join(", ");
  }
  if (run.process_type === "data_sync") {
    const s = run.stats;
    const parts: string[] = [];
    if (s.donors_added !== undefined) parts.push(`+${formatNumber(s.donors_added)} donors`);
    if (s.contributions_added !== undefined) parts.push(`+${formatNumber(s.contributions_added)} contribs`);
    return parts.join(", ");
  }
  return "";
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ textAlign: "center" }}>
      <div style={{ fontSize: 18, fontWeight: 700, color: "#1e293b" }}>{value}</div>
      <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 2 }}>{label}</div>
    </div>
  );
}
