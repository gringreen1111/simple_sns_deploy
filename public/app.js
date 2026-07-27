'use strict';

const $ = (sel) => document.querySelector(sel);

const els = {
  feed: $('#feed'),
  empty: $('#empty'),
  file: $('#file'),
  drop: $('#drop'),
  hint: $('#dropHint'),
  preview: $('#preview'),
  caption: $('#caption'),
  postBtn: $('#postBtn'),
  clearBtn: $('#clearBtn'),
  nickBtn: $('#nickBtn'),
  toast: $('#toast'),
};

let imageDataURL = null;
let me = localStorage.getItem('nickname') || '';

/* -------------------------------- 유틸 -------------------------------- */

let toastTimer;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2200);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '요청에 실패했습니다');
  return data;
}

function timeAgo(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 604800) return `${Math.floor(s / 86400)}일 전`;
  return new Date(ts).toLocaleDateString('ko-KR');
}

// 닉네임에서 항상 같은 색을 만들어 아바타에 쓴다.
function avatarColor(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) % 360;
  return `hsl(${hash} 62% 52%)`;
}

/* ------------------------------- 닉네임 ------------------------------- */

function setNick(name) {
  me = name.trim().slice(0, 20) || '익명';
  localStorage.setItem('nickname', me);
  els.nickBtn.textContent = `👤 ${me}`;
}

function askNick(force) {
  const input = prompt('사용할 닉네임을 입력하세요', me || '');
  if (input === null) {
    if (force) setNick('익명');
    return;
  }
  setNick(input);
}

els.nickBtn.addEventListener('click', () => askNick(false));

/* -------------------------------- 업로드 ------------------------------- */

// 큰 사진은 브라우저에서 미리 줄여 업로드 용량을 낮춘다.
function resize(file, max = 1280) {
  return new Promise((resolve, reject) => {
    if (file.type === 'image/gif') {
      const reader = new FileReader(); // GIF는 애니메이션 유지를 위해 그대로
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('파일을 읽지 못했습니다'));
      reader.readAsDataURL(file);
      return;
    }

    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지를 읽지 못했습니다')); };
    img.src = url;
  });
}

async function pickImage(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) return toast('이미지 파일만 올릴 수 있어요');
  if (file.size > 20 * 1024 * 1024) return toast('20MB 이하 이미지만 가능합니다');

  try {
    imageDataURL = await resize(file);
    els.preview.src = imageDataURL;
    els.preview.hidden = false;
    els.hint.hidden = true;
    els.clearBtn.hidden = false;
    els.postBtn.disabled = false;
  } catch (err) {
    toast(err.message);
  }
}

function resetComposer() {
  imageDataURL = null;
  els.file.value = '';
  els.preview.hidden = true;
  els.preview.removeAttribute('src');
  els.hint.hidden = false;
  els.caption.value = '';
  els.clearBtn.hidden = true;
  els.postBtn.disabled = true;
}

els.file.addEventListener('change', (e) => pickImage(e.target.files[0]));
els.clearBtn.addEventListener('click', resetComposer);

['dragenter', 'dragover'].forEach((ev) =>
  els.drop.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.add('over'); })
);
['dragleave', 'drop'].forEach((ev) =>
  els.drop.addEventListener(ev, () => els.drop.classList.remove('over'))
);
els.drop.addEventListener('drop', (e) => {
  e.preventDefault();
  pickImage(e.dataTransfer.files[0]);
});

els.postBtn.addEventListener('click', async () => {
  if (!imageDataURL) return;
  els.postBtn.disabled = true;
  els.postBtn.textContent = '올리는 중...';
  try {
    await api('/api/posts', {
      method: 'POST',
      body: JSON.stringify({ author: me, caption: els.caption.value, image: imageDataURL }),
    });
    resetComposer();
    await render();
    toast('게시물이 올라갔어요! 🎉');
  } catch (err) {
    toast(err.message);
    els.postBtn.disabled = false;
  } finally {
    els.postBtn.textContent = '게시하기';
  }
});

/* -------------------------------- 렌더링 ------------------------------- */

function avatarEl(name) {
  const el = document.createElement('div');
  el.className = 'avatar';
  el.style.background = avatarColor(name);
  el.textContent = [...name][0]?.toUpperCase() || '?';
  return el;
}

function commentEl(post, c) {
  const row = document.createElement('div');
  row.className = 'comment';

  const author = document.createElement('b');
  author.textContent = c.author;

  const text = document.createElement('span');
  text.textContent = c.text;

  row.append(author, text);

  if (c.author === me) {
    const del = document.createElement('button');
    del.className = 'icon-btn del';
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', async () => {
      try {
        await api(`/api/posts/${post.id}/comments/${c.id}`, { method: 'DELETE' });
        post.comments = post.comments.filter((x) => x.id !== c.id);
        row.remove();
      } catch (err) {
        toast(err.message);
      }
    });
    row.append(del);
  }
  return row;
}

function postEl(post) {
  const card = document.createElement('article');
  card.className = 'card';

  /* 헤더 */
  const head = document.createElement('div');
  head.className = 'post-head';
  const meta = document.createElement('div');
  const name = document.createElement('b');
  name.textContent = post.author;
  const time = document.createElement('time');
  time.textContent = timeAgo(post.createdAt);
  meta.append(name, document.createElement('br'), time);
  head.append(avatarEl(post.author), meta);

  if (post.author === me) {
    const del = document.createElement('button');
    del.className = 'icon-btn spacer';
    del.type = 'button';
    del.textContent = '🗑';
    del.title = '게시물 삭제';
    del.addEventListener('click', async () => {
      if (!confirm('이 게시물을 삭제할까요?')) return;
      try {
        await api(`/api/posts/${post.id}`, { method: 'DELETE' });
        card.remove();
        if (!els.feed.children.length) els.empty.hidden = false;
        toast('삭제했어요');
      } catch (err) {
        toast(err.message);
      }
    });
    head.append(del);
  }

  /* 사진 */
  const img = document.createElement('img');
  img.className = 'post-img';
  img.src = post.image;
  img.alt = post.caption || `${post.author}의 사진`;
  img.loading = 'lazy';

  /* 좋아요 */
  const actions = document.createElement('div');
  actions.className = 'actions';
  const likeBtn = document.createElement('button');
  likeBtn.className = 'like';
  likeBtn.type = 'button';
  const count = document.createElement('span');
  count.className = 'like-count';

  const paintLike = () => {
    likeBtn.textContent = post.likes.includes(me) ? '❤️' : '🤍';
    count.textContent = post.likes.length ? `좋아요 ${post.likes.length}개` : '';
  };
  paintLike();

  likeBtn.addEventListener('click', async () => {
    try {
      const { likes } = await api(`/api/posts/${post.id}/like`, {
        method: 'POST',
        body: JSON.stringify({ user: me }),
      });
      post.likes = likes;
      paintLike();
    } catch (err) {
      toast(err.message);
    }
  });
  actions.append(likeBtn, count);

  /* 문구 */
  const caption = document.createElement('div');
  caption.className = 'caption';
  if (post.caption) {
    const b = document.createElement('b');
    b.textContent = post.author;
    caption.append(b, document.createTextNode(post.caption));
  }

  /* 댓글 목록 */
  const list = document.createElement('div');
  list.className = 'comments';
  const paintComments = () => {
    list.replaceChildren();
    if (!post.comments.length) {
      const none = document.createElement('div');
      none.className = 'no-comment';
      none.textContent = '첫 댓글을 남겨보세요';
      list.append(none);
    } else {
      post.comments.forEach((c) => list.append(commentEl(post, c)));
    }
  };
  paintComments();

  /* 댓글 입력 */
  const form = document.createElement('form');
  form.className = 'comment-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 300;
  input.placeholder = '댓글 달기...';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = '게시';
  submit.disabled = true;

  input.addEventListener('input', () => (submit.disabled = !input.value.trim()));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    submit.disabled = true;
    try {
      const { comment } = await api(`/api/posts/${post.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ author: me, text }),
      });
      post.comments.push(comment);
      input.value = '';
      paintComments();
    } catch (err) {
      toast(err.message);
      submit.disabled = false;
    }
  });

  form.append(input, submit);
  card.append(head, img, actions, caption, list, form);
  return card;
}

async function render() {
  try {
    const { posts } = await api('/api/posts');
    els.feed.replaceChildren(...posts.map(postEl));
    els.empty.hidden = posts.length > 0;
  } catch (err) {
    toast(err.message);
  }
}

/* --------------------------------- 시작 -------------------------------- */

if (me) setNick(me);
else askNick(true);

render();
