// Runs by itself after every successful Netlify deploy (the file name is the event name).
// Tells Bing and other IndexNow engines which pages exist, so new or changed pages get picked up sooner.
// The key is public by design: IndexNow checks it at https://<site>/<key>.txt
const HOST = "freeyourtimebitcoin.cashualme.com";
const KEY = "b2ed5ca8f8a3a897d954aa401e64d7e9";

export default async (req) => {
  let deploy = {};
  try { deploy = (await req.json()).payload || {}; } catch {}
  if (deploy.context && deploy.context !== "production") return new Response("skip: " + deploy.context);

  const xml = await fetch("https://" + HOST + "/sitemap.xml").then((r) => r.text());
  const urlList = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  if (!urlList.length) return new Response("no urls");

  const r = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key: KEY, keyLocation: "https://" + HOST + "/" + KEY + ".txt", urlList }),
  });
  console.log("indexnow", r.status, urlList.length);
  return new Response("indexnow " + r.status + " for " + urlList.length + " urls");
};
