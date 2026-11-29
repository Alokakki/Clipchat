const $ = (id) => document.getElementById(id);
const MAX_FILE = 4 * 1024 * 1024;   // free Firebase limit: files live in Firestore
const ls = {
  get: (k, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};
const ss = {
  get: (k) => { try { return sessionStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch {} },
};
const S = {
  ws: null, token: "", retry: 0, user: null, authed: false, signOut: null,
  uid: ls.get("uid") || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)),
  nick: ls.get("nick"), room: null, cred: null, rooms: [], msgs: [], lastDay: "",
  autoCopy: ls.get("autoCopy", "1") === "1", pending: null,
};
ls.set("uid", S.uid);

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function toast(t) { const e = $("toast"); e.textContent = t; e.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove("show"), 1900); }
function color(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 60% 46%)`; }
function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
function fmtSize(n) { return n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(0) + " KB" : (n / 1048576).toFixed(1) + " MB"; }
function dayLabel(ts) {
  const d = new Date(ts), t = new Date(), y = new Date(Date.now() - 864e5);
  if (d.toDateString() === t.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}
function relTime(ts) {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString() ? fmtTime(ts) : d.toLocaleDateString([], { day: "numeric", month: "short" });
}
function typeBadge(t) {
  const lock = '<svg viewBox="0 0 24 24"><path d="M18 8h-1V6a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zM9 6a3 3 0 0 1 6 0v2H9V6z"/></svg>';
  const b = el("span", "badge b-" + t);
  b.innerHTML = t === "private" ? lock + "Private" : t === "invite" ? "Invite only" : "Public"; // static strings only
  return b;
}

async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch {}
  const ta = document.createElement("textarea");
  ta.value = text; ta.style.cssText = "position:fixed;opacity:0;top:0";
  document.body.appendChild(ta); ta.focus(); ta.select();
  let ok = false; try { ok = document.execCommand("copy"); } catch {}
  ta.remove(); return ok;
}

// ---------- modal ----------
function openModal(build) { const c = $("card"); c.innerHTML = ""; build(c); $("modal").classList.remove("hidden"); const i = c.querySelector("input[type=text],input[type=password]"); if (i) setTimeout(() => i.focus(), 30); }
function closeModal() { $("modal").classList.add("hidden"); }
$("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal") && S.nick) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (S.nick) closeModal(); $("viewer").classList.add("hidden"); $("menu").classList.add("hidden"); } });

function field(c, label, id, type = "text", ph = "") {
  c.append(Object.assign(el("label", null, label), { htmlFor: id }));
  const i = el("input"); i.type = type; i.id = id; i.placeholder = ph; i.autocomplete = "off"; c.append(i); return i;
}
function buttons(c, okLabel, onOk, cancel = true) {
  const b = el("div", "btns");
  if (cancel) { const x = el("button", null, "Cancel"); x.onclick = closeModal; b.append(x); }
  const ok = el("button", "main", okLabel); ok.onclick = onOk; b.append(ok); c.append(b);
  c.querySelectorAll("input[type=text],input[type=password]").forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") onOk(); }));
}

function askNick(then) {
  openModal((c) => {
    c.append(el("h3", null, "Name this device"), el("p", "sub", "Others in a room will see this name next to your messages."));
    const i = field(c, "Device name", "nickIn", "text", "e.g. Alok's Phone");
    i.maxLength = 24;
    i.value = S.nick || (/iPhone|Android.*Mobile/.test(navigator.userAgent) ? "Phone" : /iPad|Tablet/.test(navigator.userAgent) ? "Tablet" : "Laptop");
    buttons(c, "Continue", () => {
      const v = i.value.trim(); if (!v) return;
      S.nick = v; ls.set("nick", v); $("meBtn").textContent = v; closeModal(); if (then) then();
    }, !!S.nick);
  });
}

function askCreate() {
  openModal((c) => {
    c.append(el("h3", null, "Create a room"), el("p", "sub", "Anyone can create a room. Pick who can get in."));
    const name = field(c, "Room name", "rName", "text", "e.g. Work files"); name.maxLength = 40;
    c.append(el("label", null, "Room type"));
    const types = el("div", "types");
    const opts = [
      ["public", "Public", "Listed for everyone. Anyone can join."],
      ["private", "Private (password)", "Listed, but people need the password."],
      ["invite", "Invite only", "Hidden. Only people with your invite link can join."],
    ];
    opts.forEach(([v, t, d], idx) => {
      const l = el("label", "type"); l.style.margin = "0";
      const r = el("input"); r.type = "radio"; r.name = "kind"; r.value = v; r.checked = idx === 0;
      const w = el("div"); w.append(el("b", null, t), el("span", null, d)); l.append(r, w); types.append(l);
    });
    c.append(types);
    const pwBox = el("div"); pwBox.classList.add("hidden");
    c.append(pwBox);
    const pw = field(pwBox, "Room password (4+ characters)", "rPw", "password"); pw.maxLength = 64;
    types.addEventListener("change", () => pwBox.classList.toggle("hidden", c.querySelector("input[name=kind]:checked").value !== "private"));
    const err = el("div", "err"); c.append(err);
    buttons(c, "Create", () => {
      const kind = c.querySelector("input[name=kind]:checked").value;
      if (!name.value.trim()) { err.textContent = "Give the room a name."; return; }
      if (kind === "private" && pw.value.length < 8) { err.textContent = "Password must be at least 8 characters."; return; }
      S.pending = { password: kind === "private" ? pw.value : "" };
      send({ type: "create", name: name.value.trim(), kind, password: pw.value, nick: S.nick, uid: S.uid });
      closeModal();
    });
  });
}

function askPassword(r, message) {
  openModal((c) => {
    c.append(el("h3", null, r.name), el("p", "sub", "This room is private. Enter the password to join."));
    const pw = field(c, "Password", "jPw", "password");
    const err = el("div", "err", message || ""); c.append(err);
    buttons(c, "Join", () => { if (!pw.value) return; closeModal(); join({ id: r.id, password: pw.value }); });
  });
}

function askNewPassword() {
  openModal((c) => {
    c.append(el("h3", null, "Change room password"), el("p", "sub", "Only you, the admin, can do this. People already inside stay in. New people need the new password."));
    const a = field(c, "New password (8 to 64 characters)", "npw", "password");
    const err = el("div", "err"); c.append(err);
    buttons(c, "Change", () => { if (a.value.length < 8 || a.value.length > 64) { err.textContent = "Use 8 to 64 characters."; return; } send({ type: "setpw", password: a.value }); closeModal(); });
  });
}
function showMembers(m) {
  openModal((c) => {
    c.append(el("h3", null, "People in this room"), el("p", "sub", "A removed person cannot join again until you allow them back."));
    const box = el("div");
    m.list.forEach((p) => {
      const row = el("div", "prow");
      row.append(el("span", "pn", p.name + (p.by === m.me ? " (you)" : "") + (p.online ? " - online" : "") + (p.banned ? " - removed" : "")));
      if (p.by !== m.me) {
        const b = el("button", p.banned ? "back" : "", p.banned ? "Allow back" : "Remove");
        b.onclick = () => { send({ type: p.banned ? "unban" : "kick", by: p.by }); closeModal(); };
        row.append(b);
      }
      box.append(row);
    });
    if (!m.list.length) box.append(el("p", "sub", "Nobody else yet."));
    c.append(box); buttons(c, "Close", closeModal, false);
  });
}

function askInviteLink() {
  openModal((c) => {
    c.append(el("h3", null, "Join with an invite"), el("p", "sub", "Paste the invite link you were sent."));
    const i = field(c, "Invite link", "invIn", "text", "https://…/#i=…");
    const err = el("div", "err"); c.append(err);
    buttons(c, "Join", () => {
      if (!joinFromHash(i.value.slice(i.value.indexOf("#")))) { err.textContent = "That does not look like an invite link."; return; }
      closeModal();
    });
  });
}

// ---------- connection (Firebase only: no server, the page talks to Firestore directly) ----------
let FB = null;   // created once the Firebase scripts have loaded
function send(o) { if (FB && S.authed) FB.handle(o); }
async function sendAuth() {
  S.authed = false; if (!S.user || !FB) return;
  try {
    await FB.start(S.user);   // fails with permission-denied if this account is not on the allow-list in firestore.rules
    onServer({ type: "authed" });
    if (/[?&]selftest/.test(location.search)) FB.selftest().then(showSelftest).catch((e) => toast("Self-test failed: " + (e.code || e.message)));
  } catch (e) { onServer({ type: "auth-error", message: e.code === "permission-denied" ? "This account is not allowed here." : "Could not reach Firebase. Try again." }); }
}
function connect() {
  if (!S.user || !FB) return;
  S.ws = { readyState: 1, close() { FB.stop(); S.ws = null; S.authed = false; $("conn").classList.remove("on"); } };
  $("conn").classList.add("on"); sendAuth();
}
function showSelftest(R) {
  openModal((c) => {
    const bad = R.filter((r) => !r[0]).length;
    c.append(el("h3", null, bad ? `Security self-test: ${bad} PROBLEM(S)` : "Security self-test: all good"), el("p", "sub", "Each line tries something that should be refused (or allowed)."));
    R.forEach((r) => c.append(el("div", "prow", `${r[0] ? "PASS" : "FAIL"}  ${r[1]}  (${r[2]})`)));
    buttons(c, "Close", closeModal, false);
  });
}

function makeBackend(db, F) {
  const { collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, deleteField, onSnapshot, query, where, orderBy, limit, serverTimestamp, writeBatch, Timestamp, arrayUnion } = F;
  const rc = collection(db, "rooms"), rd = (id) => doc(db, "rooms", id), sub = (id, n) => collection(db, "rooms", id, n);
  const sd = (id, n, k) => doc(db, "rooms", id, n, k), ud = (u) => doc(db, "users", u);
  const sleep = (t) => new Promise((r) => setTimeout(r, t));
  const in3days = () => Timestamp.fromMillis(Date.now() + 3 * 864e5);
  const ms = (t) => (t && t.toMillis ? t.toMillis() : Date.now());
  const nick = () => String(S.nick || "Device").slice(0, 24);
  const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, "0")).join("");
  const B = { uid: "", rootUn: [], roomUn: [], lists: { public: [], private: [] }, extra: [], mine: [], cur: null };

  const toRoom = (d) => { const x = d.data({ serverTimestamps: "estimate" }); return { id: d.id, name: x.name, type: x.type, online: 0, created: ms(x.created), last: null }; };
  const toMsg = (d) => {
    const x = d.data({ serverTimestamps: "estimate" }), base = { id: d.id, at: ms(x.at), uid: x.dev || x.uid, by: x.uid, from: x.from, starred: !!x.starred, exp: x.exp ? ms(x.exp) : 0 };
    if (!x.file) return { ...base, kind: "text", text: x.text };
    const f = x.file, type = String(f.type || "");
    return { ...base, kind: "file", file: { id: d.id, name: String(f.name || "file").slice(0, 120), size: +f.size || 0, type, chunks: +f.chunks || 0, image: ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type), thumb: /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(f.thumb || "") ? f.thumb : "", gone: false } };
  };
  function emitRooms() {
    const seen = new Map(); [...B.lists.public, ...B.lists.private, ...B.extra].forEach((r) => seen.set(r.id, r));
    onServer({ type: "rooms", rooms: [...seen.values()].sort((a, b) => b.created - a.created) });
  }
  async function loadExtra() {   // rooms I belong to that are not in the public/private lists (invite-only rooms)
    const known = new Set([...B.lists.public, ...B.lists.private].map((r) => r.id));
    const docs = await Promise.all(B.mine.filter((id) => !known.has(id)).slice(0, 30).map((id) => getDoc(rd(id)).catch(() => null)));
    B.extra = docs.filter((d) => d && d.exists()).map(toRoom); emitRooms();
  }
  function closeRoom() { B.roomUn.forEach((f) => f()); B.roomUn = []; B.cur = null; }
  function stop() { B.rootUn.forEach((f) => f()); B.rootUn = []; closeRoom(); B.lists = { public: [], private: [] }; B.extra = []; }
  async function wipe(col) { for (;;) { const s = await getDocs(query(col, limit(400))); if (s.empty) return; const b = writeBatch(db); s.docs.forEach((d) => b.delete(d.ref)); await b.commit(); } }

  const IMG = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]), cid = (i) => String(i).padStart(3, "0"), blobs = new Map();
  const chunkRef = (rid, mid, i) => doc(db, "rooms", rid, "msgs", mid, "chunks", cid(i));
  const dropChunks = (rid, mid, n) => { for (let i = 0; i < n; i++) deleteDoc(chunkRef(rid, mid, i)).catch(() => {}); };   // best effort
  async function wipeMsgs(id) {   // delete every message of a room (and the file pieces behind file messages)
    for (;;) {
      const s = await getDocs(query(sub(id, "msgs"), limit(40))); if (s.empty) return;
      const files = s.docs.map((d) => [d.id, d.data().file]);   // read first, then delete
      const b = writeBatch(db); s.docs.forEach((d) => b.delete(d.ref)); await b.commit();
      files.forEach(([mid, f]) => { if (f) dropChunks(id, mid, f.chunks || 0); });
    }
  }
  async function upload(p, progress) {   // files are cut into ~450 KB pieces (Firestore documents are limited to 1 MB)
    const cur = B.cur; if (!cur) throw new Error("no room");
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(p.blob); });
    const CH = 600000, n = Math.ceil(b64.length / CH), mref = doc(sub(cur.id, "msgs")), exp = in3days();
    try {
      for (let i = 0; i < n; i++) { await setDoc(chunkRef(cur.id, mref.id, i), { uid: B.uid, d: b64.slice(i * CH, (i + 1) * CH), exp }); progress((i + 1) / (n + 1)); }
      const file = { name: String(p.name).slice(0, 120), size: p.blob.size, type: String(p.type).slice(0, 100), chunks: n }; if (p.thumb) file.thumb = p.thumb;
      await setDoc(mref, { uid: B.uid, dev: String(S.uid).slice(0, 40), from: nick(), file, at: serverTimestamp(), starred: false, exp });
    } catch (e) { dropChunks(cur.id, mref.id, n); throw e; }
    progress(1);
  }
  async function fetchFile(f) {
    if (blobs.has(f.id)) return blobs.get(f.id);
    const s = await getDocs(collection(db, "rooms", B.cur.id, "msgs", f.id, "chunks"));
    if (s.docs.length !== f.chunks) throw new Error("File is incomplete");
    const b64 = s.docs.map((d) => [d.id, d.data().d]).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map((x) => x[1]).join("");
    const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const blob = new Blob([u8], { type: f.image ? f.type : "application/octet-stream" });   // never trust the stored type for non-images
    blobs.set(f.id, blob); return blob;
  }

  function ingest(cur) {   // merge the "recent" and "starred" listeners into one list and tell the UI what changed
    if (!cur.a || !cur.b) return;
    const now = Date.now(), all = new Map([...cur.a, ...cur.b]);
    const view = [...all.values()].filter((m) => m.starred || !m.exp || m.exp > now).sort((x, y) => x.at - y.at);
    const old = cur.view; cur.view = view;
    if (!old) return onServer({ type: "joined", me: S.uid, by: B.uid, room: cur.room, history: view });
    const oid = new Map(old.map((m) => [m.id, m])), nid = new Set(view.map((m) => m.id));
    const lastAt = old.length ? old[old.length - 1].at : 0, added = view.filter((m) => !oid.has(m.id));
    if (added.some((m) => m.at < lastAt)) return onServer({ type: "history", history: view });
    old.forEach((m) => { if (!nid.has(m.id)) onServer({ type: "removed", id: m.id }); });
    view.forEach((m) => { const o = oid.get(m.id); if (o && o.starred !== m.starred) onServer({ type: "star", id: m.id, on: m.starred }); });
    added.forEach((m) => onServer({ type: "msg", msg: m }));
  }
  async function gone(id, e) {   // lost access to the room: removed by the admin, or the room was deleted
    if (!B.cur || B.cur.id !== id || e.code !== "permission-denied") return;
    closeRoom(); await sleep(1500);
    const exists = await getDoc(rd(id)).then((d) => d.exists(), () => true);
    onServer({ type: exists ? "kicked" : "deleted" });
  }
  async function open(id) {
    closeRoom();
    const r = (await getDoc(rd(id))).data(), owner = r.ownerUid === B.uid;
    let invite; if (owner && r.type === "invite") invite = (await getDoc(sd(id, "secret", "code"))).data().v;
    const cur = (B.cur = { id, owner, members: [], room: { id, name: r.name, type: r.type, invite, owner } });
    const err = (e) => gone(id, e), snap = (s) => new Map(s.docs.map((d) => [d.id, toMsg(d)]));
    B.roomUn.push(onSnapshot(query(sub(id, "msgs"), orderBy("at", "desc"), limit(200)), (s) => { cur.a = snap(s); ingest(cur); }, err));
    B.roomUn.push(onSnapshot(query(sub(id, "msgs"), where("starred", "==", true)), (s) => { cur.b = snap(s); ingest(cur); }, err));
    B.roomUn.push(onSnapshot(sub(id, "members"), (s) => { cur.members = s.docs.map((d) => ({ by: d.id, name: d.data().name })); onServer({ type: "presence", names: cur.members.map((p) => p.name) }); }, err));
    if (owner) {   // backup clean-up: remove expired messages (the Firestore TTL policy normally does this)
      getDocs(query(sub(id, "msgs"), where("exp", "<", Timestamp.now()), limit(400))).then((s) => { const b = writeBatch(db); s.docs.forEach((d) => b.delete(d.ref)); return s.empty ? 0 : b.commit(); }).catch(() => {});
    }
  }

  async function run(m) {
    const cur = B.cur, uid = B.uid, E = (message) => onServer({ type: "error", message });
    switch (m.type) {
      case "list": return emitRooms();
      case "leave": return closeRoom();
      case "create": {
        const name = String(m.name || "").trim().slice(0, 40), kind = m.kind, pw = String(m.password || "");
        if (!name || !["public", "private", "invite"].includes(kind)) return E("Give the room a name and a type.");
        if (kind === "private" && (pw.length < 8 || pw.length > 64)) return E("Password must be 8 to 64 characters.");
        const id = doc(rc).id, code = kind === "private" ? pw : kind === "invite" ? rand() : "";
        await setDoc(rd(id), { name, type: kind, ownerUid: uid, created: serverTimestamp() });
        if (code) await setDoc(sd(id, "secret", "code"), { v: code });
        await setDoc(sd(id, "members", uid), { name: nick(), joinedAt: serverTimestamp() });
        setDoc(ud(uid), { rooms: arrayUnion(id) }, { merge: true }).then(loadExtra, () => {});
        return open(id);
      }
      case "join": {
        const id = String(m.id || ""), rs = await getDoc(rd(id));
        if (!rs.exists()) return onServer({ type: "join-error", reason: "notfound", message: "This room no longer exists." });
        const r = rs.data(), why = r.type === "private" ? "password" : "invite";
        if (!(await getDoc(sd(id, "members", uid))).exists()) {
          const code = r.type === "private" ? String(m.password || "") : r.type === "invite" ? String(m.invite || "") : "";
          if (r.type !== "public" && !code) return onServer({ type: "join-error", reason: why, id, name: r.name, message: r.type === "private" ? "" : "This room is invite only. Ask for a fresh invite link." });
          const data = { name: nick(), joinedAt: serverTimestamp() }; if (code) data.code = code;
          try { await setDoc(sd(id, "members", uid), data); }
          catch { return onServer({ type: "join-error", reason: why, id, name: r.name, message: r.type === "private" ? "Wrong password, or the admin removed you." : "This invite is not valid, or the admin removed you." }); }
          if (code) updateDoc(sd(id, "members", uid), { code: deleteField() }).catch(() => {});
          setDoc(ud(uid), { rooms: arrayUnion(id) }, { merge: true }).then(loadExtra, () => {});
        }
        return open(id);
      }
      case "msg": {
        const t = String(m.text || ""); if (!cur || !t.trim()) return;
        if (t.length > 20000) return E("That message is too long (limit 20,000 characters).");
        return void (await addDoc(sub(cur.id, "msgs"), { uid, dev: String(S.uid).slice(0, 40), from: nick(), text: t, at: serverTimestamp(), starred: false, exp: in3days() }));
      }
      case "star": {
        if (!cur) return;
        const mid = String(m.id), msg = (cur.view || []).find((x) => x.id === mid), b = writeBatch(db), upd = m.on ? { starred: true, exp: deleteField() } : { starred: false, exp: in3days() };
        b.update(sd(cur.id, "msgs", mid), upd);   // a file message and its pieces are starred / un-starred together
        if (msg && msg.file) for (let i = 0; i < msg.file.chunks; i++) b.update(chunkRef(cur.id, mid, i), m.on ? { exp: deleteField() } : { exp: in3days() });
        return b.commit();
      }
      case "del": {
        if (!cur) return;
        const mid = String(m.id), msg = (cur.view || []).find((x) => x.id === mid);
        await deleteDoc(sd(cur.id, "msgs", mid)); if (msg && msg.file) dropChunks(cur.id, mid, msg.file.chunks);
        return;
      }
      case "clear": if (cur && cur.owner) { await wipeMsgs(cur.id); } return;
      case "delete": {
        if (!cur || !cur.owner) return E("Only the room admin can delete the room.");
        const id = cur.id; closeRoom();
        await wipeMsgs(id); await wipe(sub(id, "banned")); await deleteDoc(sd(id, "secret", "code")).catch(() => {});
        await wipe(sub(id, "members")); await deleteDoc(rd(id));
        return onServer({ type: "deleted" });
      }
      case "setpw": {
        const pw = String(m.password || "");
        if (!cur || !cur.owner) return E("Only the room admin can change the password.");
        if (cur.room.type !== "private") return E("Only private rooms have a password.");
        if (pw.length < 8 || pw.length > 64) return E("Password must be 8 to 64 characters.");
        await setDoc(sd(cur.id, "secret", "code"), { v: pw });
        return onServer({ type: "pw-changed" });
      }
      case "members": {
        if (!cur || !cur.owner) return E("Only the room admin can see the people list.");
        const bans = await getDocs(sub(cur.id, "banned")), list = cur.members.map((p) => ({ by: p.by, name: p.name, online: false, banned: false }));
        bans.docs.forEach((d) => list.push({ by: d.id, name: d.data().name, online: false, banned: true }));
        return onServer({ type: "members", me: uid, list });
      }
      case "kick": case "unban": {
        const by = String(m.by || "").slice(0, 60);
        if (!cur || !cur.owner) return E("Only the room admin can do that.");
        if (by === uid) return E("You cannot remove yourself.");
        if (m.type === "unban") await deleteDoc(sd(cur.id, "banned", by));
        else {
          const who = (cur.members.find((p) => p.by === by) || (cur.view || []).find((x) => x.by === by && { name: x.from }) || {});
          const b = writeBatch(db); b.set(sd(cur.id, "banned", by), { name: String(who.name || who.from || "Someone").slice(0, 24) }); b.delete(sd(cur.id, "members", by)); await b.commit();
        }
        return onServer({ type: "kick-done", banned: m.type === "kick" });
      }
    }
  }
  async function selftest() {   // tries things that MUST be refused by firestore.rules and reports the result
    const R = [], id = doc(rc).id, mid = () => doc(sub(id, "msgs"));
    const t = async (name, want, fn) => { let got = "allowed"; try { await fn(); } catch (e) { got = e.code === "permission-denied" ? "denied" : "error: " + (e.code || e.message); } R.push([got === want, name, got]); };
    const good = () => ({ uid: B.uid, dev: "t", from: "T", text: "x", at: serverTimestamp(), starred: false, exp: in3days() });
    await setDoc(rd(id), { name: "selftest", type: "public", ownerUid: B.uid, created: serverTimestamp() });
    await setDoc(sd(id, "members", B.uid), { name: "T", joinedAt: serverTimestamp() });
    await t("a normal message is accepted", "allowed", () => setDoc(mid(), good()));
    await t("message pretending to be someone else", "denied", () => setDoc(mid(), { ...good(), uid: "someoneelse" }));
    await t("huge message (over 20000 characters)", "denied", () => setDoc(mid(), { ...good(), text: "x".repeat(20001) }));
    await t("message created already starred", "denied", () => setDoc(mid(), { ...good(), starred: true }));
    await t("message that would never expire", "denied", () => setDoc(mid(), { ...good(), exp: Timestamp.fromMillis(Date.now() + 30 * 864e5) }));
    await t("message with an extra hidden field", "denied", () => setDoc(mid(), { ...good(), admin: true }));
    const m1 = mid(); await setDoc(m1, good());
    await t("editing the text of a sent message", "denied", () => updateDoc(m1, { text: "changed" }));
    await t("starring without removing the expiry", "denied", () => updateDoc(m1, { starred: true }));
    await t("proper star (keep forever)", "allowed", () => updateDoc(m1, { starred: true, exp: deleteField() }));
    await t("writing another person's user record", "denied", () => setDoc(ud("someoneelse"), { rooms: [] }));
    await t("adding someone else as a member", "denied", () => setDoc(sd(id, "members", "someoneelse"), { name: "X", joinedAt: serverTimestamp() }));
    await t("renaming a room", "denied", () => updateDoc(rd(id), { name: "renamed" }));
    await t("listing hidden (invite) rooms", "denied", () => getDocs(query(rc, where("type", "==", "invite"))));
    await t("creating a room in someone else's name", "denied", () => setDoc(doc(rc), { name: "x", type: "public", ownerUid: "someoneelse", created: serverTimestamp() }));
    await t("a valid file message is accepted", "allowed", async () => { const mm = mid(); await setDoc(doc(db, "rooms", id, "msgs", mm.id, "chunks", "000"), { uid: B.uid, d: "QUJD", exp: in3days() }); await setDoc(mm, { uid: B.uid, dev: "t", from: "T", file: { name: "a.txt", size: 3, type: "text/plain", chunks: 1 }, at: serverTimestamp(), starred: false, exp: in3days() }); });
    await t("file piece written as someone else", "denied", () => setDoc(doc(db, "rooms", id, "msgs", "x1", "chunks", "000"), { uid: "someoneelse", d: "QUJD", exp: in3days() }));
    await t("file piece bigger than 600000 characters", "denied", () => setDoc(doc(db, "rooms", id, "msgs", "x2", "chunks", "000"), { uid: B.uid, d: "A".repeat(600001), exp: in3days() }));
    await t("file piece that would never expire", "denied", () => setDoc(doc(db, "rooms", id, "msgs", "x3", "chunks", "000"), { uid: B.uid, d: "QUJD", exp: Timestamp.fromMillis(Date.now() + 30 * 864e5) }));
    await t("file message claiming 99 pieces", "denied", () => setDoc(mid(), { uid: B.uid, dev: "t", from: "T", file: { name: "a", size: 3, type: "x", chunks: 99 }, at: serverTimestamp(), starred: false, exp: in3days() }));
    await t("file message over 4.5 MB", "denied", () => setDoc(mid(), { uid: B.uid, dev: "t", from: "T", file: { name: "a", size: 9000000, type: "x", chunks: 2 }, at: serverTimestamp(), starred: false, exp: in3days() }));
    await t("message with both text and a file", "denied", () => setDoc(mid(), { ...good(), file: { name: "a", size: 3, type: "x", chunks: 1 } }));
    await t("keeping a file piece forever without starring its message", "denied", () => updateDoc(doc(db, "rooms", id, "msgs", m1.id, "chunks", "000"), { exp: deleteField() }));
    await wipeMsgs(id); await wipe(sub(id, "members")); await deleteDoc(rd(id));
    return R;
  }
  return {
    stop, selftest, upload, fetchFile,
    async start(user) {
      stop(); B.uid = user.uid;
      const u = await getDoc(ud(B.uid)); B.mine = (u.exists() && u.data().rooms) || [];   // throws permission-denied if the account is not allowed
      for (const t of ["public", "private"]) B.rootUn.push(onSnapshot(query(rc, where("type", "==", t), limit(50)), (s) => { B.lists[t] = s.docs.map(toRoom); emitRooms(); }, () => {}));
      B.rootUn.push(onSnapshot(ud(B.uid), (s) => { B.mine = (s.exists() && s.data().rooms) || []; loadExtra(); }, () => {}));
    },
    async handle(m) { try { await run(m); } catch (e) { console.error(e); onServer({ type: "error", message: e.code === "permission-denied" ? "Not allowed." : "Something went wrong. Try again." }); } },
  };
}

function onServer(m) {
  switch (m.type) {
    case "hello": S.token = m.token; break;
    case "authed":
      S.authed = true;
      if (S.room && S.cred) send({ type: "join", ...S.cred, ownerKey: ls.get("owner:" + S.room.id), nick: S.nick, uid: S.uid });
      send({ type: "list" }); break;
    case "auth-error": S.authed = false; toast(m.message); if (S.signOut) S.signOut(); break;
    case "rooms": S.rooms = m.rooms; renderRooms(); break;
    case "joined": {
      S.room = m.room;
      S.me = m.me; S.by = m.by;
      if (S.pending && S.pending.password) ss.set("pw:" + m.room.id, S.pending.password);
      S.cred = { id: m.room.id, password: ss.get("pw:" + m.room.id), invite: m.room.invite || (S.pending && S.pending.invite) || ss.get("inv:" + m.room.id) };
      if (S.cred.invite) ss.set("inv:" + m.room.id, S.cred.invite);
      S.pending = null; S.msgs = m.history; showChat(); renderAll(); send({ type: "list" }); break;
    }
    case "join-error":
      S.pending = null;
      if (m.reason === "password") { ss.set("pw:" + m.id, ""); askPassword({ id: m.id, name: m.name }, m.message); }
      else { toast(m.message || "Could not join."); if (m.reason === "notfound") { S.room = null; S.cred = null; showChat(); send({ type: "list" }); } }
      break;
    case "msg":
      S.msgs.push(m.msg); appendMsg(m.msg);
      if (m.msg.uid !== (S.me || S.uid)) {
        if (m.msg.kind === "text" && S.autoCopy) copyText(m.msg.text).then((ok) => toast(ok ? `Copied from ${m.msg.from}` : `New message from ${m.msg.from}`));
        else toast(`New ${m.msg.kind === "file" ? "file" : "message"} from ${m.msg.from}`);
      }
      break;
    case "history": S.msgs = m.history; renderAll(); break;
    case "removed": {
      S.msgs = S.msgs.filter((x) => x.id !== m.id);
      const w = $("msgs").querySelector(`[data-id="${m.id}"]`); if (w) w.remove();
      updCounts(); break;
    }
    case "star": {
      const x = S.msgs.find((y) => y.id === m.id); if (x) x.starred = m.on;
      const w = $("msgs").querySelector(`[data-id="${m.id}"]`); if (w) w._paint(m.on);
      updCounts(); break;
    }
    case "expire": for (const x of S.msgs) if (x.file && m.ids.includes(x.file.id)) x.file.gone = true; renderAll(); break;
    case "presence": $("hSub").textContent = m.names.length <= 1 ? "Only you here" : m.names.join(", "); break;
    case "members": showMembers(m); break;
    case "pw-changed": toast("Room password changed."); break;
    case "kick-done": toast(m.banned ? "Person removed from the room." : "Person allowed back."); break;
    case "kicked": toast("The admin removed you from this room."); S.room = null; S.cred = null; showChat(); send({ type: "list" }); break;
    case "deleted": toast("This room was deleted by its owner."); S.room = null; S.cred = null; showChat(); send({ type: "list" }); break;
    case "error": toast(m.message); break;
  }
}

// ---------- room list ----------
function renderRooms() {
  const box = $("rooms"), q = $("q").value.trim().toLowerCase();
  box.innerHTML = "";
  const list = S.rooms.filter((r) => r.name.toLowerCase().includes(q));
  if (!list.length) {
    box.append(el("div", "empty-list", S.rooms.length ? "No rooms match your search." : "No public rooms yet. Tap + to create the first one."));
    return;
  }
  for (const r of list) {
    const row = el("div", "row" + (S.room && S.room.id === r.id ? " active" : ""));
    const av = el("div", "av", r.name[0].toUpperCase()); av.style.background = color(r.name);
    const mid = el("div", "mid"), top = el("div", "top");
    top.append(el("div", "nm", r.name), typeBadge(r.type));
    mid.append(top, el("div", "pv", r.last ? `${r.last.from}: ${r.last.text}` : "No messages yet"));
    const rt = el("div", "rt", r.last ? relTime(r.last.at) : "");
    if (r.online) rt.append(el("br"), el("span", "on", r.online + " online"));
    row.append(av, mid, rt);
    row.onclick = () => openRoom(r);
    box.append(row);
  }
}
$("q").addEventListener("input", renderRooms);
setInterval(() => { if (S.authed) send({ type: "list" }); }, 5000);

function openRoom(r) {
  if (S.room && S.room.id === r.id) { $("app").classList.add("in-chat"); return; }
  join({ id: r.id, password: ss.get("pw:" + r.id), invite: ss.get("inv:" + r.id) });
}

function join(cred) {
  S.pending = { ...cred };
  send({ type: "join", ...cred, ownerKey: ls.get("owner:" + cred.id), nick: S.nick, uid: S.uid });
}

function joinFromHash(h) {
  h = decodeURIComponent((h || "").replace(/^#/, ""));
  let m = h.match(/^r=([\w-]+)$/);
  if (m) { const id = m[1]; const known = S.rooms.find((r) => r.id === id);
    if (known && known.type === "private" && !ss.get("pw:" + id) && !ls.get("owner:" + id)) askPassword(known);
    else join({ id, password: ss.get("pw:" + id) });
    return true; }
  m = h.match(/^i=([\w-]+)\.([\w-]+)$/);
  if (m) { join({ id: m[1], invite: m[2] }); return true; }
  return false;
}

// ---------- chat view ----------
function showChat() {
  const inRoom = !!S.room;
  $("welcome").classList.toggle("hidden", inRoom);
  $("chat").classList.toggle("hidden", !inRoom);
  $("app").classList.toggle("in-chat", inRoom);
  if (inRoom) {
    $("hName").textContent = S.room.name;
    const av = $("hAv"); av.textContent = S.room.name[0].toUpperCase(); av.style.background = color(S.room.name);
    $("input").focus();
  }
  renderRooms();
}
$("back").onclick = () => $("app").classList.remove("in-chat");

function renderAll() { $("msgs").innerHTML = ""; $("msgs").append(el("div", "sys", "Only people who can enter this room can see these messages.")); S.msgs.forEach(appendMsg); updCounts(); }

const ICONS = {
  copy: '<svg viewBox="0 0 24 24"><path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>',
};
function actBtn(tag, kind, label) {
  const e = el(tag, "act"); e.innerHTML = ICONS[kind]; // static icon markup only
  e.title = label; e.setAttribute("aria-label", label); return e;
}

function updCounts() { $("nAll").textContent = S.msgs.length; $("nFiles").textContent = S.msgs.filter((m) => m.file && !m.file.gone).length; $("nStar").textContent = S.msgs.filter((m) => m.starred).length; }
document.querySelectorAll(".tab").forEach((t) => t.onclick = () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === t));
  $("msgs").classList.toggle("files", t.dataset.t === "files");
  $("msgs").classList.toggle("starred", t.dataset.t === "starred");
});

function appendMsg(m) {
  const mine = m.uid === (S.me || S.uid), f = m.file;
  const wrap = el("div", "mrow" + (f ? " isfile" : "")), tile = el("div", "tile"), body = el("div", "body");
  const title = el("div", "title"), meta = el("div", "meta"), acts = el("div", "acts");
  const who = el("b", null, mine ? "You" : m.from); if (!mine) who.style.color = color(m.from);
  meta.append(who, ` \u00b7 ${dayLabel(m.at)}, ${fmtTime(m.at)}${f ? " \u00b7 " + fmtSize(f.size) : ""}`);
  if (!f) {
    tile.innerHTML = ICONS.link; // static icon markup only
    m.text.split(/(https?:\/\/[^\s<]+)/g).forEach((p, i) => {
      if (i % 2) { const a = el("a", null, p); a.href = p; a.target = "_blank"; a.rel = "noopener noreferrer"; title.append(a); }
      else title.append(document.createTextNode(p));
    });
    const cp = actBtn("button", "copy", "Copy message"); cp.onclick = async () => toast((await copyText(m.text)) ? "Copied" : "Copy failed"); acts.append(cp);
  } else if (f.gone) {
    tile.textContent = "\u2014"; title.textContent = `${f.name} (file expired)`; title.classList.add("gone");
  } else {
    title.textContent = f.name;
    if (f.image && f.thumb) {
      const img = el("img"); img.src = f.thumb; img.alt = f.name; img.loading = "lazy"; img.onclick = () => openViewer(f); tile.append(img);
      const cp = actBtn("button", "copy", "Copy image"); cp.onclick = () => copyImage(f); acts.append(cp);
    } else {
      tile.classList.add("ext"); tile.textContent = (f.name.includes(".") ? f.name.split(".").pop() : "file").slice(0, 4);
      const cp = actBtn("button", "copy", "Copy file name"); cp.onclick = async () => toast((await copyText(f.name)) ? "File name copied" : "Copy failed"); acts.append(cp);
    }
    const dl = actBtn("button", "download", "Download file"); dl.onclick = () => downloadFile(f); acts.append(dl);
  }
  const exp = el("span"); meta.append(exp);
  const left = Math.max(1, Math.ceil((m.at + 3 * 864e5 - Date.now()) / 864e5));
  wrap.dataset.id = m.id;
  wrap._paint = (on) => { wrap.classList.toggle("star", on); exp.textContent = on ? " \u00b7 saved" : ` \u00b7 deletes in ${left}d`; };
  if (!(f && f.gone)) {
    const st = actBtn("button", "star", "Star to keep this"); st.classList.add("star");
    st.onclick = () => send({ type: "star", id: m.id, on: !wrap.classList.contains("star") });
    acts.prepend(st);
  }
  if (m.by && (m.by === S.by || (S.room && S.room.owner))) {
    const rm = actBtn("button", "del", "Delete for everyone"); rm.classList.add("del");
    rm.onclick = () => { if (confirm("Delete this message for everyone?")) send({ type: "del", id: m.id }); };
    acts.append(rm);
  }
  wrap._paint(!!m.starred);
  body.append(title, meta); wrap.append(tile, body, acts);
  $("msgs").prepend(wrap); updCounts();
}

const fileUrls = new Map();
async function urlFor(f) { if (!fileUrls.has(f.id)) fileUrls.set(f.id, URL.createObjectURL(await FB.fetchFile(f))); return fileUrls.get(f.id); }
function downloadFile(f) {
  toast("Preparing download…");
  urlFor(f).then((u) => { const a = document.createElement("a"); a.href = u; a.download = f.name; document.body.append(a); a.click(); a.remove(); }, () => toast("Could not load the file."));
}
const toPng = async (blob) => { const bmp = await createImageBitmap(blob), c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; c.getContext("2d").drawImage(bmp, 0, 0); return new Promise((r) => c.toBlob(r, "image/png")); };
async function copyImage(f) {
  try {
    let blob = await FB.fetchFile(f); if (blob.type !== "image/png") blob = await toPng(blob);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Image copied");
  } catch { toast("Could not copy the image. Opening it so you can save it."); openViewer(f); }
}
async function openViewer(f) {
  try { const u = await urlFor(f), v = $("viewer"); v.querySelector("img").src = u; const a = v.querySelector("a"); a.href = u; a.download = f.name; v.classList.remove("hidden"); }
  catch { toast("Could not load the file."); }
}
$("viewer").onclick = (e) => { if (e.target.tagName !== "A") $("viewer").classList.add("hidden"); };

// ---------- sending ----------
function sendText(t) { t = (t || "").trim(); if (!t) return; if (!S.room) return; send({ type: "msg", text: t }); }
function autosize() { const t = $("input"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 140) + "px"; }
$("sendBtn").onclick = () => { sendText($("input").value); $("input").value = ""; autosize(); $("input").focus(); };
$("input").addEventListener("input", autosize);
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !/Android|iPhone|iPad/.test(navigator.userAgent)) { e.preventDefault(); $("sendBtn").click(); }
});
$("input").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); files.forEach(uploadFile); }
});

$("attach").onclick = () => $("file").click();
$("file").onchange = () => { [...$("file").files].forEach(uploadFile); $("file").value = ""; };

$("pasteBtn").onclick = async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith("image/"));
      if (type) return uploadFile(new File([await it.getType(type)], "pasted-image." + type.split("/")[1], { type }));
    }
    sendText(await navigator.clipboard.readText());
  } catch { toast("Browser blocked clipboard access. Long-press the box and paste."); $("input").focus(); }
};

let dragDepth = 0;
const chatEl = $("chat");
chatEl.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("drop").classList.remove("hidden"); });
chatEl.addEventListener("dragover", (e) => e.preventDefault());
chatEl.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").classList.add("hidden"); } });
chatEl.addEventListener("drop", (e) => { e.preventDefault(); dragDepth = 0; $("drop").classList.add("hidden"); [...e.dataTransfer.files].forEach(uploadFile); });

async function prepFile(file) {   // photos/screenshots: make a small preview, and shrink very large ones so they fit the free limits
  const R = { blob: file, type: file.type || "application/octet-stream", name: file.name || "file", thumb: "" };
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(R.type)) return R;
  try {
    const bmp = await createImageBitmap(file);
    const draw = (max) => { const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k)); const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); return c; };
    const th = draw(240).toDataURL("image/jpeg", 0.6); if (th.length <= 30000) R.thumb = th;
    if (file.size > 1.5 * 1048576 && R.type !== "image/gif") { R.blob = await new Promise((r) => draw(2200).toBlob(r, "image/jpeg", 0.85)); R.type = "image/jpeg"; R.name = R.name.replace(/\.[^.]+$/, "") + ".jpg"; }
  } catch {}
  return R;
}
async function uploadFile(file) {
  if (!S.room) return toast("Open a room first.");
  if (!file.size) return toast(`${file.name} is empty`);
  const b = el("div", "bubble me"), info = el("div", "text", `Sending ${file.name}…`), bar = el("div", "bar2"), fill = el("i");
  bar.append(fill); b.append(info, bar); $("msgs").prepend(b);
  try {
    const p = await prepFile(file);
    if (p.blob.size > MAX_FILE) toast(`${file.name} is larger than 4 MB (free Firebase limit)`);
    else await FB.upload(p, (x) => { fill.style.width = Math.round(x * 100) + "%"; });
  } catch (e) { console.error(e); toast("Upload failed. Check your connection."); }
  b.remove();
}

// ---------- theme ----------
const metaTheme = () => document.querySelector('meta[name="theme-color"]');
const currentTheme = () => (document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");
function applyTheme(t) {
  document.documentElement.setAttribute("data-theme", t);
  metaTheme().setAttribute("content", t === "dark" ? "#12161a" : "#12161a");
  ls.set("theme", t);
}
document.addEventListener("pointerdown", (e) => { S.px = e.clientX; S.py = e.clientY; }, true);

function switchTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  const root = document.documentElement;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return applyTheme(next);
  const x = S.px ?? innerWidth / 2, y = S.py ?? innerHeight / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  if (document.startViewTransition) {
    // circular reveal that grows from where you tapped
    const t = document.startViewTransition(() => applyTheme(next));
    t.ready.then(() => root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 650, easing: "cubic-bezier(.4,0,.2,1)", pseudoElement: "::view-transition-new(root)" }
    )).catch(() => {});
  } else {
    // fallback: smooth colour fade
    root.classList.add("theme-fade"); applyTheme(next);
    setTimeout(() => root.classList.remove("theme-fade"), 450);
  }
}
$("themeBtn").onclick = switchTheme;
metaTheme().setAttribute("content", currentTheme() === "dark" ? "#12161a" : "#12161a");

// ---------- menu ----------
function menuItem(label, fn, danger) { const b = el("button", danger ? "danger" : "", label); b.onclick = () => { $("menu").classList.add("hidden"); fn(); }; return b; }
function inviteLink() { const r = S.room; return location.origin + "/#" + (r.type === "invite" ? `i=${r.id}.${r.invite || (S.cred && S.cred.invite)}` : `r=${r.id}`); }

$("menuBtn").onclick = (e) => {
  e.stopPropagation();
  const m = $("menu"); if (!m.classList.contains("hidden")) return m.classList.add("hidden");
  m.innerHTML = "";
  m.append(
    menuItem("Share invite link", async () => {
      if (S.room.type === "invite" && !(S.room.invite || (S.cred && S.cred.invite))) return toast("Only the admin can share this invite link.");
      const link = inviteLink();
      if (navigator.share) { try { await navigator.share({ title: S.room.name, text: `Join "${S.room.name}" on ClipChat`, url: link }); return; } catch {} }
      toast((await copyText(link)) ? "Invite link copied" : link);
    }),
    menuItem(`Auto-copy incoming: ${S.autoCopy ? "on" : "off"}`, () => { S.autoCopy = !S.autoCopy; ls.set("autoCopy", S.autoCopy ? "1" : "0"); toast("Auto-copy " + (S.autoCopy ? "on" : "off")); }),
    menuItem(currentTheme() === "dark" ? "Switch to light theme" : "Switch to dark theme", switchTheme),
  );
  if (S.room.owner || ls.get("owner:" + S.room.id)) {
    const key = ls.get("owner:" + S.room.id);
    if (S.room.type === "private") m.append(menuItem("Change room password", askNewPassword));
    m.append(menuItem("People in this room", () => send({ type: "members" })));
    m.append(
      menuItem("Clear all messages", () => { if (confirm("Delete every message and file in this room?")) send({ type: "clear", ownerKey: key }); }, true),
      menuItem("Delete room", () => { if (confirm("Delete this room for everyone?")) send({ type: "delete", ownerKey: key }); }, true),
    );
  }
  m.append(menuItem("Leave room", () => { send({ type: "leave" }); S.room = null; S.cred = null; showChat(); }));
  m.classList.remove("hidden");
};
document.addEventListener("click", (e) => { if (!$("menu").contains(e.target)) $("menu").classList.add("hidden"); });

$("fab").onclick = askCreate;
$("inviteBtn").onclick = askInviteLink;
$("meBtn").onclick = () => askNick();

// ---------- boot (Firebase login) ----------
$("meBtn").textContent = S.nick || "Set name";
const DBG = [];
const dbg = (t) => { if (!/[?&]debug/.test(location.search)) return; DBG.push(t); $("dbg").textContent = "build 4 | " + DBG.join(" | "); };
dbg("page script ok");
const startHash = location.hash;
const afterNick = () => {
  if (startHash) {
    const wait = setInterval(() => { if (S.authed) { clearInterval(wait); joinFromHash(startHash); history.replaceState(null, "", location.pathname); } }, 150);
  }
};
const FRIENDLY = {
  "auth/invalid-credential": "Wrong email or password.", "auth/invalid-email": "Enter a valid email address.",
  "auth/email-already-in-use": "That email already has an account. Sign in instead.", "auth/weak-password": "Password must be at least 6 characters.",
  "auth/missing-password": "Enter your password.", "auth/too-many-requests": "Too many attempts. Wait a minute and try again.",
  "auth/unauthorized-domain": "Add this address under Authentication > Settings > Authorized domains in Firebase.",
  "auth/operation-not-allowed": "Turn this sign-in method on in the Firebase console.", "auth/network-request-failed": "Network problem. Check your connection.",
};
const say = (t, bad) => { const e = $("lerr"); e.style.color = bad ? "" : "var(--muted)"; e.textContent = t; };
const showErr = (m) => { if (!$("login").classList.contains("hidden")) say("Error: " + m, true); };
addEventListener("error", (e) => showErr(e.message));
addEventListener("unhandledrejection", (e) => showErr((e.reason && (e.reason.code || e.reason.message)) || "unknown"));
const lerr = (e) => { $("lerr").style.color = ""; $("lerr").textContent = e && e.code === "auth/popup-closed-by-user" ? "" : (FRIENDLY[e && e.code] || (e && e.message) || "Something went wrong."); };

(async () => {
  if (/^YOUR_/.test(FIREBASE_CONFIG.apiKey)) { say("Add your Firebase config at the top of the script in index.html.", true); return; }
  dbg("config ok");
  const probe = (url) => { const c = new AbortController(), t = setTimeout(() => c.abort(), 6000); return fetch(url, { mode: "no-cors", signal: c.signal }).then(() => "reachable", () => "BLOCKED").finally(() => clearTimeout(t)); };
  if (/[?&]debug/.test(location.search)) Promise.all([probe("https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js"), probe("https://identitytoolkit.googleapis.com/")])
    .then(([a, b]) => dbg(`gstatic ${a}, googleapis ${b}`));
  say("Loading sign-in...");
  const slow = setTimeout(() => say("Still loading Firebase. Check your internet and turn off any VPN or ad blocker for this page.", true), 8000);
  let fb, auth;
  try {
    const base = "https://www.gstatic.com/firebasejs/11.0.2/";
    const [app, mod, fs] = await Promise.all([import(base + "firebase-app.js"), import(base + "firebase-auth.js"), import(base + "firebase-firestore.js")]);
    const fa = app.initializeApp(FIREBASE_CONFIG); fb = mod; auth = mod.getAuth(fa); FB = makeBackend(fs.getFirestore(fa), fs);
  } catch { clearTimeout(slow); say("Could not load Firebase. Check your internet connection and reload.", true); return; }
  clearTimeout(slow); say(""); dbg("Firebase loaded");
  const run = (fn) => async () => {
    say("Please wait...");
    const t = setTimeout(() => say("No reply from Firebase. Check your internet or VPN/ad blocker, then try again.", true), 12000);
    try { await fn(); } catch (e) { lerr(e); } finally { clearTimeout(t); }
  };
  const email = () => $("lEmail").value.trim(), pw = () => $("lPw").value;
  $("gBtn").onclick = run(() => fb.signInWithPopup(auth, new fb.GoogleAuthProvider()));
  $("inBtn").onclick = run(() => fb.signInWithEmailAndPassword(auth, email(), pw()));
  $("upBtn").onclick = run(async () => { if (pw().length < 8) throw { message: "Use a password of at least 8 characters." }; await fb.createUserWithEmailAndPassword(auth, email(), pw()); });
  $("forgot").onclick = run(async () => { if (!email()) throw { code: "auth/invalid-email" }; await fb.sendPasswordResetEmail(auth, email()); toast("Reset link sent. Check your inbox."); say(""); });
  [$("lEmail"), $("lPw")].forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") $("inBtn").click(); }));
  S.signOut = () => fb.signOut(auth);
  $("outBtn").onclick = S.signOut;
  dbg("buttons ready");
  let booted = false;
  fb.onAuthStateChanged(auth, (u) => {
    if (u && !u.emailVerified) {   // email/password accounts must verify their email first
      const em = u.email;
      fb.sendEmailVerification(u).catch(() => {}).finally(() => fb.signOut(auth));
      say(`Verification link sent to ${em}. Open it, then press Sign in.`, true); return;
    }
    S.user = u; $("login").classList.toggle("hidden", !!u); if (u) say("");
    if (!u) { S.authed = false; S.room = null; S.cred = null; if (S.ws) S.ws.close(); showChat(); return; }
    $("sMail").textContent = u.email || u.displayName || "Signed in";
    $("sAv").textContent = (u.displayName || u.email || "U")[0].toUpperCase();
    $("lPw").value = "";
    if (!S.ws || S.ws.readyState > 1) connect(); else sendAuth();
    if (!booted) { booted = true; if (!S.nick) askNick(afterNick); else afterNick(); }
  });
})();
