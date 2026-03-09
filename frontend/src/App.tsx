import React from "react";
import { Link, Outlet, useLocation } from "react-router-dom";

export default function App() {
  const location = useLocation();

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      {/* Top header bar */}
      <header
        style={{
          background: "#1b2a4a",
          color: "#fff",
          padding: "0 32px",
          height: 56,
          display: "flex",
          alignItems: "center",
          gap: 32,
          flexShrink: 0,
        }}
      >
        <Link to="/" style={{ textDecoration: "none", display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 4,
              background: "#3b82f6",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 13,
              fontWeight: 700,
              color: "#fff",
            }}
          >
            CF
          </div>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#fff", lineHeight: 1.2 }}>
              Campaign Finance Tracker
            </div>
            <div style={{ fontSize: 10, color: "#94a3b8", letterSpacing: "0.04em" }}>
              New York State &amp; City
            </div>
          </div>
        </Link>
        <nav style={{ display: "flex", gap: 2, marginLeft: 16 }}>
          <NavTab to="/" label="Candidates" current={location.pathname} match={["/"]} />
          <NavTab to="/donors" label="Donor Search" current={location.pathname} match={["/donors"]} />
          <NavTab to="/network" label="Network Matrix" current={location.pathname} match={["/network"]} />
          <NavTab to="/communities" label="Communities" current={location.pathname} match={["/communities"]} />
          <NavTab to="/graph" label="Force Graph" current={location.pathname} match={["/graph"]} />
          <NavTab to="/resolution" label="Resolution" current={location.pathname} match={["/resolution"]} />
          <NavTab to="/methodology" label="Methodology" current={location.pathname} match={["/methodology"]} />
        </nav>
      </header>

      {/* Main content */}
      <main style={{ flex: 1, padding: "28px 32px", maxWidth: 1200, width: "100%", margin: "0 auto" }}>
        <Outlet />
      </main>

      {/* Footer */}
      <footer
        style={{
          borderTop: "1px solid #e2e8f0",
          padding: "14px 32px",
          fontSize: 11,
          color: "#94a3b8",
          textAlign: "center",
          flexShrink: 0,
        }}
      >
        Data sourced from NYC Campaign Finance Board public filings
      </footer>
    </div>
  );
}

function NavTab({
  to,
  label,
  current,
  match,
}: {
  to: string;
  label: string;
  current: string;
  match: string[];
}) {
  const isActive = match.some((m) => (m === "/" ? current === "/" : current.startsWith(m)));

  return (
    <Link
      to={to}
      style={{
        color: isActive ? "#fff" : "#94a3b8",
        textDecoration: "none",
        padding: "8px 14px",
        fontSize: 13,
        fontWeight: isActive ? 600 : 400,
        borderRadius: 4,
        background: isActive ? "rgba(255,255,255,0.1)" : "transparent",
        transition: "all 0.15s",
      }}
      onMouseEnter={(e) => {
        if (!isActive) e.currentTarget.style.color = "#cbd5e1";
      }}
      onMouseLeave={(e) => {
        if (!isActive) e.currentTarget.style.color = "#94a3b8";
      }}
    >
      {label}
    </Link>
  );
}
