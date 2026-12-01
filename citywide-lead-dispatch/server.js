const express = require("express");
const { Pool } = require("pg");
const path = require("path");

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use(express.static(path.join(__dirname, "public")));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

const requireAdmin = (req, res, next) => {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return res.status(503).json({ error: "Dashboard password is not configured yet." });
  if (req.header("x-admin-password") !== expected) return res.status(401).json({ error: "Unauthorized" });
  next();
};

async function init() {
  if (!process.env.DATABASE_URL) {
    console.warn("DATABASE_URL is not configured; API will remain unavailable.");
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS citywide_leads (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'Manual',
      source_url TEXT,
      customer_name TEXT,
      contact TEXT,
      location TEXT,
      service TEXT NOT NULL DEFAULT 'Other locksmith service',
      details TEXT,
      status TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New','Qualified','Contacted','Booked','Closed')),
      suggested_reply TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query("CREATE INDEX IF NOT EXISTS citywide_leads_created_at_idx ON citywide_leads(created_at DESC)");
}

app.get("/healthz", (_req, res) => res.json({ ok: true, app: "Citywide Lead Dispatch" }));
app.get("/api/session", requireAdmin, (_req, res) => res.json({ ok: true }));

app.get("/api/leads", requireAdmin, async (req, res) => {
  try {
    const { status, q } = req.query;
    const clauses = [];
    const values = [];
    if (status && status !== "All") { values.push(status); clauses.push(`status = $${values.length}`); }
    if (q) {
      values.push(`%${String(q).slice(0,120)}%`);
      clauses.push(`(COALESCE(customer_name,'') ILIKE $${values.length} OR COALESCE(contact,'') ILIKE $${values.length} OR COALESCE(location,'') ILIKE $${values.length} OR service ILIKE $${values.length} OR COALESCE(details,'') ILIKE $${values.length})`);
    }
    const where = clauses.length ? "WHERE " + clauses.join(" AND ") : "";
    const result = await pool.query(`SELECT * FROM citywide_leads ${where} ORDER BY created_at DESC LIMIT 500`, values);
    res.json({ leads: result.rows });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load leads" }); }
});

app.get("/api/stats", requireAdmin, async (_req, res) => {
  try {
    const result = await pool.query("SELECT status, COUNT(*)::int AS count FROM citywide_leads GROUP BY status");
    const stats = { total: 0, New: 0, Qualified: 0, Contacted: 0, Booked: 0, Closed: 0 };
    for (const row of result.rows) { stats[row.status] = row.count; stats.total += row.count; }
    res.json(stats);
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load stats" }); }
});

app.post("/api/leads", requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const service = String(b.service || "Other locksmith service").slice(0,120);
    const result = await pool.query(
      `INSERT INTO citywide_leads (source,source_url,customer_name,contact,location,service,details,status,suggested_reply)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [String(b.source || "Manual").slice(0,80), b.source_url || null, b.customer_name || null,
       b.contact || null, b.location || null, service, b.details || null,
       ["New","Qualified","Contacted","Booked","Closed"].includes(b.status) ? b.status : "New",
       b.suggested_reply || null]
    );
    res.status(201).json({ lead: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not save lead" }); }
});

app.patch("/api/leads/:id", requireAdmin, async (req, res) => {
  const allowed = ["New","Qualified","Contacted","Booked","Closed"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Invalid status" });
  try {
    const result = await pool.query("UPDATE citywide_leads SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *", [req.body.status, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: "Lead not found" });
    res.json({ lead: result.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not update lead" }); }
});

const port = process.env.PORT || 10000;
init().then(() => app.listen(port, "0.0.0.0", () => console.log("Citywide Lead Dispatch listening on " + port)))
  .catch(err => { console.error("Startup failed", err); process.exit(1); });
