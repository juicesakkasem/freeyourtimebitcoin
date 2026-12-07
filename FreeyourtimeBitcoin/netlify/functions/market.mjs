// Daily closes for the "Data ที่ควรดู" page: Bitcoin and the assets it is compared with.
// Prices come from Yahoo Finance's public chart endpoint (no key). The Netlify CDN keeps one copy for
// about 12 hours, so Yahoo is asked only a few times a day however many people open the page.
// The long Bitcoin history for the power law chart comes from Coin Metrics (see btcLong).
// If Yahoo fails, the last good copy saved in Netlify Blobs is served instead.

const ASSETS = [
  // id, Yahoo symbol, Thai label, what the number is
  ["btc", "BTC-USD", "Bitcoin", "ราคา USD"],
  ["spx", "SPY", "หุ้นสหรัฐ S&P 500", "กองทุน SPY รวมปันผล"],
  ["gold", "GC=F", "ทองคำ", "ราคาทองล่วงหน้า USD"],
  ["set", "TDEX.BK", "หุ้นไทย SET50", "กองทุน TDEX รวมปันผล (บาท)"],
  ["bond", "TLT", "พันธบัตรสหรัฐ 20 ปี+", "กองทุน TLT รวมดอกเบี้ย"],
];
const RF = "^IRX"; // US 13-week T-bill yield, % per year (risk-free rate for Sharpe and Sortino)
const RANGE = "10y";

async function chart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${RANGE}&interval=1d`;
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; FreeyourtimeBitcoin data page)" } });
  if (!r.ok) throw new Error(`${symbol} HTTP ${r.status}`);
  const res = (await r.json())?.chart?.result?.[0];
  const t = res?.timestamp, q = res?.indicators;
  const close = q?.adjclose?.[0]?.adjclose || q?.quote?.[0]?.close;
  if (!t || !close) throw new Error(`${symbol} no data`);
  const days = [], vals = [];
  for (let i = 0; i < t.length; i++) {
    const v = close[i];
    if (v == null || !isFinite(v) || v <= 0) continue;
    const d = new Date(t[i] * 1000).toISOString().slice(0, 10);
    if (days.length && days[days.length - 1] === d) { vals[vals.length - 1] = +v.toPrecision(7); continue; }
    days.push(d); vals.push(+v.toPrecision(7));
  }
  if (days.length < 250) throw new Error(`${symbol} too short`);
  return { start: days[0], days, vals };
}

// Longer Bitcoin history for the power law chart (Yahoo only goes back to late 2014).
// Coin Metrics Community API, free and without a key. If it fails, the page uses the Yahoo series.
const LONG_FROM = "2011-01-01";
async function btcLong() {
  const url = `https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=PriceUSD&frequency=1d&page_size=10000&start_time=${LONG_FROM}`;
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; FreeyourtimeBitcoin data page)" } });
  if (!r.ok) throw new Error(`coinmetrics HTTP ${r.status}`);
  const rows = (await r.json())?.data;
  if (!Array.isArray(rows)) throw new Error("coinmetrics no data");
  const days = [], vals = [];
  for (const x of rows) {
    const v = +x?.PriceUSD, d = String(x?.time || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !isFinite(v) || v <= 0) continue;
    days.push(d); vals.push(+v.toPrecision(6));
  }
  if (days.length < 3000) throw new Error("coinmetrics too short");
  return { start: days[0], days, vals };
}

// dates are sent as day offsets from the first date, so the file stays small
function pack({ start, days, vals }) {
  const t0 = Date.parse(start);
  return { start, d: days.map((d) => Math.round((Date.parse(d) - t0) / 864e5)), v: vals };
}

async function build() {
  const out = { updated: new Date().toISOString(), source: "Yahoo Finance (daily close)", assets: [], rf: null };
  const all = await Promise.all([...ASSETS.map((a) => chart(a[1])), chart(RF)]);
  ASSETS.forEach(([id, symbol, name, note], i) => out.assets.push({ id, symbol, name, note, ...pack(all[i]) }));
  out.rf = { symbol: RF, ...pack(all[ASSETS.length]) };
  const long = await btcLong().catch((e) => { console.error("btc long history failed:", e?.message); return null; });
  if (long) out.btcLong = { source: "Coin Metrics Community (PriceUSD)", ...pack(long) };
  return out;
}

async function blobStore() {
  try {
    const { getStore } = await import("@netlify/blobs");
    return getStore({ name: "market" });
  } catch {
    return null; // local run without Netlify
  }
}

export default async () => {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=3600",
    "netlify-cdn-cache-control": "public, durable, s-maxage=43200, stale-while-revalidate=86400",
  };
  const store = await blobStore();
  try {
    const data = await build();
    if (!data.btcLong && store) {
      const prev = await store.get("last", { type: "json" }).catch(() => null);
      if (prev?.btcLong) data.btcLong = prev.btcLong;
    }
    if (store) await store.setJSON("last", data).catch(() => {});
    return new Response(JSON.stringify(data), { headers });
  } catch (e) {
    console.error("market data failed:", e?.message);
    const last = store && (await store.get("last", { type: "json" }).catch(() => null));
    if (last) return new Response(JSON.stringify({ ...last, stale: true }), { headers: { ...headers, "netlify-cdn-cache-control": "public, s-maxage=1800" } });
    return Response.json({ error: "data_unavailable" }, { status: 502, headers: { "cache-control": "no-store" } });
  }
};

export const config = { path: "/data/market.json" };
