import { useState, useEffect } from "react";

interface Donor {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  employer: string;
  occupation: string;
}

interface FuzzyResult extends Donor {
  sim_score: number;
}

interface DonorListResponse {
  data: Donor[];
  total: number;
  limit: number;
  offset: number;
  filters: {
    states: string[];
  };
}

type SortCol = "name" | "city" | "state" | "employer" | "occupation";
type Mode = "browse" | "fuzzy";

const PAGE_SIZE = 50;

export function DonorSearch() {
  const [mode, setMode] = useState<Mode>("browse");

  // Browse mode state
  const [response, setResponse] = useState<DonorListResponse | null>(null);
  const [browseLoading, setBrowseLoading] = useState(true);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>("name");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);

  // Fuzzy search state
  const [fuzzyQuery, setFuzzyQuery] = useState("");
  const [fuzzyResults, setFuzzyResults] = useState<FuzzyResult[] | null>(null);
  const [fuzzyLoading, setFuzzyLoading] = useState(false);
  const [fuzzyError, setFuzzyError] = useState<string | null>(null);

  // Debounce
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => { setPage(0); }, [debouncedSearch, stateFilter, sortCol, sortOrder]);

  // Fetch browse data
  useEffect(() => {
    if (mode !== "browse") return;
    setBrowseLoading(true);
    setBrowseError(null);

    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(page * PAGE_SIZE));
    params.set("sort", sortCol);
    params.set("order", sortOrder);
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (stateFilter) params.set("state", stateFilter);

    fetch(`/api/donors?${params}`)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(setResponse)
      .catch((e) => setBrowseError(e.message))
      .finally(() => setBrowseLoading(false));
  }, [mode, debouncedSearch, stateFilter, sortCol, sortOrder, page]);

  function handleFuzzySearch(e: React.FormEvent) {
    e.preventDefault();
    if (!fuzzyQuery.trim()) return;
    setFuzzyLoading(true);
    setFuzzyError(null);
    fetch(`/api/donors/search?q=${encodeURIComponent(fuzzyQuery.trim())}&limit=50`)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((json) => setFuzzyResults(json.data))
      .catch((e) => setFuzzyError(e.message))
      .finally(() => setFuzzyLoading(false));
  }

  function handleSort(col: SortCol) {
    if (sortCol === col) setSortOrder((o) => (o === "asc" ? "desc" : "asc"));
    else { setSortCol(col); setSortOrder("asc"); }
  }

  function SortHeader({ col, label }: { col: SortCol; label: string }) {
    const active = sortCol === col;
    return (
      <th style={{ ...th, cursor: "pointer", userSelect: "none" }} onClick={() => handleSort(col)}>
        {label}
        {active && <span style={{ marginLeft: 4, fontSize: 10 }}>{sortOrder === "asc" ? "\u25B2" : "\u25BC"}</span>}
      </th>
    );
  }

  const totalPages = response ? Math.ceil(response.total / PAGE_SIZE) : 0;

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>Donors</h1>
        <p style={{ fontSize: 13, color: "#64748b" }}>
          {mode === "browse"
            ? `${response?.total?.toLocaleString() ?? "..."} donor records from NYC CFB filings`
            : "Fuzzy name matching powered by PostgreSQL trigram similarity"}
        </p>
      </div>

      {/* Mode toggle */}
      <div style={{
        display: "flex", gap: 2, marginBottom: 16, background: "#f1f5f9",
        borderRadius: 6, padding: 3, width: "fit-content",
      }}>
        <ModeButton label="Browse All" active={mode === "browse"} onClick={() => setMode("browse")} />
        <ModeButton label="Fuzzy Search" active={mode === "fuzzy"} onClick={() => setMode("fuzzy")} />
      </div>

      {mode === "fuzzy" && (
        <>
          <form onSubmit={handleFuzzySearch} style={{ marginBottom: 20, display: "flex", gap: 8 }}>
            <input
              type="text"
              value={fuzzyQuery}
              onChange={(e) => setFuzzyQuery(e.target.value)}
              placeholder="Enter donor name for fuzzy match..."
              style={inputStyle}
              onFocus={(e) => (e.currentTarget.style.borderColor = "#3b82f6")}
              onBlur={(e) => (e.currentTarget.style.borderColor = "#d1d5db")}
            />
            <button type="submit" style={btnStyle}>Search</button>
          </form>

          {fuzzyLoading && <div style={{ color: "#64748b" }}>Searching...</div>}
          {fuzzyError && <div style={{ color: "#dc2626" }}>Error: {fuzzyError}</div>}

          {fuzzyResults && (
            <div style={cardStyle}>
              {fuzzyResults.length === 0 ? (
                <div style={{ padding: 24, textAlign: "center", color: "#64748b", fontSize: 13 }}>
                  No matches found. Try a different spelling.
                </div>
              ) : (
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr style={{ borderBottom: "2px solid #e2e8f0", background: "#f8fafc" }}>
                      <th style={th}>Name</th>
                      <th style={th}>Location</th>
                      <th style={th}>Employer</th>
                      <th style={th}>Occupation</th>
                      <th style={{ ...th, textAlign: "right" }}>Match</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fuzzyResults.map((d, i) => (
                      <tr key={d.id} style={{ borderBottom: "1px solid #f1f5f9", background: i % 2 === 0 ? "#fff" : "#fafbfc" }}>
                        <td style={{ ...td, fontWeight: 500 }}>{d.name}</td>
                        <td style={td}>{[d.city, d.state, d.zip].filter(Boolean).join(", ")}</td>
                        <td style={td}>{d.employer}</td>
                        <td style={td}>{d.occupation}</td>
                        <td style={{ ...td, textAlign: "right" }}>
                          <MatchBadge score={d.sim_score} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div style={{ padding: "10px 14px", fontSize: 11, color: "#94a3b8", borderTop: "1px solid #f1f5f9" }}>
                {fuzzyResults.length} result{fuzzyResults.length !== 1 ? "s" : ""}
              </div>
            </div>
          )}
        </>
      )}

      {mode === "browse" && (
        <>
          {/* Filters */}
          <div style={{
            display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap", alignItems: "center",
            background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "10px 14px",
          }}>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name..."
              style={{ ...selectStyle, width: 220 }}
            />
            <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} style={selectStyle}>
              <option value="">All States</option>
              {response?.filters.states.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            {(search || stateFilter) && (
              <button
                onClick={() => { setSearch(""); setStateFilter(""); }}
                style={{ background: "none", border: "none", color: "#2563eb", fontSize: 12, cursor: "pointer", fontWeight: 500 }}
              >
                Clear filters
              </button>
            )}
          </div>

          {/* Table */}
          <div style={{ ...cardStyle, opacity: browseLoading ? 0.6 : 1, transition: "opacity 0.15s" }}>
            {browseError ? (
              <div style={{ color: "#dc2626", padding: 20 }}>Error: {browseError}</div>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ borderBottom: "2px solid #e2e8f0", background: "#f8fafc" }}>
                    <SortHeader col="name" label="Name" />
                    <SortHeader col="city" label="City" />
                    <SortHeader col="state" label="State" />
                    <SortHeader col="employer" label="Employer" />
                    <SortHeader col="occupation" label="Occupation" />
                  </tr>
                </thead>
                <tbody>
                  {response?.data.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ padding: 24, textAlign: "center", color: "#64748b", fontSize: 13 }}>
                        No donors match your search.
                      </td>
                    </tr>
                  )}
                  {response?.data.map((d, i) => (
                    <tr
                      key={d.id}
                      style={{ borderBottom: "1px solid #f1f5f9", background: i % 2 === 0 ? "#fff" : "#fafbfc" }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "#f0f4ff")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = i % 2 === 0 ? "#fff" : "#fafbfc")}
                    >
                      <td style={{ ...td, fontWeight: 500 }}>{d.name}</td>
                      <td style={td}>{d.city}</td>
                      <td style={td}>{d.state}</td>
                      <td style={td}>{d.employer}</td>
                      <td style={td}>{d.occupation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div style={{
              display: "flex", justifyContent: "space-between", alignItems: "center",
              marginTop: 12, fontSize: 13, color: "#64748b",
            }}>
              <span>
                Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, response?.total ?? 0)} of{" "}
                {response?.total?.toLocaleString()}
              </span>
              <div style={{ display: "flex", gap: 4 }}>
                <PageButton label="\u2190 Prev" disabled={page === 0} onClick={() => setPage((p) => p - 1)} />
                {pageRange(page, totalPages).map((p) =>
                  p === -1 ? (
                    <span key={`e${Math.random()}`} style={{ padding: "6px 4px", color: "#94a3b8" }}>...</span>
                  ) : (
                    <PageButton key={p} label={String(p + 1)} active={p === page} onClick={() => setPage(p)} />
                  )
                )}
                <PageButton label="Next \u2192" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ModeButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: "6px 14px", fontSize: 12, fontWeight: active ? 600 : 400,
        color: active ? "#0f172a" : "#64748b",
        background: active ? "#fff" : "transparent",
        border: "none", borderRadius: 4, cursor: "pointer",
        boxShadow: active ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
      }}
    >
      {label}
    </button>
  );
}

function MatchBadge({ score }: { score: number }) {
  const bg = score > 0.7 ? "#dcfce7" : score > 0.4 ? "#fef9c3" : "#fee2e2";
  const color = score > 0.7 ? "#166534" : score > 0.4 ? "#854d0e" : "#991b1b";
  return (
    <span style={{ background: bg, color, padding: "2px 8px", borderRadius: 10, fontSize: 11, fontWeight: 600 }}>
      {(score * 100).toFixed(0)}%
    </span>
  );
}

function PageButton({ label, disabled, active, onClick }: {
  label: string; disabled?: boolean; active?: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: "6px 10px", fontSize: 12, fontWeight: active ? 600 : 400,
        color: disabled ? "#cbd5e1" : active ? "#fff" : "#334155",
        background: active ? "#2563eb" : "#fff",
        border: "1px solid #e2e8f0", borderRadius: 4,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      {label}
    </button>
  );
}

function pageRange(current: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i);
  const pages: number[] = [0];
  if (current > 2) pages.push(-1);
  for (let i = Math.max(1, current - 1); i <= Math.min(total - 2, current + 1); i++) pages.push(i);
  if (current < total - 3) pages.push(-1);
  pages.push(total - 1);
  return pages;
}

const th: React.CSSProperties = {
  padding: "10px 14px", fontSize: 11, color: "#475569", fontWeight: 600,
  textTransform: "uppercase", letterSpacing: "0.06em", textAlign: "left",
};
const td: React.CSSProperties = { padding: "10px 14px", fontSize: 13, color: "#334155" };
const cardStyle: React.CSSProperties = {
  background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden",
};
const inputStyle: React.CSSProperties = {
  flex: 1, padding: "10px 14px", background: "#fff", border: "1px solid #d1d5db",
  borderRadius: 6, color: "#1a2332", fontSize: 14, outline: "none",
};
const selectStyle: React.CSSProperties = {
  padding: "8px 12px", background: "#fff", border: "1px solid #d1d5db",
  borderRadius: 6, color: "#1e293b", fontSize: 13, outline: "none",
};
const btnStyle: React.CSSProperties = {
  padding: "10px 20px", background: "#2563eb", color: "#fff", border: "none",
  borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: "pointer",
};
