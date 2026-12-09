// api/random-can.mjs
// Public, read-only endpoint: returns one random can as JSON.
// Used by external sites:  fetch("https://canvault.vercel.app/api/random-can")
// Uses the anon key only (no write access). CORS is open on purpose.
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Cache-Control", "no-store"); // a new random can on every call
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });

  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) return res.status(500).json({ error: "Missing env vars" });

  try {
    const r = await fetch(
      `${url}/rest/v1/cans?select=id,name,image_url,tags,countries&image_url=not.is.null`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } }
    );
    if (!r.ok) return res.status(502).json({ error: "Database error" });
    const cans = await r.json();
    if (!cans.length) return res.status(404).json({ error: "No cans" });

    const c = cans[Math.floor(Math.random() * cans.length)];
    return res.status(200).json({
      id: c.id,
      name: c.name,
      image: c.image_url,
      tags: c.tags || [],
      countries: c.countries || [],
      link: `https://canvault.vercel.app/?can=${c.id}`,
    });
  } catch (e) {
    return res.status(500).json({ error: "Server error" });
  }
}
