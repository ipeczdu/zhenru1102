// L5 客人数据库归档：存在本机浏览器 IndexedDB，不上传。
const DB = 'brow-archive', STORE = 'records';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const listRecords = async () => (await tx('readonly', (s) => s.getAll())) || [];
export const getRecord = (id) => tx('readonly', (s) => s.get(id));
export const putRecord = (rec) => tx('readwrite', (s) => s.put(rec));
export const deleteRecord = (id) => tx('readwrite', (s) => s.delete(id));

export const DEFECTS = ['高低眉', '缺尾', '红蓝底', '疤痕', '眉骨不对称', '挑肌代偿', '稀疏', '毛流杂乱'];
export const LEVELS = ['', '轻', '中', '重'];

export function nextRefill(rec) {
  const last = rec.versions?.length ? rec.versions[rec.versions.length - 1].date : rec.createdAt;
  const d = new Date(last); d.setDate(d.getDate() + (Number(rec.refillDays) || 30));
  return d;
}

// 备份：图片转成 dataURL 写进 JSON，方便换手机
const blobToURL = (b) => new Promise((res) => { if (!b) return res(null); const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
const urlToBlob = async (u) => (u ? (await fetch(u)).blob() : null);
export async function exportAll() {
  const recs = await listRecords();
  for (const r of recs) {
    r.photo = await blobToURL(r.photo);
    for (const v of r.versions) { v.designImg = await blobToURL(v.designImg); v.compareImg = await blobToURL(v.compareImg); }
  }
  return new Blob([JSON.stringify({ app: 'brow-design', version: 1, records: recs })], { type: 'application/json' });
}
export async function importAll(file) {
  const data = JSON.parse(await file.text());
  let n = 0;
  for (const r of data.records || []) {
    r.photo = await urlToBlob(r.photo);
    for (const v of r.versions) { v.designImg = await urlToBlob(v.designImg); v.compareImg = await urlToBlob(v.compareImg); }
    await putRecord(r); n++;
  }
  return n;
}
