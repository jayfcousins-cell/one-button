/* The one place One Button touches its back end (26 Nov 2026, plug and play).
 *
 * Every database read/write in onebutton.js goes through store.db(), every file through
 * store.bucket(). Today both are Firebase. Swapping the home of the data (Coasys/AD4M, NAOMS,
 * a self-hosted box) means giving this file a second implementation, not touching 5,000 lines.
 *
 * Mirrors are the gentler step: the data stays here and a copy of each space, as plain links
 * (subject, predicate, object), goes to every network switched on below. A mirror that fails
 * never stops One Button; it is logged and tried again on the next change.
 */
const admin = require("firebase-admin"); // initialised by ./ratelimit

const db = () => admin.firestore();
const bucket = () => admin.storage().bucket();
const FieldValue = admin.firestore.FieldValue;

// Mirrors switched on by environment settings on the function (none by default).
//   OB_MIRROR_URL                 any web address that takes the links JSON by POST
//   OB_AD4M_URL + OB_AD4M_TOKEN   a Coasys AD4M executor (GraphQL); one perspective per space
const mirrors = [];
if (process.env.OB_MIRROR_URL) mirrors.push({ name: "web", send: (pkg) => post(process.env.OB_MIRROR_URL, pkg) });
if (process.env.OB_AD4M_URL && process.env.OB_AD4M_TOKEN) mirrors.push({ name: "ad4m", send: ad4mSend });

async function post(url, body, headers = {}) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json().catch(() => ({}));
}

/* Coasys AD4M: find (or make) the perspective named after the space, then add the links.
 * Written against the AD4M executor's GraphQL (perspectives, perspectiveAdd, perspectiveAddLinks);
 * NOT yet tried against a live executor, so it stays off until one is set up with Coasys.
 * Re-sending the same links adds duplicates, so only links new since the last send go. */
async function ad4mSend(pkg) {
  const gql = (query, variables) => post(process.env.OB_AD4M_URL, { query, variables }, { Authorization: process.env.OB_AD4M_TOKEN })
    .then((r) => { if (r.errors && r.errors.length) throw new Error(r.errors[0].message); return r.data; });
  const name = `One Button ${pkg.space}`;
  const all = (await gql("query { perspectives { uuid name } }")).perspectives || [];
  let p = all.find((x) => x.name === name);
  if (!p) p = (await gql("mutation($name:String!){ perspectiveAdd(name:$name){ uuid name } }", { name })).perspectiveAdd;
  const sent = db().collection("onebutton_mirrors").doc(`ad4m__${pkg.space.replace(/[^\w-]/g, "_")}`);
  const had = new Set(((await sent.get()).data() || {}).keys || []);
  const key = (l) => `${l.source}|${l.predicate}|${l.target}`;
  const fresh = pkg.links.filter((l) => !had.has(key(l)));
  if (fresh.length) await gql("mutation($uuid:String!,$links:[LinkInput!]!){ perspectiveAddLinks(uuid:$uuid, links:$links){ author } }", { uuid: p.uuid, links: fresh });
  await sent.set({ keys: [...had, ...fresh.map(key)], at: Date.now(), perspective: p.uuid });
  return { added: fresh.length };
}

// Send a space's links to every mirror switched on. Never throws.
async function mirror(pkg) {
  const out = {};
  for (const m of mirrors) {
    try { out[m.name] = await m.send(pkg); }
    catch (e) { out[m.name] = { error: String((e && e.message) || e) }; console.warn(`mirror ${m.name}: ${out[m.name].error}`); }
  }
  return out;
}
const mirrorsOn = () => mirrors.map((m) => m.name);

module.exports = { db, bucket, FieldValue, mirror, mirrorsOn };
