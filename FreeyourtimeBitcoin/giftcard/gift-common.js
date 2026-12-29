// Shared by card.html (top up / claim) and blank.html (print empty cards).
import { Wallet, OutputData, getEncodedToken, MintQuoteState } from "https://esm.sh/@cashu/cashu-ts@4.14.0";
import { scrypt } from "https://esm.sh/@noble/hashes@1.8.0/scrypt";
export { MintQuoteState };

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
// Play-money mint for testing, reachable only from a local server: ?mint=test
export const TEST = LOCAL && new URLSearchParams(location.search).get("mint") === "test";
export const MINT = TEST ? "https://testnut.cashu.space" : "https://mint.lnw.cash";

export const DESIGNS = { t: ["thong", "เจ็บจากทอง มาลอง Bitcoin"], m: ["mia", "เก็บเงินให้เมีย"], r: ["4pi", "พี่รวยทุก 4 ปี"], a: ["akat", "อากาศธาตุ"], n: ["nee", "ใช้หนีรัฐบาลเท่านั้น"], w: ["wai", "วัตถุราคาลงไว"] };

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const fmt = (n) => Number(n).toLocaleString("en-US");

// ---------- codes ----------
// No look-alikes (0/O/Q, 1/I/L, 2/Z, 5/S, 8/B, G), because people write the code by hand.
const PIN_ABC = "ACDEFHJKMNPRTUVWXY34679";
const ID_ABC = "abcdefghjkmnpqrstuvwxyz23456789";
export const PIN_LEN = 8, ID_LEN = 20;

function randomCode(abc, len) {
  const limit = 256 - (256 % abc.length); let out = "";
  while (out.length < len) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < limit && out.length < len) out += abc[b % abc.length];
  return out;
}
export const newPin = () => randomCode(PIN_ABC, PIN_LEN);
export const newCardId = (design) => "1" + design + randomCode(ID_ABC, ID_LEN); // 1 = card format version
export const cleanPin = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const pinLooksRight = (p) => p.length === PIN_LEN && [...p].every((c) => PIN_ABC.includes(c));
export function parseCard(hash) {
  const id = hash.replace(/^#/, "");
  return id.length === ID_LEN + 2 && id[0] === "1" && DESIGNS[id[1]] && [...id.slice(2)].every((c) => ID_ABC.includes(c)) ? { id, design: DESIGNS[id[1]] } : null;
}

// ---------- the money ----------
// Card QR + written code -> wallet seed. Whoever printed the card knows only the QR half.
// scrypt makes guessing codes slow. Changing anything here breaks cards already sold.
const seedOf = (id, pin) => scrypt(new TextEncoder().encode(pin), new TextEncoder().encode("fyt-card-v1:" + id), { N: 2 ** 15, r: 8, p: 1, dkLen: 64 });

// The "flag": 1 sat of every top-up is locked with the QR alone, so a scan can tell a loaded card from an empty one
// without a server. Someone who sees only the QR could take that 1 sat, nothing more.
const flagSeed = (id) => scrypt(new TextEncoder().encode(id), new TextEncoder().encode("fyt-card-flag-v1"), { N: 1024, r: 8, p: 1, dkLen: 64 });

async function walletOf(seed) {
  const w = new Wallet(MINT, { unit: "sat", bip39seed: seed });
  await w.loadMint(); w.cardSeed = seed;
  return w;
}
export const openWallet = (id, pin) => walletOf(seedOf(id, pin));

// Everything a seed ever held. Looks through old keysets too, so a card still works after the mint rotates keys.
async function history(w) {
  const proofs = [];
  for (const ks of w.keyChain.getKeysets()) {
    try { proofs.push(...(await w.restore(0, 40, { keysetId: ks.id })).proofs); }
    catch (e) { if (ks.isActive) throw e; }
  }
  const states = proofs.length ? (await w.checkProofsStates(proofs)).map((s) => s.state) : [];
  return { proofs, live: proofs.filter((_, i) => states[i] === "UNSPENT"), pending: states.includes("PENDING") };
}

// From the QR alone: "empty" (never topped up), "loaded", or "claimed" (flag gone; still let people try a code)
export async function cardStatus(id) {
  const f = await history(await walletOf(flagSeed(id)));
  return f.live.length || f.pending ? "loaded" : f.proofs.length ? "claimed" : "empty";
}

// Paid invoice -> money on the card: all but 1 sat under QR + code, 1 sat as the flag, in one all-or-nothing request.
export async function loadCard(w, id, amount, quote) {
  const ks = w.keyChain.getKeyset(w.keysetId), seed = flagSeed(id), used = (await history(await walletOf(seed))).proofs.length;
  const data = [...OutputData.createDeterministicData(amount - 1, w.cardSeed, 0, ks), ...OutputData.createDeterministicData(1, seed, used, ks)];
  await w.mintProofsBolt11(amount, quote, undefined, { type: "custom", data });
}

// Ask the mint what this QR + code holds (the flag's 1 sat is handed over together with the rest).
export async function readCard(w, id) {
  const m = await history(w);
  if (!m.proofs.length) return { found: false, amount: 0, total: 0 };
  const f = await history(await walletOf(flagSeed(id)));
  const sum = (l) => l.reduce((n, p) => n + Number(p.amount.toString()), 0);
  const live = m.live.length ? [...m.live, ...f.live.slice(0, 1)] : [];
  return { found: true, live, amount: sum(live), total: sum(m.proofs) + (f.proofs.length ? 1 : 0), pending: m.pending };
}

export const makeToken = (proofs) => getEncodedToken({ mint: MINT, proofs, unit: "sat" }, { removeDleq: true });

// ---------- QR ----------
export function qrSvg(text, mode = "Byte", level = "L") {
  const q = qrcode(0, level); q.addData(text, mode); q.make();
  const n = q.getModuleCount(); let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" width="100%" height="100%" shape-rendering="crispEdges" role="img" aria-label="QR"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

let uid = 0;
export const frontSvg = (design) => $(`tpl-${design}-front`).innerHTML.replaceAll("{{UID}}", "u" + ++uid);

// ---------- card picker (order page and print tool) ----------
// Small cards on the left, the one just tapped shown large in `showEl`. Tap: pick; tap a picked one: look at it again;
// tap the one on show: drop it. items() gives what is picked and how many.
export function cardPicker(pickEl, showEl, onChange = () => {}) {
  pickEl.innerHTML = Object.entries(DESIGNS).map(([k, [file, name]], i) => `<div class="item"><button type="button" class="face" aria-label="${name}">${frontSvg(file)}</button><div class="qty"><button type="button" data-step="-1" aria-label="ลดจำนวน">−</button><input type="number" inputmode="numeric" min="0" max="50" value="${i ? 0 : 1}" data-k="${k}" aria-label="จำนวนใบ ${name}"><button type="button" data-step="1" aria-label="เพิ่มจำนวน">+</button></div></div>`).join("");
  let picks = [];
  const box = (item) => item.querySelector("input");
  const preview = (item) => {
    if (item) picks = [item, ...picks.filter((x) => x !== item)].filter((x) => x.matches(".on"));
    showEl.classList.add("preview");
    showEl.innerHTML = picks.length ? `<div class="cardbox land"><div>${frontSvg(DESIGNS[box(picks[0]).dataset.k][0])}</div></div>` : '<p class="hint">กดเลือกลายที่ชอบ แล้วรูปการ์ดจะขึ้นตรงนี้</p>';
  };
  const items = () => [...pickEl.querySelectorAll("input")].map((el) => ({ k: el.dataset.k, name: DESIGNS[el.dataset.k][1], n: Number(el.value) })).filter((x) => x.n > 0);
  const set = (item, n) => {
    n = Math.min(50, Math.max(0, Math.floor(n) || 0)); box(item).value = n;
    item.classList.toggle("on", n > 0); item.querySelector(".face").setAttribute("aria-pressed", n > 0);
  };
  const change = (item, n) => { set(item, n); preview(item); onChange(items()); };
  pickEl.onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const item = b.closest(".item"), v = Number(box(item).value) || 0;
    change(item, b.dataset.step ? v + Number(b.dataset.step) : v > 0 ? (item === picks[0] ? 0 : v) : 1);
  };
  pickEl.onchange = (e) => { const item = e.target.closest(".item"); change(item, Number(box(item).value)); };
  pickEl.querySelectorAll(".item").forEach((x) => set(x, Number(box(x).value)));
  preview(pickEl.querySelector(".item"));
  onChange(items());
  return { items, preview };
}
