import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import App from "./App";
import { CandidateList } from "./pages/CandidateList";
import { CandidateDetail } from "./pages/CandidateDetail";
import { DonorSearch } from "./pages/DonorSearch";
import { NetworkMatrix } from "./pages/NetworkMatrix";
import { EntityDetail } from "./pages/EntityDetail";
import { CommunityView } from "./pages/CommunityView";
import { ForceGraph } from "./pages/ForceGraph";
import { Methodology } from "./pages/Methodology";
import { Resolution } from "./pages/Resolution";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<App />}>
          <Route index element={<CandidateList />} />
          <Route path="candidates/:id" element={<CandidateDetail />} />
          <Route path="donors" element={<DonorSearch />} />
          <Route path="network" element={<NetworkMatrix />} />
          <Route path="network/entities/:id" element={<EntityDetail />} />
          <Route path="communities" element={<CommunityView />} />
          <Route path="graph" element={<ForceGraph />} />
          <Route path="resolution" element={<Resolution />} />
          <Route path="methodology" element={<Methodology />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </React.StrictMode>
);
