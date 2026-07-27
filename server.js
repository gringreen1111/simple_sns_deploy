'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const MAX_BODY = 8 * 1024 * 1024; // 8MB (base64 이미지 포함)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };

/* ---------------------------------- DB ---------------------------------- */

let db = { posts: [] };

function loadDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!Array.isArray(db.posts)) db.posts = [];
  } catch {
    db = { posts: [] };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 임시 파일에 쓴 뒤 rename 해서 중간에 끊겨도 db.json이 깨지지 않게 한다.
// 윈도우에서는 백신·검색 인덱서가 파일을 잠깐 잡고 있어 rename이 EPERM으로 실패할 수 있어
// 몇 번 재시도하고, 그래도 안 되면 직접 덮어쓴다.
async function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text, 'utf8');

  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (err) {
      if (err.code !== 'EPERM' || attempt >= 4) {
        await fsp.writeFile(file, text, 'utf8'); // 최후 수단
        await fsp.unlink(tmp).catch(() => {});
        return;
      }
      await sleep(30 * (attempt + 1));
    }
  }
}

// 저장을 직렬화해서 동시 쓰기로 파일이 꼬이는 것을 막는다.
let saveChain = Promise.resolve();
function saveDB() {
  const snapshot = JSON.stringify(db, null, 2);
  saveChain = saveChain
    .then(() => atomicWrite(DB_FILE, snapshot))
    .catch((err) => console.error('DB 저장 실패:', err));
  return saveChain;
}

const newId = () => crypto.randomBytes(8).toString('hex');

/* -------------------------------- helpers -------------------------------- */

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function sendJSON(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('요청이 너무 큽니다 (최대 8MB)'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('잘못된 JSON 형식입니다'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function clean(value, maxLen) {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

// data:image/png;base64,.... 를 파일로 저장하고 공개 경로를 돌려준다.
async function saveDataURL(dataURL) {
  const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(dataURL || '');
  if (!m) throw Object.assign(new Error('이미지 형식이 올바르지 않습니다'), { status: 400 });

  const ext = IMAGE_EXT[m[1]];
  if (!ext) throw Object.assign(new Error('지원하지 않는 이미지 형식입니다 (png/jpg/gif/webp)'), { status: 400 });

  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) throw Object.assign(new Error('빈 이미지입니다'), { status: 400 });
  if (buf.length > 6 * 1024 * 1024) throw Object.assign(new Error('이미지가 너무 큽니다 (최대 6MB)'), { status: 413 });

  const name = newId() + ext;
  await fsp.writeFile(path.join(UPLOAD_DIR, name), buf);
  return '/uploads/' + name;
}

function serveStatic(res, baseDir, relPath) {
  // 경로 탈출(../) 차단
  const target = path.resolve(baseDir, '.' + path.posix.normalize('/' + relPath));
  if (target !== baseDir && !target.startsWith(baseDir + path.sep)) {
    return send(res, 403, 'Forbidden');
  }
  fs.readFile(target, (err, data) => {
    if (err) return send(res, 404, 'Not Found');
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    const cache = baseDir === UPLOAD_DIR ? 'public, max-age=31536000, immutable' : 'no-store';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
    res.end(data);
  });
}

/* ---------------------------------- API ---------------------------------- */

async function handleAPI(req, res, pathname) {
  const parts = pathname.split('/').filter(Boolean); // ['api', 'posts', ...]
  const [, section, postId, sub, subId] = parts;

  if (section !== 'posts') return sendJSON(res, 404, { error: '없는 API입니다' });

  // GET /api/posts — 최신순 피드
  if (req.method === 'GET' && parts.length === 2) {
    return sendJSON(res, 200, { posts: db.posts });
  }

  // POST /api/posts — 새 글
  if (req.method === 'POST' && parts.length === 2) {
    const body = await readBody(req);
    const author = clean(body.author, 20) || '익명';
    const caption = clean(body.caption, 500);
    const image = await saveDataURL(body.image);

    const post = { id: newId(), author, caption, image, likes: [], comments: [], createdAt: Date.now() };
    db.posts.unshift(post);
    await saveDB();
    return sendJSON(res, 201, { post });
  }

  const post = db.posts.find((p) => p.id === postId);
  if (!post) return sendJSON(res, 404, { error: '게시물을 찾을 수 없습니다' });

  // DELETE /api/posts/:id
  if (req.method === 'DELETE' && parts.length === 3) {
    db.posts = db.posts.filter((p) => p.id !== postId);
    await saveDB();
    fsp.unlink(path.join(UPLOAD_DIR, path.basename(post.image))).catch(() => {});
    return sendJSON(res, 200, { ok: true });
  }

  // POST /api/posts/:id/like — 좋아요 토글
  if (req.method === 'POST' && sub === 'like' && parts.length === 4) {
    const body = await readBody(req);
    const user = clean(body.user, 20) || '익명';
    const i = post.likes.indexOf(user);
    if (i === -1) post.likes.push(user);
    else post.likes.splice(i, 1);
    await saveDB();
    return sendJSON(res, 200, { likes: post.likes, liked: i === -1 });
  }

  // POST /api/posts/:id/comments — 댓글 달기
  if (req.method === 'POST' && sub === 'comments' && parts.length === 4) {
    const body = await readBody(req);
    const text = clean(body.text, 300);
    if (!text) return sendJSON(res, 400, { error: '댓글 내용을 입력해 주세요' });

    const comment = { id: newId(), author: clean(body.author, 20) || '익명', text, createdAt: Date.now() };
    post.comments.push(comment);
    await saveDB();
    return sendJSON(res, 201, { comment });
  }

  // DELETE /api/posts/:id/comments/:cid
  if (req.method === 'DELETE' && sub === 'comments' && subId) {
    const before = post.comments.length;
    post.comments = post.comments.filter((c) => c.id !== subId);
    if (post.comments.length === before) return sendJSON(res, 404, { error: '댓글을 찾을 수 없습니다' });
    await saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  return sendJSON(res, 405, { error: '허용되지 않는 메서드입니다' });
}

/* --------------------------------- server -------------------------------- */

loadDB();

const server = http.createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);

  try {
    if (pathname.startsWith('/api/')) return await handleAPI(req, res, pathname);
    if (pathname.startsWith('/uploads/')) return serveStatic(res, UPLOAD_DIR, pathname.slice('/uploads'.length));
    return serveStatic(res, PUBLIC_DIR, pathname === '/' ? '/index.html' : pathname);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    sendJSON(res, status, { error: err.message || '서버 오류' });
  }
});

server.listen(PORT, () => {
  console.log(`\n  📸 SNS 실행 중  ->  http://localhost:${PORT}\n  (종료: Ctrl+C)\n`);
});
