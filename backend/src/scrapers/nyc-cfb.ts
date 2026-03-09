import "dotenv/config";
import { Readable } from "stream";
import { createInterface } from "readline";
import db from "../db/connection.js";

// NYC CFB hosts CSV files directly — much more reliable than SODA API
const BASE_URL = "https://www.nyccfb.info/DataLibrary";
const ELECTION_YEARS = ["2025", "2021", "2017"];
const BATCH_SIZE = 1000;

// CSV column positions (0-indexed) from Key-Contribution.csv
const COL = {
  ELECTION: 0,
  OFFICECD: 1,
  RECIPID: 2,
  CANCLASS: 3,
  RECIPNAME: 4,
  COMMITTEE: 5,
  FILING: 6,
  SCHEDULE: 7,
  REFNO: 10,
  DATE: 11,
  REFUNDDATE: 12,
  NAME: 13,
  C_CODE: 14,
  STRNO: 15,
  STRNAME: 16,
  APARTMENT: 17,
  BOROUGHCD: 18,
  CITY: 19,
  STATE: 20,
  ZIP: 21,
  OCCUPATION: 22,
  EMPNAME: 23,
  AMNT: 28,
} as const;

function parseCSVLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseDate(dateStr: string): string | null {
  if (!dateStr) return null;
  const parts = dateStr.split("/");
  if (parts.length !== 3) return null;
  const [month, day, year] = parts;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function mapOffice(code: string): string {
  const offices: Record<string, string> = {
    "1": "Mayor",
    "2": "Public Advocate",
    "3": "Comptroller",
    "4": "Borough President",
    "5": "City Council",
    IS: "Independent Spender",
  };
  return offices[code] || code;
}

function mapContributionType(code: string): string {
  const types: Record<string, string> = {
    IND: "individual",
    CORP: "corporate",
    LLC: "corporate",
    PAC: "pac",
    PCOMP: "pac",
    PART: "partnership",
    UNION: "union",
    EMPO: "employee",
  };
  return types[code] || "other";
}

/** Bulk upsert donors — returns a Map from "name|address|source" to donor ID */
async function bulkUpsertDonors(trx: any, donors: any[]): Promise<Map<string, number>> {
  const idMap = new Map<string, number>();
  if (donors.length === 0) return idMap;

  const donorKey = (d: any) => `${d.name}|${d.address ?? ""}|${d.source}`;

  // Deduplicate within batch
  const uniqueDonors = new Map<string, any>();
  for (const d of donors) {
    const key = donorKey(d);
    if (!uniqueDonors.has(key)) uniqueDonors.set(key, d);
  }

  // Sort by conflict key to prevent deadlocks
  const donorArr = Array.from(uniqueDonors.values()).sort((a, b) =>
    `${a.name}|${a.address ?? ""}`.localeCompare(`${b.name}|${b.address ?? ""}`)
  );

  // Bulk insert with ON CONFLICT DO NOTHING (sub-batched)
  const SUB_BATCH = 200;
  const inserted: any[] = [];
  for (let i = 0; i < donorArr.length; i += SUB_BATCH) {
    const chunk = donorArr.slice(i, i + SUB_BATCH);
    const rows = await trx("donors_raw")
      .insert(chunk)
      .onConflict(trx.raw("(name, COALESCE(address, ''), source)"))
      .ignore()
      .returning(["id", "name", "address", "source"]);
    inserted.push(...rows);
  }

  for (const row of inserted) {
    idMap.set(`${row.name}|${row.address ?? ""}|${row.source}`, row.id);
  }

  // Fetch IDs for conflicted (existing) rows in sub-batches
  const missing = donorArr.filter((d) => !idMap.has(donorKey(d)));
  const LOOKUP_BATCH = 100;
  for (let i = 0; i < missing.length; i += LOOKUP_BATCH) {
    const chunk = missing.slice(i, i + LOOKUP_BATCH);
    const existing = await trx("donors_raw")
      .where(function (this: any) {
        for (const d of chunk) {
          this.orWhere(function (this: any) {
            this.where({ name: d.name, source: d.source })
              .whereRaw("COALESCE(address, '') = COALESCE(?, '')", [d.address]);
          });
        }
      })
      .select("id", "name", "address", "source");

    for (const row of existing) {
      idMap.set(`${row.name}|${row.address ?? ""}|${row.source}`, row.id);
    }
  }

  return idMap;
}

/** Bulk upsert candidates — returns Map from "external_id|source" to candidate ID */
async function bulkUpsertCandidates(trx: any, candidates: any[]): Promise<Map<string, number>> {
  const idMap = new Map<string, number>();
  if (candidates.length === 0) return idMap;

  // Deduplicate within batch
  const unique = new Map<string, any>();
  for (const c of candidates) {
    unique.set(`${c.external_id}|${c.source}`, c);
  }
  // Sort by conflict key to prevent deadlocks
  const candArr = Array.from(unique.values()).sort((a, b) =>
    `${a.external_id}|${a.source}`.localeCompare(`${b.external_id}|${b.source}`)
  );

  // Insert in sub-batches to avoid deadlocks on large sets
  const SUB_BATCH = 50;
  for (let i = 0; i < candArr.length; i += SUB_BATCH) {
    const chunk = candArr.slice(i, i + SUB_BATCH);
    const rows = await trx("candidates")
      .insert(chunk)
      .onConflict(["external_id", "source"])
      .merge(["name", "office"])
      .returning(["id", "external_id", "source"]);

    for (const row of rows) {
      idMap.set(`${row.external_id}|${row.source}`, row.id);
    }
  }

  return idMap;
}

async function processYear(year: string) {
  const url = `${BASE_URL}/${year}_Contributions.csv`;
  console.log(`Fetching ${url}...`);

  const response = await fetch(url);
  if (!response.ok) {
    console.error(`Failed to fetch ${year}: ${response.status}`);
    return 0;
  }

  const reader = response.body!.getReader();
  const stream = new Readable({
    async read() {
      const { done, value } = await reader.read();
      if (done) this.push(null);
      else this.push(Buffer.from(value));
    },
  });

  const rl = createInterface({ input: stream });
  const lines: string[] = [];
  let isHeader = true;

  for await (const line of rl) {
    if (isHeader) {
      isHeader = false;
      continue;
    }
    lines.push(line);
  }

  console.log(`  ${year}: ${lines.length} rows to process`);
  let processed = 0;

  for (let i = 0; i < lines.length; i += BATCH_SIZE) {
    const batch = lines.slice(i, i + BATCH_SIZE);

    // Phase 1: Parse all rows in batch into structured objects
    const parsedRows: Array<{
      donor: any;
      candidate: any;
      contribution: any;
      donorKey: string;
      candidateKey: string;
    }> = [];

    for (const line of batch) {
      const cols = parseCSVLine(line);

      const name = (cols[COL.NAME] || "").toUpperCase();
      if (!name || name === "#NA") continue;

      const dateStr = parseDate(cols[COL.DATE]);
      if (!dateStr) continue;

      const amount = parseFloat(cols[COL.AMNT] || "0");
      if (amount <= 0) continue;

      const recipId = cols[COL.RECIPID] || "";
      if (!recipId) continue;

      const address = [cols[COL.STRNO], cols[COL.STRNAME]]
        .filter(Boolean)
        .join(" ")
        .trim();

      const donor = {
        name,
        address: address || null,
        city: cols[COL.CITY] || null,
        state: cols[COL.STATE] || null,
        zip: (cols[COL.ZIP] || "").substring(0, 5) || null,
        employer: cols[COL.EMPNAME] || null,
        occupation: cols[COL.OCCUPATION] || null,
        source: "nyc",
      };

      const candidate = {
        name: cols[COL.RECIPNAME] || "",
        external_id: recipId,
        office: mapOffice(cols[COL.OFFICECD]),
        election_year: parseInt(cols[COL.ELECTION]) || null,
        source: "nyc",
      };

      const refno = cols[COL.REFNO] || null;
      const contribution = {
        amount_cents: Math.round(amount * 100),
        contributed_at: dateStr,
        contribution_type: mapContributionType(cols[COL.C_CODE]),
        filing_id: refno,
        external_id: refno,
        source: "nyc",
      };

      parsedRows.push({
        donor,
        candidate,
        contribution,
        donorKey: `${donor.name}|${donor.address ?? ""}|${donor.source}`,
        candidateKey: `${candidate.external_id}|${candidate.source}`,
      });
    }

    if (parsedRows.length === 0) {
      processed += batch.length;
      continue;
    }

    // Phase 2: Bulk upsert within a transaction
    const trx = await db.transaction();
    try {
      const donorIdMap = await bulkUpsertDonors(
        trx,
        parsedRows.map((r) => r.donor)
      );
      const candidateIdMap = await bulkUpsertCandidates(
        trx,
        parsedRows.map((r) => r.candidate)
      );

      // Phase 3: Bulk insert contributions
      const contributions = parsedRows
        .map((r) => {
          const donorId = donorIdMap.get(r.donorKey);
          const candidateId = candidateIdMap.get(r.candidateKey);
          if (!donorId || !candidateId) return null;
          return {
            ...r.contribution,
            donor_raw_id: donorId,
            candidate_id: candidateId,
          };
        })
        .filter(Boolean) as any[];

      // Sub-batch contributions to avoid overwhelming Fly Postgres
      const CONTRIB_BATCH = 200;
      for (let ci = 0; ci < contributions.length; ci += CONTRIB_BATCH) {
        const contribChunk = contributions.slice(ci, ci + CONTRIB_BATCH);
        await trx("contributions")
          .insert(contribChunk)
          .onConflict(
            trx.raw("(external_id, source) WHERE external_id IS NOT NULL")
          )
          .ignore();
      }

      await trx.commit();
      processed += batch.length;
      console.log(`  ${year}: ${processed}/${lines.length} processed`);
    } catch (err) {
      await trx.rollback();
      console.error(`  Batch failed at row ${i}:`, err);
      throw err;
    }
  }

  return processed;
}

export async function scrapeNycCfb(onProgress?: (pct: number) => void) {
  console.log("Starting NYC CFB CSV import...\n");
  let total = 0;

  for (let i = 0; i < ELECTION_YEARS.length; i++) {
    const year = ELECTION_YEARS[i];
    const count = await processYear(year);
    total += count;
    console.log(`  ${year} complete: ${count} rows\n`);
    onProgress?.((i + 1) / ELECTION_YEARS.length);
  }

  console.log(`Import complete. Total rows processed: ${total}`);
}

// Run directly when invoked as a script
const isDirectRun = process.argv[1]?.includes("nyc-cfb");
if (isDirectRun) {
  scrapeNycCfb()
    .then(() => db.destroy())
    .catch((err) => {
      console.error("Scrape failed:", err);
      process.exit(1);
    });
}
