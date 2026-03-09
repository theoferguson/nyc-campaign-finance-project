import { useState, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../hooks/useApi";

interface MatrixEntity {
  entity_id: string;
  entity_name: string;
  community_id: number | null;
  total_donated: number;
  contributions: {
    candidate_id: string;
    candidate_name: string;
    total_amount: number;
    count: number;
  }[];
}

interface MatrixData {
  entities: MatrixEntity[];
  candidates: { id: string; name: string }[];
}

const COMMUNITY_COLORS = [
  "#2563eb", "#7c3aed", "#db2777", "#ea580c", "#0891b2",
  "#059669", "#d97706", "#4f46e5", "#be185d", "#0d9488",
  "#7c2d12", "#1d4ed8", "#9333ea", "#c026d3", "#2dd4bf",
];

function communityColor(id: number | null): string {
  if (id === null || id === undefined) return "#94a3b8";
  return COMMUNITY_COLORS[id % COMMUNITY_COLORS.length];
}

function amountColor(amount: number, maxAmount: number): string {
  if (!amount || !maxAmount) return "transparent";
  const intensity = Math.min(amount / maxAmount, 1);
  const r = Math.round(219 - intensity * 186);
  const g = Math.round(234 - intensity * 177);
  const b = Math.round(254 - intensity * 3);
  return `rgb(${r}, ${g}, ${b})`;
}

function formatMoney(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toLocaleString()}`;
}

export function NetworkMatrix() {
  const navigate = useNavigate();
  const [minAmount, setMinAmount] = useState(1000);
  const [communityFilter, setCommunityFilter] = useState<string>("all");
  const [nameSearch, setNameSearch] = useState("");
  const [tooltip, setTooltip] = useState<{
    x: number; y: number;
    entityName: string; candidateName: string;
    amount: number; count: number;
  } | null>(null);

  const url = `/api/networks/matrix?min_amount=${minAmount}`;
  const { data, loading, error } = useApi<MatrixData>(url);

  const communityIds = useMemo(() => {
    if (!data) return [];
    const ids = new Set<number>();
    data.entities.forEach((e) => { if (e.community_id !== null) ids.add(e.community_id); });
    return Array.from(ids).sort((a, b) => a - b);
  }, [data]);

  const filteredEntities = useMemo(() => {
    if (!data) return [];
    return data.entities.filter((e) => {
      if (communityFilter !== "all" && String(e.community_id) !== communityFilter) return false;
      if (nameSearch && !e.entity_name.toLowerCase().includes(nameSearch.toLowerCase())) return false;
      return true;
    });
  }, [data, communityFilter, nameSearch]);

  const maxAmount = useMemo(() => {
    if (!filteredEntities.length) return 0;
    let max = 0;
    filteredEntities.forEach((e) =>
      e.contributions.forEach((c) => { if (c.total_amount > max) max = c.total_amount; })
    );
    return max;
  }, [filteredEntities]);

  const candidateAmountMap = useMemo(() => {
    const map = new Map<string, Map<string, { amount: number; count: number }>>();
    filteredEntities.forEach((e) => {
      const inner = new Map<string, { amount: number; count: number }>();
      e.contributions.forEach((c) => {
        inner.set(c.candidate_id, { amount: c.total_amount, count: c.count });
      });
      map.set(e.entity_id, inner);
    });
    return map;
  }, [filteredEntities]);

  const handleCellHover = useCallback(
    (event: React.MouseEvent, entityName: string, candidateName: string, amount: number, count: number) => {
      setTooltip({ x: event.clientX + 12, y: event.clientY + 12, entityName, candidateName, amount, count });
    },
    []
  );

  if (loading) return <div style={{ color: "#64748b", padding: 20 }}>Loading matrix...</div>;
  if (error) return <div style={{ color: "#dc2626", padding: 20 }}>Error: {error}</div>;
  if (!data || !data.entities || data.entities.length === 0) {
    return (
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 24 }}>Network Matrix</h1>
        <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: 40, textAlign: "center" }}>
          <div style={{ fontSize: 16, color: "#334155", marginBottom: 8, fontWeight: 600 }}>
            No entity resolution data available
          </div>
          <div style={{ fontSize: 13, color: "#64748b", lineHeight: 1.6, maxWidth: 400, margin: "0 auto" }}>
            Run the entity resolution pipeline to generate donor entities and the contribution matrix.
          </div>
        </div>
      </div>
    );
  }

  const candidates = data.candidates;
  const cellSize = 36;

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>Network Matrix</h1>
        <p style={{ fontSize: 13, color: "#64748b" }}>Entity-candidate contribution heatmap</p>
      </div>

      {/* Controls */}
      <div style={{
        display: "flex", gap: 16, marginBottom: 16, flexWrap: "wrap", alignItems: "center",
        background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "12px 16px",
      }}>
        <label style={{ fontSize: 12, color: "#475569", fontWeight: 500 }}>
          Min Amount
          <input
            type="number"
            value={minAmount}
            onChange={(e) => setMinAmount(Number(e.target.value) || 0)}
            style={inputStyle}
          />
        </label>
        <label style={{ fontSize: 12, color: "#475569", fontWeight: 500 }}>
          Community
          <select
            value={communityFilter}
            onChange={(e) => setCommunityFilter(e.target.value)}
            style={{ ...inputStyle, width: "auto" }}
          >
            <option value="all">All</option>
            {communityIds.map((id) => (
              <option key={id} value={String(id)}>Community {id}</option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: 12, color: "#475569", fontWeight: 500 }}>
          Search
          <input
            type="text"
            value={nameSearch}
            onChange={(e) => setNameSearch(e.target.value)}
            placeholder="Filter entities..."
            style={{ ...inputStyle, width: 160 }}
          />
        </label>

        {/* Legend */}
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ fontSize: 11, color: "#64748b" }}>$0</span>
          <div style={{ display: "flex", height: 12, borderRadius: 2, overflow: "hidden", border: "1px solid #e2e8f0" }}>
            {[0.05, 0.2, 0.4, 0.6, 0.8, 1.0].map((t, i) => (
              <div key={i} style={{
                width: 20,
                background: `rgb(${Math.round(219 - t * 186)}, ${Math.round(234 - t * 177)}, ${Math.round(254 - t * 3)})`,
              }} />
            ))}
          </div>
          <span style={{ fontSize: 11, color: "#64748b" }}>Max</span>
        </div>
      </div>

      {/* Matrix */}
      <div style={{
        overflow: "auto", maxHeight: "65vh",
        border: "1px solid #e2e8f0", borderRadius: 8, background: "#fff",
      }}>
        <table style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{
                position: "sticky", top: 0, left: 0, zIndex: 3,
                background: "#f8fafc", minWidth: 200, padding: 0, borderBottom: "2px solid #e2e8f0",
              }} />
              {candidates.map((c) => (
                <th key={c.id} style={{
                  position: "sticky", top: 0, zIndex: 2, background: "#f8fafc",
                  padding: "4px 2px", minWidth: cellSize, maxWidth: cellSize,
                  height: 110, verticalAlign: "bottom", borderBottom: "2px solid #e2e8f0",
                }}>
                  <div style={{
                    transform: "rotate(-50deg)", transformOrigin: "left bottom",
                    whiteSpace: "nowrap", fontSize: 10, color: "#475569", fontWeight: 500,
                    width: cellSize, marginLeft: 14,
                  }}>
                    {c.name}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredEntities.map((entity) => {
              const contribMap = candidateAmountMap.get(entity.entity_id);
              return (
                <tr key={entity.entity_id}>
                  <td
                    onClick={() => navigate(`/network/entities/${entity.entity_id}`)}
                    style={{
                      position: "sticky", left: 0, zIndex: 1, background: "#fff",
                      padding: "4px 10px", fontSize: 11, color: "#1e293b", cursor: "pointer",
                      whiteSpace: "nowrap", borderBottom: "1px solid #f1f5f9", borderRight: "1px solid #e2e8f0",
                      display: "flex", alignItems: "center", gap: 6, minWidth: 200,
                    }}
                  >
                    <span style={{
                      display: "inline-block", width: 8, height: 8, borderRadius: "50%",
                      background: communityColor(entity.community_id), flexShrink: 0,
                    }} />
                    {entity.entity_name}
                  </td>
                  {candidates.map((c) => {
                    const cell = contribMap?.get(c.id);
                    const amt = cell?.amount ?? 0;
                    const cnt = cell?.count ?? 0;
                    return (
                      <td
                        key={c.id}
                        onMouseEnter={(e) => amt > 0 && handleCellHover(e, entity.entity_name, c.name, amt, cnt)}
                        onMouseMove={(e) => amt > 0 && setTooltip((t) => t ? { ...t, x: e.clientX + 12, y: e.clientY + 12 } : t)}
                        onMouseLeave={() => setTooltip(null)}
                        style={{
                          width: cellSize, height: cellSize, minWidth: cellSize,
                          background: amountColor(amt, maxAmount),
                          borderBottom: "1px solid #f1f5f9", borderRight: "1px solid #f1f5f9",
                          cursor: amt > 0 ? "crosshair" : "default",
                        }}
                      />
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Tooltip */}
      {tooltip && (
        <div style={{
          position: "fixed", left: tooltip.x, top: tooltip.y,
          background: "#1e293b", borderRadius: 6, padding: "10px 14px",
          fontSize: 12, color: "#f1f5f9", pointerEvents: "none", zIndex: 100,
          lineHeight: 1.6, boxShadow: "0 4px 16px rgba(0,0,0,0.2)",
        }}>
          <div style={{ fontWeight: 600 }}>{tooltip.entityName}</div>
          <div style={{ color: "#94a3b8" }}>{tooltip.candidateName}</div>
          <div>{formatMoney(tooltip.amount)} &middot; {tooltip.count} contribution{tooltip.count !== 1 ? "s" : ""}</div>
        </div>
      )}

      <div style={{ marginTop: 10, fontSize: 11, color: "#94a3b8" }}>
        Showing {filteredEntities.length} entities &times; {candidates.length} candidates
      </div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  marginLeft: 8, width: 90, padding: "6px 10px",
  background: "#fff", border: "1px solid #d1d5db", borderRadius: 4,
  color: "#1e293b", fontSize: 13, outline: "none",
};
