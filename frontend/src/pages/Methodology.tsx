export function Methodology() {
  return (
    <div style={{ maxWidth: 780 }}>
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>
          Sources &amp; Methodology
        </h1>
        <p style={{ fontSize: 13, color: "#64748b" }}>
          How this tracker collects, processes, and resolves campaign finance data
        </p>
      </div>

      <Section title="Data Sources">
        <SectionBody>
          <p>
            All contribution data is sourced from publicly available filings published by the{" "}
            <strong>New York City Campaign Finance Board (NYC CFB)</strong>. The CFB requires
            candidates participating in the city's public matching funds program to disclose
            every contribution received.
          </p>
          <InfoTable
            rows={[
              ["Source", "NYC Campaign Finance Board — Data Library"],
              ["URL", "nyccfb.info/follow-the-money/data-library"],
              ["Format", "CSV files per election cycle"],
              ["Cycles Loaded", "2017, 2021, 2025"],
              ["Update Frequency", "Filed disclosure statements (periodic)"],
              ["Fields Used", "Contributor name, address, employer, occupation, amount, date, recipient candidate"],
            ]}
          />
          <p style={{ marginTop: 16 }}>
            Each CSV row represents a single contribution transaction as reported by the
            candidate's campaign. Records are loaded with deduplication on the transaction
            reference number to prevent double-counting across data refreshes.
          </p>
        </SectionBody>
      </Section>

      <Section title="Data Normalization">
        <SectionBody>
          <p>
            Raw filing data contains inconsistencies — name variations, abbreviated addresses,
            different employer spellings. Before analysis, records go through normalization:
          </p>
          <ul style={{ margin: "12px 0", paddingLeft: 20, lineHeight: 1.8 }}>
            <li><strong>Names</strong> are uppercased and trimmed of whitespace</li>
            <li><strong>Addresses</strong> combine street number and street name fields</li>
            <li><strong>ZIP codes</strong> are truncated to 5 digits</li>
            <li><strong>Amounts</strong> are stored as integer cents to avoid floating-point errors</li>
            <li>Records with zero/negative amounts or missing dates are excluded</li>
          </ul>
          <p>
            Donors are deduplicated on the combination of <code style={code}>name + address + source</code> to
            collapse exact duplicates while preserving genuinely distinct individuals.
          </p>
        </SectionBody>
      </Section>

      <Section title="Entity Resolution">
        <SectionBody>
          <p>
            The same real-world donor often appears under different name spellings, addresses,
            or employer descriptions. Entity resolution links these records into unified
            "donor entities" through a multi-stage pipeline:
          </p>

          <h4 style={h4}>1. Blocking</h4>
          <p>
            Comparing every pair of 400K+ donors would be computationally infeasible (80 billion pairs).
            Blocking reduces this by grouping records that are <em>plausibly</em> the same person:
          </p>
          <ul style={ul}>
            <li><strong>Soundex on last name</strong> — phonetically similar surnames are grouped</li>
            <li><strong>ZIP code prefix</strong> — donors in the same area</li>
            <li><strong>Employer token</strong> — donors at the same organization</li>
          </ul>
          <p>
            Blocks larger than 200 records use a <strong>sorted-neighborhood</strong> method with a
            sliding window of 20 to keep comparisons tractable.
          </p>

          <h4 style={h4}>2. Pairwise Similarity</h4>
          <p>
            Within each block, candidate pairs are scored using a weighted combination of five signals:
          </p>
          <InfoTable
            rows={[
              ["Signal", "Method", "Weight"],
              ["Name", "Jaro-Winkler similarity", "0.35"],
              ["Address", "Token-set ratio (fuzzy)", "0.25"],
              ["ZIP code", "Exact 5-digit match", "0.15"],
              ["Employer", "Token-set ratio (fuzzy)", "0.15"],
              ["Occupation", "Fuzzy string ratio", "0.10"],
            ]}
            header
          />
          <p style={{ marginTop: 12 }}>
            Pairs scoring <strong>0.82 or above</strong> are classified as matches.
          </p>

          <h4 style={h4}>3. Transitive Clustering</h4>
          <p>
            Matched pairs are merged using a <strong>Union-Find</strong> data structure with path compression.
            If A matches B and B matches C, all three are grouped into a single entity — even if A and C
            weren't directly compared. The canonical name is chosen as the most frequently occurring
            name variant in each cluster.
          </p>

          <h4 style={h4}>4. Community Detection</h4>
          <p>
            After entity resolution, a <strong>co-donation graph</strong> is constructed: two donor entities
            are connected if they contributed to the same candidates. The{" "}
            <strong>Louvain algorithm</strong> detects communities of donors who share similar
            giving patterns, potentially revealing coordinated donation networks.
          </p>

          <h4 style={h4}>5. Temporal Burst Detection</h4>
          <p>
            A sliding 7-day window scans contributions per candidate to identify groups of 3 or more
            distinct entities donating within the same short period — a potential signal of
            coordinated giving activity.
          </p>
        </SectionBody>
      </Section>

      <Section title="Technology Stack">
        <SectionBody>
          <InfoTable
            rows={[
              ["Component", "Technology"],
              ["Database", "PostgreSQL 16 with pg_trgm extension"],
              ["Backend API", "Node.js, Express, Knex query builder"],
              ["Entity Resolution", "Python, FastAPI, jellyfish, thefuzz, NetworkX"],
              ["Community Detection", "python-louvain (Louvain algorithm)"],
              ["Frontend", "React, TypeScript, Vite"],
              ["Infrastructure", "Docker Compose (Postgres, Redis)"],
            ]}
            header
          />
        </SectionBody>
      </Section>

      <Section title="Limitations &amp; Caveats">
        <SectionBody>
          <ul style={{ ...ul, lineHeight: 2 }}>
            <li>
              Entity resolution is probabilistic — some matches may be incorrect (false positives)
              and some real matches may be missed (false negatives). The 0.82 threshold balances
              precision and recall but is not perfect.
            </li>
            <li>
              Only NYC CFB data is currently loaded. NYS Board of Elections and FEC data are not
              yet integrated, so cross-jurisdictional analysis is not possible.
            </li>
            <li>
              Contributor-reported data may contain errors in the original filings. This tool
              reflects what was disclosed, not necessarily what is accurate.
            </li>
            <li>
              Community detection identifies <em>statistical patterns</em> in giving behavior.
              Shared communities do not imply coordination, affiliation, or wrongdoing.
            </li>
          </ul>
        </SectionBody>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 24 }}>
      <h2
        style={{
          fontSize: 15,
          fontWeight: 700,
          color: "#0f172a",
          marginBottom: 12,
          paddingBottom: 8,
          borderBottom: "2px solid #e2e8f0",
        }}
      >
        {title}
      </h2>
      {children}
    </div>
  );
}

function SectionBody({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        background: "#fff",
        border: "1px solid #e2e8f0",
        borderRadius: 8,
        padding: "20px 24px",
        fontSize: 14,
        color: "#334155",
        lineHeight: 1.7,
      }}
    >
      {children}
    </div>
  );
}

function InfoTable({ rows, header }: { rows: string[][]; header?: boolean }) {
  return (
    <table
      style={{
        width: "100%",
        borderCollapse: "collapse",
        margin: "12px 0",
        fontSize: 13,
      }}
    >
      <tbody>
        {rows.map((row, i) => (
          <tr
            key={i}
            style={{
              borderBottom: "1px solid #f1f5f9",
              background: header && i === 0 ? "#f8fafc" : "transparent",
            }}
          >
            {row.map((cell, j) => {
              const Tag = header && i === 0 ? "th" : "td";
              return (
                <Tag
                  key={j}
                  style={{
                    padding: "8px 12px",
                    textAlign: "left",
                    fontWeight: header && i === 0 ? 600 : j === 0 ? 500 : 400,
                    color: header && i === 0 ? "#475569" : j === 0 ? "#0f172a" : "#64748b",
                    fontSize: header && i === 0 ? 11 : 13,
                    textTransform: header && i === 0 ? "uppercase" : "none",
                    letterSpacing: header && i === 0 ? "0.06em" : "normal",
                  }}
                >
                  {cell}
                </Tag>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const h4: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  color: "#1e293b",
  marginTop: 20,
  marginBottom: 6,
};

const ul: React.CSSProperties = {
  margin: "8px 0",
  paddingLeft: 20,
  lineHeight: 1.8,
};

const code: React.CSSProperties = {
  background: "#f1f5f9",
  padding: "2px 6px",
  borderRadius: 3,
  fontSize: 12,
  fontFamily: "'SF Mono', 'Fira Code', monospace",
  color: "#475569",
};
