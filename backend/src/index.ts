import "dotenv/config";
import express from "express";
import cors from "cors";
import { candidateRoutes } from "./routes/candidates.js";
import { donorRoutes } from "./routes/donors.js";
import { contributionRoutes } from "./routes/contributions.js";
import { networkRoutes } from "./routes/networks.js";
import { resolutionRoutes } from "./routes/resolution.js";

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use("/api/candidates", candidateRoutes);
app.use("/api/donors", donorRoutes);
app.use("/api/contributions", contributionRoutes);
app.use("/api/networks", networkRoutes);
app.use("/api/resolution", resolutionRoutes);

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

export default app;
