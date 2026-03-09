import { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";

interface Candidate {
  id: string;
  name: string;
  office: string;
  party: string;
  election_year: number;
}

interface CandidateResponse {
  data: Candidate[];
  total: number;
  limit: number;
  offset: number;
  filters: {
    offices: string[];
    years: number[];
  };
}

type SortCol = "name" | "office" | "party" | "election_year";

const PAGE_SIZE = 50;

export function CandidateList() {
  const [response, setResponse] = useState<CandidateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [office, setOffice] = useState("");
  const [year, setYear] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>("name");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Reset to page 0 when filters change
  useEffect(() => {
    setPage(0);
  }, [debouncedSearch, office, year, sortCol, sortOrder]);

  // Fetch
  useEffect(() => {
    setLoading(true);
    setError(null);

    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(page * PAGE_SIZE));
    params.set("sort", sortCol);
    params.set("order", sortOrder);
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (office) params.set("office", office);
    if (year) params.set("year", year);

    fetch(`/api/candidates?${params}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(setResponse)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [debouncedSearch, office, year, sortCol, sortOrder, page]);

  const totalPages = response ? Math.ceil(response.total / PAGE_SIZE) : 0;

  function handleSort(col: SortCol) {
    if (sortCol === col) {
      setSortOrder((o) => (o === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortOrder("asc");
    }
  }

  function SortHeader({ col, label }: { col: SortCol; label: string }) {
    const active = sortCol === col;
    return (
      <th
        style={{ ...th, cursor: "pointer", userSelect: "none" }}
        onClick={() => handleSort(col)}
      >
        {label}
        {active && (
          <span style={{ marginLeft: 4, fontSize: 10 }}>
            {sortOrder === "asc" ? "\u25B2" : "\u25BC"}
          </span>
        )}
      </th>
    );
  }

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>
          Candidates
        </h1>
        <p style={{ fontSize: 13, color: "#64748b" }}>
          {response ? `${response.total} candidates` : "Loading..."} from NYC Campaign Finance Board filings
        </p>
      </div>

      {/* Controls */}
      <div
        style={{
          display: "flex",
          gap: 10,
          marginBottom: 16,
          flexWrap: "wrap",
          alignItems: "center",
          background: "#fff",
          border: "1px solid #e2e8f0",
          borderRadius: 8,
          padding: "10px 14px",
        }}
      >
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name..."
          style={inputStyle}
        />
        <select
          value={office}
          onChange={(e) => setOffice(e.target.value)}
          style={{ ...selectStyle }}
        >
          <option value="">All Offices</option>
          {response?.filters.offices.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
        <select
          value={year}
          onChange={(e) => setYear(e.target.value)}
          style={{ ...selectStyle }}
        >
          <option value="">All Years</option>
          {response?.filters.years.map((y) => (
            <option key={y} value={String(y)}>{y}</option>
          ))}
        </select>
        {(search || office || year) && (
          <button
            onClick={() => { setSearch(""); setOffice(""); setYear(""); }}
            style={{
              background: "none",
              border: "none",
              color: "#2563eb",
              fontSize: 12,
              cursor: "pointer",
              fontWeight: 500,
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Table */}
      <div
        style={{
          background: "#fff",
          border: "1px solid #e2e8f0",
          borderRadius: 8,
          overflow: "hidden",
          opacity: loading ? 0.6 : 1,
          transition: "opacity 0.15s",
        }}
      >
        {error ? (
          <div style={{ color: "#dc2626", padding: 20 }}>Error: {error}</div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #e2e8f0", background: "#f8fafc" }}>
                <SortHeader col="name" label="Name" />
                <SortHeader col="office" label="Office" />
                <SortHeader col="party" label="Party" />
                <SortHeader col="election_year" label="Year" />
              </tr>
            </thead>
            <tbody>
              {response?.data.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ padding: 24, textAlign: "center", color: "#64748b", fontSize: 13 }}>
                    No candidates match your search.
                  </td>
                </tr>
              )}
              {response?.data.map((c, i) => (
                <tr
                  key={c.id}
                  style={{
                    borderBottom: "1px solid #f1f5f9",
                    background: i % 2 === 0 ? "#fff" : "#fafbfc",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "#f0f4ff")}
                  onMouseLeave={(e) =>
                    (e.currentTarget.style.background = i % 2 === 0 ? "#fff" : "#fafbfc")
                  }
                >
                  <td style={td}>
                    <Link
                      to={`/candidates/${c.id}`}
                      style={{ color: "#2563eb", textDecoration: "none", fontWeight: 500 }}
                    >
                      {c.name}
                    </Link>
                  </td>
                  <td style={td}>{c.office}</td>
                  <td style={td}>{c.party}</td>
                  <td style={td}>{c.election_year}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: 12,
            fontSize: 13,
            color: "#64748b",
          }}
        >
          <span>
            Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, response?.total ?? 0)} of{" "}
            {response?.total}
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            <PageButton
              label="\u2190 Prev"
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
            />
            {pageRange(page, totalPages).map((p) =>
              p === -1 ? (
                <span key={`e${Math.random()}`} style={{ padding: "6px 4px", color: "#94a3b8" }}>
                  ...
                </span>
              ) : (
                <PageButton
                  key={p}
                  label={String(p + 1)}
                  active={p === page}
                  onClick={() => setPage(p)}
                />
              )
            )}
            <PageButton
              label="Next \u2192"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => p + 1)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function PageButton({
  label,
  disabled,
  active,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: "6px 10px",
        fontSize: 12,
        fontWeight: active ? 600 : 400,
        color: disabled ? "#cbd5e1" : active ? "#fff" : "#334155",
        background: active ? "#2563eb" : "#fff",
        border: "1px solid #e2e8f0",
        borderRadius: 4,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      {label}
    </button>
  );
}

function pageRange(current: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i);
  const pages: number[] = [];
  pages.push(0);
  if (current > 2) pages.push(-1);
  for (let i = Math.max(1, current - 1); i <= Math.min(total - 2, current + 1); i++) {
    pages.push(i);
  }
  if (current < total - 3) pages.push(-1);
  pages.push(total - 1);
  return pages;
}

const th: React.CSSProperties = {
  padding: "10px 14px",
  fontSize: 11,
  color: "#475569",
  fontWeight: 600,
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  textAlign: "left",
};

const td: React.CSSProperties = {
  padding: "10px 14px",
  fontSize: 13,
  color: "#334155",
};

const inputStyle: React.CSSProperties = {
  padding: "8px 12px",
  background: "#fff",
  border: "1px solid #d1d5db",
  borderRadius: 6,
  color: "#1e293b",
  fontSize: 13,
  outline: "none",
  width: 220,
};

const selectStyle: React.CSSProperties = {
  padding: "8px 12px",
  background: "#fff",
  border: "1px solid #d1d5db",
  borderRadius: 6,
  color: "#1e293b",
  fontSize: 13,
  outline: "none",
};
