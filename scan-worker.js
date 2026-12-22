// 카드 사진에서 카드번호와 유효기간만 찾는다. 사진은 이 폰 안에서만 처리하고 저장하지 않는다.
importScripts('scan-ort.js');
const SIDE = 640, H = 48, MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const CHARS = { 26: '0', 93: '1', 25: '2', 94: '3', 632: '4', 631: '5', 933: '6', 29: '7', 27: '8', 1109: '9', 487: '/', 466: '.', 28: '-', 6624: ' ' };
let finder, reader;

async function download(files) {
  const got = files.map(() => 0), total = files.reduce((s, f) => s + f[1], 0);
  return Promise.all(files.map(async ([url], i) => {
    const res = await fetch(url);
    if (!res.ok) throw Error('download');
    const parts = [], r = res.body.getReader();
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      parts.push(value); got[i] += value.length;
      postMessage({ type: 'progress', part: Math.min(1, got.reduce((a, b) => a + b) / total) });
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }));
}
async function init() {
  const [wasm, a, b] = await download([['scan-ort-wasm.wasm', 14848852], ['scan-find.onnx', 4745517], ['scan-read.onnx', 10822323]]);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = { mjs: new URL('scan-ort-wasm.mjs', location.href).href };
  finder = await ort.InferenceSession.create(a, { executionProviders: ['wasm'] });
  reader = await ort.InferenceSession.create(b, { executionProviders: ['wasm'] });
}

function tensor(ctx, w, h, mean, std) {
  const d = ctx.getImageData(0, 0, w, h).data, n = w * h, out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = (d[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}
// 글자가 있는 줄을 찾아 가운데 위치, 기울기, 크기로 돌려준다.
async function findLines(img) {
  const s = SIDE / Math.max(img.width, img.height), w = Math.round(img.width * s / 32) * 32, h = Math.round(img.height * s / 32) * 32;
  const cv = new OffscreenCanvas(w, h), ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const res = await finder.run({ [finder.inputNames[0]]: tensor(ctx, w, h, MEAN, STD) });
  const map = res[finder.outputNames[0]].data, seen = new Uint8Array(w * h), lines = [], stack = [];
  for (let p = 0; p < w * h; p++) {
    if (seen[p] || map[p] < 0.3) continue;
    const xs = [], ys = []; let sum = 0;
    stack.push(p); seen[p] = 1;
    while (stack.length) {
      const q = stack.pop(), x = q % w, y = (q - x) / w;
      xs.push(x); ys.push(y); sum += map[q];
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const r = ny * w + nx;
        if (!seen[r] && map[r] >= 0.3) { seen[r] = 1; stack.push(r); }
      }
    }
    const n = xs.length;
    if (n < 24 || sum / n < 0.5) continue;
    const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
    let xx = 0, yy = 0, xy = 0;
    for (let i = 0; i < n; i++) { const a = xs[i] - mx, b = ys[i] - my; xx += a * a; yy += b * b; xy += a * b; }
    let t = 0.5 * Math.atan2(2 * xy, xx - yy);
    if (Math.abs(t) > 0.6) t = 0;
    const c = Math.cos(t), k = Math.sin(t);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let i = 0; i < n; i++) {
      const a = xs[i] - mx, b = ys[i] - my, u = a * c + b * k, v = b * c - a * k;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const bw = u1 - u0 + 1, bh = v1 - v0 + 1, pad = 1.6 * bw * bh / (2 * (bw + bh)), uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
    const fx = img.width / w, fy = img.height / h;
    lines.push({ x: (mx + uc * c - vc * k) * fx, y: (my + uc * k + vc * c) * fy, w: (bw + 2 * pad) * fx, h: (bh + 2 * pad) * fy, t });
  }
  return lines;
}
async function readLine(img, L) {
  const w = Math.max(48, Math.min(960, Math.round(L.w / L.h * H / 8) * 8));
  const cv = new OffscreenCanvas(w, H), ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(w / L.w, H / L.h); ctx.translate(L.w / 2, L.h / 2); ctx.rotate(-L.t); ctx.drawImage(img, -L.x, -L.y);
  const res = await reader.run({ [reader.inputNames[0]]: tensor(ctx, w, H, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]) });
  const o = res[reader.outputNames[0]], [, steps, cls] = o.dims, d = o.data;
  let text = '', last = 0;
  for (let i = 0; i < steps; i++) {
    let best = 0;
    for (let j = 1, z = i * cls; j < cls; j++) if (d[z + j] > d[z + best]) best = j;
    if (best && best !== last) text += CHARS[best] || '?';
    last = best;
  }
  return text;
}

const luhn = n => [...n].reverse().reduce((s, d, i) => { d = +d; if (i % 2) { d *= 2; if (d > 9) d -= 9; } return s + d; }, 0) % 10 === 0;
const isCard = n => (/^\d{16}$/.test(n) && /^[2-69]/.test(n) || /^3[47]\d{13}$/.test(n) || /^3[068]\d{12}$/.test(n)) && !/^(\d)\1+$/.test(n) && luhn(n);
// 같은 높이의 조각을 한 줄로 모은다.
function rows(items) {
  const out = [];
  for (const it of [...items].sort((a, b) => a.y - b.y)) {
    const r = out.find(r => Math.abs(r.y - it.y) < 0.5 * Math.min(r.h, it.h));
    if (r) r.items.push(it); else out.push({ y: it.y, h: it.h, items: [it] });
  }
  for (const r of out) r.items.sort((a, b) => a.x - b.x);
  return out;
}
const digits = s => s.replace(/[\s.\-]/g, '');
function pickNumber(rs) {
  for (const r of rs) {
    const p = r.items.map(i => digits(i.text));
    for (let a = 0; a < p.length; a++) for (let b = a, s = ''; b < p.length; b++) { s += p[b]; if (isCard(s)) return s; }
  }
  // 네 자리씩 여러 줄로 나뉜 번호
  const parts = rs.flatMap(r => { const s = r.items.map(i => digits(i.text)).filter(t => /^(\d{4}|\d{8})$/.test(t)).join(''); return /^(\d{4}|\d{8})$/.test(s) ? [s] : []; });
  for (let a = 0; a < parts.length; a++) for (let b = a, s = ''; b < parts.length; b++) { s += parts[b]; if (isCard(s)) return s; }
  return null;
}
function pickExpiry(rs) {
  const now = new Date(), cur = now.getFullYear() * 12 + now.getMonth(); let best = null, at = 0;
  for (const it of rs.flatMap(r => r.items)) for (const m of it.text.matchAll(/(?<!\d)(0[1-9]|1[0-2])\s*\/\s*(?:20)?(\d\d)(?!\d)/g)) {
    const k = (2000 + +m[2]) * 12 + +m[1] - 1;
    if (k >= cur - 12 && k <= cur + 180 && k > at) { at = k; best = m[1] + '/' + m[2]; }
  }
  return best;
}
async function scan(img) {
  const items = [];
  for (const L of (await findLines(img)).sort((a, b) => b.w - a.w).slice(0, 24)) items.push({ x: L.x, y: L.y, h: L.h, text: await readLine(img, L) });
  const rs = rows(items);
  return { number: pickNumber(rs), exp: pickExpiry(rs) };
}
let ready;
onmessage = async e => {
  try {
    if (e.data.type === 'init') { await (ready ||= init().catch(x => { ready = null; throw x; })); postMessage({ type: 'ready' }); }
    else { const r = await scan(e.data.img); e.data.img.close(); postMessage({ type: 'result', id: e.data.id, ...r }); }
  } catch (err) { postMessage({ type: 'error', message: String(err) }); }
};
