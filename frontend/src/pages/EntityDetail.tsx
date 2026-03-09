import { useParams, useNavigate } from "react-router-dom";
import { useApi } from "../hooks/useApi";

interface Alias {
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  employer: string;
  occupation: string;
}

interface Contribution {
  candidate_id: string;
  candidate_name: string;
  amount: number;
  date: string;
}

interface ConnectedEntity {
  entity_id: string;
  entity_name: string;
  shared_candidates: number;
  total_donated: number;
}

interface CommunityMember {
  entity_id: string;
  entity_name: string;
  total_donated: number;
}

interface EntityData {
  entity_id: string;
  canonical_name: string;
  total_donated: number;
  community_id: number | null;
  aliases: Alias[];
  contributions: Contribution[];
  connected_entities: ConnectedEntity[];
  community_members: CommunityMember[];
}

function formatMoney(n: number): string {
  return "$" + n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

const COMMUNITY_COLORS = [
  "#2563eb", "#7c3aed", "#db2777", "#ea580c", "#0891b2",
  "#059669", "#d97706", "#4f46e5", "#be185d", "#0d9488",
];

function communityColor(id: number | null): string {
  if (id === null || id === undefined) return "#94a3b8";
  return COMMUNITY_COLORS[id % COMMUNITY_COLORS.length];
}

export function EntityDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data, loading, error } = useApi<EntityData>(
    id ? `/api/networks/entities/${id}` : null
  );

  if (loading) return <div style={{ color: "#64748b", padding: 20 }}>Loading entity...</div>;
  if (error) return <div style={{ color: "#dc2626", padding: 20 }}>Error: {error}</div>;
  if (!data) return null;

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: 28 }}>
        <button
          onClick={() => navigate(-1)}
          style={{ background: "none", border: "none", color: "#2563eb", fontSize: 12, cursor: "pointer", padding: 0, marginBottom: 12 }}
        >
          &larr; Back
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <span style={{
            display: "inline-block", width: 12, height: 12, borderRadius: "50%",
            background: communityColor(data.community_id),
          }} />
          <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a" }}>{data.canonical_name}</h1>
        </div>
        <div style={{ fontSize: 13, color: "#64748b", display: "flex", gap: 20 }}>
          <span>Total Donated: <strong style={{ color: "#0f172a" }}>{formatMoney(data.total_donated)}</strong></span>
          {data.community_id !== null && (
            <span>Community: <strong style={{ color: communityColor(data.community_id) }}>#{data.community_id}</strong></span>
          )}
        </div>
      </div>

      {/* Aliases */}
      <Section title="Aliases">
        {data.aliases?.length > 0 ? (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #e2e8f0", background: "#f8fafc" }}>
                <th style={th}>Name</th>
                <th style={th}>Address</th>
                <th style={th}>Employer</th>
                <th style={th}>Occupation</th>
              </tr>
            </thead>
            <tbody>
              {data.aliases.map((a, i) => (
                <tr key={i} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={{ ...td, fontWeight: 500 }}>{a.name}</td>
                  <td style={td}>{[a.address, a.city, a.state, a.zip].filter(Boolean).join(", ")}</td>
                  <td style={td}>{a.employer}</td>
                  <td style={td}>{a.occupation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div style={{ color: "#64748b", fontSize: 13, padding: 16 }}>No alias records found.</div>
        )}
      </Section>

      {/* Contributions */}
      <Section title="Contributions">
        {data.contributions?.length > 0 ? (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #e2e8f0", background: "#f8fafc" }}>
                <th style={th}>Date</th>
                <th style={th}>Candidate</th>
                <th style={{ ...th, textAlign: "right" }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.contributions.map((c, i) => (
                <tr key={i} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={td}>{c.date}</td>
                  <td style={td}>{c.candidate_name}</td>
                  <td style={{ ...td, textAlign: "right", fontWeight: 600, color: "#0f172a" }}>
                    {formatMoney(c.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div style={{ color: "#64748b", fontSize: 13, padding: 16 }}>No contributions found.</div>
        )}
      </Section>

      {/* Connected Entities */}
      <Section title="Connected Entities">
        {data.connected_entities?.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {data.connected_entities.map((ce) => (
              <div
                key={ce.entity_id}
                onClick={() => navigate(`/network/entities/${ce.entity_id}`)}
                style={{
                  display: "flex", justifyContent: "space-between", alignItems: "center",
                  padding: "10px 14px", cursor: "pointer", fontSize: 13, color: "#334155",
                  borderBottom: "1px solid #f1f5f9", transition: "background 0.1s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "#f0f4ff")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                <span style={{ color: "#2563eb", fontWeight: 500 }}>{ce.entity_name}</span>
                <span style={{ color: "#94a3b8", fontSize: 12 }}>
                  {ce.shared_candidates} shared candidate{ce.shared_candidates !== 1 ? "s" : ""} &middot; {formatMoney(ce.total_donated)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ color: "#64748b", fontSize: 13, padding: 16 }}>No connected entities found.</div>
        )}
      </Section>

      {/* Community Members */}
      {data.community_id !== null && data.community_members?.length > 0 && (
        <Section title={`Community #${data.community_id} Members`}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {data.community_members.map((m) => (
              <div
                key={m.entity_id}
                onClick={() => navigate(`/network/entities/${m.entity_id}`)}
                style={{
                  display: "flex", justifyContent: "space-between", alignItems: "center",
                  padding: "10px 14px", cursor: "pointer", fontSize: 13, color: "#334155",
                  borderBottom: "1px solid #f1f5f9", transition: "background 0.1s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "#f0f4ff")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{
                    display: "inline-block", width: 8, height: 8, borderRadius: "50%",
                    background: communityColor(data.community_id),
                  }} />
                  {m.entity_name}
                </span>
                <span style={{ color: "#94a3b8", fontSize: 12 }}>{formatMoney(m.total_donated)}</span>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 24 }}>
      <h2 style={{
        fontSize: 13, fontWeight: 600, color: "#475569", marginBottom: 10,
        textTransform: "uppercase", letterSpacing: "0.06em",
      }}>
        {title}
      </h2>
      <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden" }}>
        {children}
      </div>
    </div>
  );
}

const th: React.CSSProperties = {
  padding: "10px 14px", fontSize: 11, color: "#475569", fontWeight: 600,
  textTransform: "uppercase", letterSpacing: "0.06em", textAlign: "left",
};

const td: React.CSSProperties = {
  padding: "10px 14px", fontSize: 13, color: "#334155",
};
