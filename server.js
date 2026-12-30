// Snapgram backend: zero dependencies, needs Node 18+. Run: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'data'), UP = path.join(__dirname, 'uploads'), PUB = path.join(__dirname, 'public');
const MAX_UPLOAD = 100 * 1024 * 1024;
fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(UP, { recursive: true });

// ---- tiny JSON database (saved atomically to data/db.json) ----
const DBF = path.join(DATA, 'db.json');
let db = { users: {}, posts: [], likes: [], comments: [], messages: [], follows: [], sessions: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DBF, 'utf8'))); } catch {}
let timer;
const save = () => { clearTimeout(timer); timer = setTimeout(() => {
  fs.writeFileSync(DBF + '.tmp', JSON.stringify(db)); fs.renameSync(DBF + '.tmp', DBF); }, 100); };

const flush = () => { clearTimeout(timer); fs.writeFileSync(DBF + '.tmp', JSON.stringify(db)); fs.renameSync(DBF + '.tmp', DBF); };
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { try { flush(); } catch {} process.exit(0); });

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon',
  ...Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m])) };

const signals = {}; // in-memory call signaling queues (not saved to disk)
const rid = () => crypto.randomBytes(8).toString('hex');
const send = (res, code, obj) => { const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), 'X-Content-Type-Options': 'nosniff' }); res.end(b); };
const readJSON = req => new Promise((ok, no) => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e6) { no(new Error('Body too large')); req.destroy(); } });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(new Error('Bad JSON')); } }); req.on('error', no); });
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const auth = req => { const t = (req.headers.authorization || '').replace('Bearer ', ''); const u = db.sessions[t]; return u && db.users[u] ? u : null; };

// Stream a raw upload body to disk (client sends the file as the request body)
function saveUpload(req, kinds) {
  return new Promise((ok, no) => {
    const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!EXT[type] || !kinds.some(k => type.startsWith(k))) return no(new Error('Unsupported file type'));
    if (+req.headers['content-length'] > MAX_UPLOAD) return no(new Error('File is over 100 MB'));
    const name = rid() + EXT[type], fp = path.join(UP, name), out = fs.createWriteStream(fp); let n = 0, dead = false;
    const fail = e => { if (dead) return; dead = true; out.destroy(); fs.unlink(fp, () => {}); no(e); };
    req.on('data', c => { n += c.length; if (n > MAX_UPLOAD) { fail(new Error('File is over 100 MB')); req.destroy(); } });
    req.on('error', fail); out.on('error', fail);
    out.on('finish', () => { if (!dead) n ? ok({ name, type }) : fail(new Error('Empty file')); });
    req.pipe(out);
  });
}
const rm = f => f && fs.unlink(path.join(UP, path.basename(f)), () => {});

function sendFile(req, res, fp) {
  fs.stat(fp, (e, st) => {
    if (e || !st.isFile()) return send(res, 404, { error: 'Not found' });
    const type = MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream';
    let s = 0, en = st.size - 1, code = 200;
    const h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': fp.startsWith(UP) ? 'public, max-age=31536000, immutable' : 'no-cache' };
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      if (m[1] === '') { s = Math.max(0, st.size - +m[2]); } else { s = +m[1]; if (m[2]) en = Math.min(+m[2], en); }
      if (s > en) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      code = 206; h['Content-Range'] = `bytes ${s}-${en}/${st.size}`;
    }
    h['Content-Length'] = en - s + 1; res.writeHead(code, h);
    fs.createReadStream(fp, { start: s, end: en }).pipe(res);
  });
}

const tries = new Map(); // crude login rate limit per IP
const limited = ip => { const n = (tries.get(ip) || 0) + 1; tries.set(ip, n); setTimeout(() => tries.set(ip, (tries.get(ip) || 1) - 1), 60000); return n > 10; };

async function api(req, res, url) {
  const m = req.method, p = url.pathname, ip = req.socket.remoteAddress;
  if (m === 'POST' && (p === '/api/signup' || p === '/api/login')) {
    if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Try again in a minute.' });
    const b = await readJSON(req), u = String(b.username || '').trim().toLowerCase(), pw = String(b.password || '');
    let user;
    if (p === '/api/signup') {
      if (!/^[a-z0-9_.]{3,24}$/.test(u)) return send(res, 400, { error: 'Username: 3-24 letters, numbers, _ or .' });
      if (pw.length < 6) return send(res, 400, { error: 'Password must be at least 6 characters.' });
      if (db.users[u]) return send(res, 409, { error: 'That username is taken.' });
      const salt = rid(); user = db.users[u] = { username: u, salt, hash: hashPw(pw, salt), bio: String(b.bio || '').slice(0, 150), avatar: null, created: Date.now() };
    } else {
      user = db.users[u];
      if (!user || !crypto.timingSafeEqual(Buffer.from(user.hash), Buffer.from(hashPw(pw, user.salt)))) return send(res, 401, { error: 'Wrong username or password.' });
    }
    const token = crypto.randomBytes(32).toString('hex'); db.sessions[token] = user.username; save();
    return send(res, 200, { token });
  }
  const me = auth(req);
  if (!me) return send(res, 401, { error: 'Please log in.' });
  let mt;
  if (m === 'POST' && p === '/api/logout') { delete db.sessions[req.headers.authorization.replace('Bearer ', '')]; save(); return send(res, 200, {}); }
  if (m === 'GET' && p === '/api/state') {
    const users = {}; for (const u of Object.values(db.users)) users[u.username] = { bio: u.bio, avatar: u.avatar };
    const posts = db.posts.slice().sort((a, b) => b.ts - a.ts).map(x => ({ ...x,
      likes: db.likes.filter(l => l.postId === x.id).length, liked: db.likes.some(l => l.postId === x.id && l.user === me),
      comments: db.comments.filter(c => c.postId === x.id).sort((a, b) => a.ts - b.ts) }));
    return send(res, 200, { me, users, posts, follows: db.follows.map(f => ({ from: f.from, to: f.to })) });
  }
  if (m === 'GET' && p === '/api/messages') { // conversation list with unread counts
    const c = {};
    for (const x of db.messages) {
      if (x.from !== me && x.to !== me) continue;
      const o = x.from === me ? x.to : x.from, e = c[o] || (c[o] = { user: o, last: null, unread: 0 });
      e.last = x; if (x.to === me && !x.read) e.unread++;
    }
    return send(res, 200, { conversations: Object.values(c).filter(e => db.users[e.user]).sort((a, b) => b.last.ts - a.last.ts) });
  }
  if ((mt = /^\/api\/messages\/([a-z0-9_.]+)$/.exec(p))) {
    const other = mt[1];
    if (!db.users[other] || other === me) return send(res, 404, { error: 'User not found' });
    if (m === 'GET') { // thread; opening it marks incoming messages as read
      const th = db.messages.filter(x => (x.from === me && x.to === other) || (x.from === other && x.to === me)); let ch = false;
      for (const x of th) if (x.to === me && !x.read) { x.read = true; ch = true; }
      if (ch) save(); return send(res, 200, { messages: th.slice(-200) });
    }
    if (m === 'POST') {
      const b = await readJSON(req), t = String(b.text || '').trim().slice(0, 1000); let pid = null;
      if (b.postId) { pid = String(b.postId); if (!db.posts.some(x => x.id === pid)) return send(res, 404, { error: 'Post not found' }); } // sharing a post
      if (!t && !pid) return send(res, 400, { error: 'Empty message' });
      db.messages.push({ id: rid(), from: me, to: other, text: t, postId: pid, ts: Date.now(), read: false }); save(); return send(res, 200, {});
    }
  }
  if (m === 'POST' && (mt = /^\/api\/signal\/([a-z0-9_.]+)$/.exec(p))) { // relay WebRTC call setup messages
    const to = mt[1]; if (!db.users[to] || to === me) return send(res, 404, { error: 'User not found' });
    const b = await readJSON(req), q = signals[to] || (signals[to] = []);
    if (q.length < 200) q.push({ from: me, type: String(b.type || '').slice(0, 20), data: b.data == null ? null : b.data, ts: Date.now() });
    return send(res, 200, {});
  }
  if (m === 'GET' && p === '/api/signal') {
    const q = (signals[me] || []).filter(x => Date.now() - x.ts < 60000); signals[me] = [];
    return send(res, 200, { signals: q });
  }
  if (m === 'POST' && (mt = /^\/api\/follow\/([a-z0-9_.]+)$/.exec(p))) { // toggle follow / unfollow
    const to = mt[1]; if (!db.users[to] || to === me) return send(res, 404, { error: 'User not found' });
    const i = db.follows.findIndex(f => f.from === me && f.to === to);
    i >= 0 ? db.follows.splice(i, 1) : db.follows.push({ from: me, to, ts: Date.now() });
    save(); return send(res, 200, { following: i < 0 });
  }
  if (m === 'PUT' && p === '/api/me') { const b = await readJSON(req); db.users[me].bio = String(b.bio || '').slice(0, 150); save(); return send(res, 200, {}); }
  if (m === 'POST' && p === '/api/me/avatar') { const f = await saveUpload(req, ['image/']); rm(db.users[me].avatar); db.users[me].avatar = f.name; save(); return send(res, 200, {}); }
  if (m === 'POST' && p === '/api/posts') {
    const f = await saveUpload(req, ['image/', 'video/']); let cap = '';
    try { cap = decodeURIComponent(req.headers['x-caption'] || '').slice(0, 500); } catch {}
    db.posts.push({ id: rid(), user: me, file: f.name, type: f.type.startsWith('video') ? 'video' : 'image', caption: cap, ts: Date.now() }); save();
    return send(res, 200, {});
  }
  if ((mt = /^\/api\/posts\/(\w+)(\/like|\/comments)?$/.exec(p))) {
    const post = db.posts.find(x => x.id === mt[1]); if (!post) return send(res, 404, { error: 'Post not found' });
    if (m === 'DELETE' && !mt[2]) {
      if (post.user !== me) return send(res, 403, { error: 'Not your post' });
      rm(post.file); db.posts = db.posts.filter(x => x !== post); db.likes = db.likes.filter(l => l.postId !== post.id); db.comments = db.comments.filter(c => c.postId !== post.id);
      save(); return send(res, 200, {});
    }
    if (m === 'POST' && mt[2] === '/like') {
      const i = db.likes.findIndex(l => l.postId === post.id && l.user === me);
      i >= 0 ? db.likes.splice(i, 1) : db.likes.push({ postId: post.id, user: me }); save(); return send(res, 200, {});
    }
    if (m === 'POST' && mt[2] === '/comments') {
      const t = String((await readJSON(req)).text || '').trim().slice(0, 300); if (!t) return send(res, 400, { error: 'Empty comment' });
      db.comments.push({ id: rid(), postId: post.id, user: me, text: t, ts: Date.now() }); save(); return send(res, 200, {});
    }
  }
  if (m === 'DELETE' && (mt = /^\/api\/comments\/(\w+)$/.exec(p))) {
    const c = db.comments.find(x => x.id === mt[1]); if (!c) return send(res, 404, { error: 'Not found' });
    if (c.user !== me) return send(res, 403, { error: 'Not your comment' });
    db.comments = db.comments.filter(x => x !== c); save(); return send(res, 200, {});
  }
  send(res, 404, { error: 'Not found' });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/uploads/')) return sendFile(req, res, path.join(UP, path.basename(url.pathname)));
    const fp = path.normalize(path.join(PUB, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!fp.startsWith(PUB)) return send(res, 403, { error: 'Forbidden' });
    sendFile(req, res, fp);
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 400, { error: e.message || 'Bad request' }); }
}).listen(PORT, () => console.log(`Snapgram running at http://localhost:${PORT}`));
