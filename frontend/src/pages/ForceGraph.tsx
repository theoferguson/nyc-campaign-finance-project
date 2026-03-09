import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../hooks/useApi";

interface GraphNode {
  id: string;
  name: string;
  type: "entity" | "candidate";
  community_id: number | null;
  total_donated: number;
}

interface GraphEdge {
  source: string;
  target: string;
  weight: number;
}

interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const COMMUNITY_COLORS = [
  "#2563eb", "#7c3aed", "#db2777", "#ea580c", "#0891b2",
  "#059669", "#d97706", "#4f46e5", "#be185d", "#0d9488",
];

function communityColor(id: number | null): string {
  if (id === null || id === undefined) return "#94a3b8";
  return COMMUNITY_COLORS[id % COMMUNITY_COLORS.length];
}

function formatMoney(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return "$" + n.toLocaleString();
}

export function ForceGraph() {
  const navigate = useNavigate();
  const [minAmount, setMinAmount] = useState(5000);
  const [communityFilter, setCommunityFilter] = useState<string>("all");
  const [hoveredNode, setHoveredNode] = useState<SimNode | null>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });

  const svgRef = useRef<SVGSVGElement>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const animRef = useRef<number>(0);
  const iterRef = useRef(0);

  const url = `/api/networks/graph?min_amount=${minAmount}`;
  const { data, loading, error } = useApi<GraphData>(url);

  const communityIds = useMemo(() => {
    if (!data) return [];
    const ids = new Set<number>();
    data.nodes.forEach((n) => { if (n.community_id !== null) ids.add(n.community_id); });
    return Array.from(ids).sort((a, b) => a - b);
  }, [data]);

  const filteredData = useMemo(() => {
    if (!data) return null;
    let nodes = data.nodes;
    if (communityFilter !== "all") {
      const cid = Number(communityFilter);
      const entityIds = new Set(nodes.filter((n) => n.type === "entity" && n.community_id === cid).map((n) => n.id));
      const connectedCandidates = new Set<string>();
      data.edges.forEach((e) => {
        if (entityIds.has(e.source)) connectedCandidates.add(e.target);
        if (entityIds.has(e.target)) connectedCandidates.add(e.source);
      });
      nodes = nodes.filter((n) => entityIds.has(n.id) || connectedCandidates.has(n.id));
    }
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = data.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));
    return { nodes, edges };
  }, [data, communityFilter]);

  const maxWeight = useMemo(() => {
    if (!filteredData) return 1;
    return Math.max(1, ...filteredData.edges.map((e) => e.weight));
  }, [filteredData]);

  useEffect(() => {
    if (!filteredData || !svgRef.current) return;

    const W = 900;
    const H = 600;

    const simNodes: SimNode[] = filteredData.nodes.map((n) => ({
      ...n,
      x: W / 2 + (Math.random() - 0.5) * W * 0.6,
      y: H / 2 + (Math.random() - 0.5) * H * 0.6,
      vx: 0, vy: 0,
    }));

    const nodeMap = new Map<string, number>();
    simNodes.forEach((n, i) => nodeMap.set(n.id, i));

    const edgesIdx = filteredData.edges
      .map((e) => ({ s: nodeMap.get(e.source)!, t: nodeMap.get(e.target)!, w: e.weight }))
      .filter((e) => e.s !== undefined && e.t !== undefined);

    nodesRef.current = simNodes;
    iterRef.current = 0;

    const repulsion = 800;
    const attraction = 0.005;
    const gravity = 0.01;
    const damping = 0.9;
    const maxIter = 500;

    function tick() {
      iterRef.current++;
      const cooling = Math.max(0.01, 1 - iterRef.current / maxIter);
      const N = simNodes.length;

      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const dx = simNodes[i].x - simNodes[j].x;
          const dy = simNodes[i].y - simNodes[j].y;
          const dist2 = dx * dx + dy * dy + 1;
          const dist = Math.sqrt(dist2);
          const force = (repulsion * cooling) / dist2;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          simNodes[i].vx += fx; simNodes[i].vy += fy;
          simNodes[j].vx -= fx; simNodes[j].vy -= fy;
        }
      }

      for (const e of edgesIdx) {
        const a = simNodes[e.s];
        const b = simNodes[e.t];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) + 0.1;
        const force = attraction * dist * cooling;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx += fx; a.vy += fy;
        b.vx -= fx; b.vy -= fy;
      }

      for (const n of simNodes) {
        n.vx += (W / 2 - n.x) * gravity * cooling;
        n.vy += (H / 2 - n.y) * gravity * cooling;
      }

      for (const n of simNodes) {
        n.vx *= damping; n.vy *= damping;
        n.x += n.vx; n.y += n.vy;
        n.x = Math.max(20, Math.min(W - 20, n.x));
        n.y = Math.max(20, Math.min(H - 20, n.y));
      }

      renderGraph(simNodes, edgesIdx);

      if (iterRef.current < maxIter) {
        animRef.current = requestAnimationFrame(tick);
      }
    }

    function renderGraph(nodes: SimNode[], edges: { s: number; t: number; w: number }[]) {
      const svg = svgRef.current;
      if (!svg) return;
      while (svg.firstChild) svg.removeChild(svg.firstChild);

      for (const e of edges) {
        const a = nodes[e.s];
        const b = nodes[e.t];
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("x1", String(a.x));
        line.setAttribute("y1", String(a.y));
        line.setAttribute("x2", String(b.x));
        line.setAttribute("y2", String(b.y));
        const opacity = 0.06 + (e.w / maxWeight) * 0.35;
        line.setAttribute("stroke", `rgba(100, 116, 139, ${opacity})`);
        line.setAttribute("stroke-width", "1");
        svg.appendChild(line);
      }

      for (const n of nodes) {
        if (n.type === "candidate") {
          const size = 6;
          const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
          const points = [
            `${n.x},${n.y - size}`, `${n.x + size},${n.y}`,
            `${n.x},${n.y + size}`, `${n.x - size},${n.y}`,
          ].join(" ");
          poly.setAttribute("points", points);
          poly.setAttribute("fill", "#475569");
          poly.setAttribute("stroke", "#e2e8f0");
          poly.setAttribute("stroke-width", "1");
          poly.setAttribute("data-id", n.id);
          poly.setAttribute("data-type", "candidate");
          poly.style.cursor = "pointer";
          svg.appendChild(poly);
        } else {
          const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
          const radius = Math.max(4, Math.min(12, Math.sqrt(n.total_donated / 1000)));
          circle.setAttribute("cx", String(n.x));
          circle.setAttribute("cy", String(n.y));
          circle.setAttribute("r", String(radius));
          circle.setAttribute("fill", communityColor(n.community_id));
          circle.setAttribute("stroke", "#fff");
          circle.setAttribute("stroke-width", "1.5");
          circle.setAttribute("data-id", n.id);
          circle.setAttribute("data-type", "entity");
          circle.style.cursor = "pointer";
          svg.appendChild(circle);
        }
      }
    }

    animRef.current = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(animRef.current); };
  }, [filteredData, maxWeight]);

  const handleSvgMouseMove = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    const target = e.target as SVGElement;
    const id = target.getAttribute("data-id");
    if (id) {
      const node = nodesRef.current.find((n) => n.id === id);
      if (node) {
        setHoveredNode(node);
        setMousePos({ x: e.clientX + 12, y: e.clientY + 12 });
        return;
      }
    }
    setHoveredNode(null);
  }, []);

  const handleSvgClick = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    const target = e.target as SVGElement;
    const id = target.getAttribute("data-id");
    const type = target.getAttribute("data-type");
    if (id && type === "entity") navigate(`/network/entities/${id}`);
  }, [navigate]);

  if (loading) return <div style={{ color: "#64748b", padding: 20 }}>Loading graph...</div>;
  if (error) return <div style={{ color: "#dc2626", padding: 20 }}>Error: {error}</div>;
  if (!data || !data.nodes || data.nodes.length === 0) {
    return (
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 24 }}>Force Graph</h1>
        <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: 40, textAlign: "center" }}>
          <div style={{ fontSize: 16, color: "#334155", marginBottom: 8, fontWeight: 600 }}>No graph data available</div>
          <div style={{ fontSize: 13, color: "#64748b", lineHeight: 1.6 }}>
            Run the entity resolution pipeline to generate the network graph.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#0f172a", marginBottom: 4 }}>Force Graph</h1>
        <p style={{ fontSize: 13, color: "#64748b" }}>Entity-candidate network visualization</p>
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
        <div style={{ fontSize: 11, color: "#64748b", display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "#2563eb" }} />
            Entity
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ display: "inline-block", width: 8, height: 8, background: "#475569", transform: "rotate(45deg)" }} />
            Candidate
          </span>
        </div>
      </div>

      {/* SVG */}
      <div style={{
        border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden", background: "#fafbfc",
      }}>
        <svg
          ref={svgRef}
          width={900} height={600}
          style={{ display: "block", width: "100%", height: "auto" }}
          viewBox="0 0 900 600"
          onMouseMove={handleSvgMouseMove}
          onMouseLeave={() => setHoveredNode(null)}
          onClick={handleSvgClick}
        />
      </div>

      {/* Tooltip */}
      {hoveredNode && (
        <div style={{
          position: "fixed", left: mousePos.x, top: mousePos.y,
          background: "#1e293b", borderRadius: 6, padding: "10px 14px",
          fontSize: 12, color: "#f1f5f9", pointerEvents: "none", zIndex: 100,
          lineHeight: 1.6, boxShadow: "0 4px 16px rgba(0,0,0,0.2)",
        }}>
          <div style={{ fontWeight: 600 }}>{hoveredNode.name}</div>
          <div style={{ color: "#94a3b8" }}>{hoveredNode.type === "entity" ? "Entity" : "Candidate"}</div>
          {hoveredNode.total_donated > 0 && (
            <div>{formatMoney(hoveredNode.total_donated)}</div>
          )}
        </div>
      )}

      <div style={{ marginTop: 10, fontSize: 11, color: "#94a3b8" }}>
        {filteredData ? `${filteredData.nodes.length} nodes, ${filteredData.edges.length} edges` : ""}
      </div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  marginLeft: 8, width: 90, padding: "6px 10px",
  background: "#fff", border: "1px solid #d1d5db", borderRadius: 4,
  color: "#1e293b", fontSize: 13, outline: "none",
};
