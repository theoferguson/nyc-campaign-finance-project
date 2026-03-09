import { useParams, Link } from "react-router-dom";
import { useApi } from "../hooks/useApi";

interface TopDonor {
  donor_name: string;
  total_cents: number;
  contribution_count: number;
}

interface CandidateData {
  id: string;
  name: string;
  office: string;
  party: string;
  election_year: number;
  topDonors: TopDonor[];
}

export function CandidateDetail() {
  const { id } = useParams();
  const { data, loading, error } = useApi<CandidateData>(`/api/candidates/${id}`);

  if (loading) return <div style={{ color: "#64748b", padding: 20 }}>Loading...</div>;
  if (error) return <div style={{ color: "#dc2626", padding: 20 }}>Error: {error}</div>;
  if (!data) return <div style={{ color: "#64748b", padding: 20 }}>Not found</div>;

  return (
    <div>
      <Link to="/" style={{ fontSize: 12, color: "#2563eb", textDecoration: "none", marginBottom: 16, display: "inline-block" }}>
        &larr; All Candidates
      </Link>
      <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>
        {data.name}
      </h1>
      <div style={{ fontSize: 13, color: "#64748b", marginBottom: 28 }}>
        {data.office}{data.party && ` · ${data.party}`}{data.election_year && ` · ${data.election_year}`}
      </div>

      <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden" }}>
        <div style={{ padding: "12px 14px", borderBottom: "2px solid #e2e8f0", background: "#f8fafc" }}>
          <h2 style={{ fontSize: 13, fontWeight: 600, color: "#475569", textTransform: "uppercase", letterSpacing: "0.06em" }}>
            Top Donors
          </h2>
        </div>
        {data.topDonors?.length ? (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                <th style={th}>Donor</th>
                <th style={{ ...th, textAlign: "right" }}>Total</th>
                <th style={{ ...th, textAlign: "right" }}>Count</th>
              </tr>
            </thead>
            <tbody>
              {data.topDonors.map((d, i) => (
                <tr key={i} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={td}>{d.donor_name}</td>
                  <td style={{ ...td, textAlign: "right", fontWeight: 500 }}>
                    ${(d.total_cents / 100).toLocaleString()}
                  </td>
                  <td style={{ ...td, textAlign: "right", color: "#64748b" }}>
                    {d.contribution_count}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div style={{ color: "#64748b", fontSize: 13, padding: 20 }}>
            No contributions recorded yet.
          </div>
        )}
      </div>
    </div>
  );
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
