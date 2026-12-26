/**
 * One-time conversion: move photos of older gowns out of dresses/{id}.images into dresses/{id}/photos.
 * Safe to stop and run again: a gown keeps its original photos until all its copies are saved.
 */
document.addEventListener('DOMContentLoaded', () => {
  const $ = id => document.getElementById(id);
  const say = (id, text) => { $(id).textContent = text; };
  const dressesCol = () => db.collection('dresses');
  let toConvert = [];
  let busy = false;

  window.addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

  auth.onAuthStateChanged(user => {
    $('loginBox').classList.toggle('hidden', Boolean(user));
    $('steps').classList.toggle('hidden', !user);
  });

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    say('loginStatus', '⏳ جاري الدخول...');
    try {
      await auth.signInWithEmailAndPassword($('loginEmail').value.trim(), $('loginPass').value);
      say('loginStatus', '');
    } catch (err) {
      say('loginStatus', '❌ ' + err.message);
    }
  });

  // Runs one job at a time and reports a failure next to its button
  async function runJob(statusId, buttonId, job) {
    if (busy) return;
    busy = true;
    $(buttonId).disabled = true;
    try {
      await job();
    } catch (err) {
      console.error(err);
      say(statusId, '❌ وقف بسبب خطأ: ' + err.message + ' — تقدر تضغط الزر تاني.');
    }
    busy = false;
    $(buttonId).disabled = false;
  }

  // ---------- 1. backup ----------
  $('btnBackup').addEventListener('click', () => runJob('backupStatus', 'btnBackup', async () => {
    say('backupStatus', '⏳ جاري التنزيل...');
    const gowns = [];
    const pageSize = 5;
    let last = null;
    for (;;) {
      let q = dressesCol();
      if (last) q = q.startAfter(last);
      const { docs } = await q.limit(pageSize).get({ source: 'server' });
      docs.forEach(doc => gowns.push({ id: doc.id, data: doc.data() }));
      say('backupStatus', `⏳ ${gowns.length} فستان...`);
      if (docs.length < pageSize) break;
      last = docs[docs.length - 1];
    }
    if (!gowns.length) throw new Error('مفيش فساتين');

    const file = new Blob([JSON.stringify({ kind: 'once-gown-backup', savedAt: new Date().toISOString(), gowns })], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = `once-gown-backup-${new Date().toISOString().slice(0, 16).replace(':', '-')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);

    toConvert = gowns.filter(g => (g.data.images || []).length).map(g => g.id);
    const mb = (file.size / 1024 / 1024).toFixed(1);
    say('backupStatus', `✅ ${gowns.length} فستان (${mb} ميجا). محتاج تحويل: ${toConvert.length}`);
    $('backupSeen').disabled = !toConvert.length;
    if (!toConvert.length) say('convertStatus', '✅ كل الفساتين متحوّلة، مفيش حاجة تتعمل.');
  }));

  $('backupSeen').addEventListener('change', () => { $('btnConvert').disabled = !$('backupSeen').checked; });

  // ---------- 2. convert ----------
  async function convertGown(id) {
    const ref = dressesCol().doc(id);
    const doc = await ref.get({ source: 'server' });
    if (!doc.exists) return;
    const gown = doc.data();
    const images = gown.images || [];
    if (!images.length) return;

    const photos = ref.collection('photos');
    for (let i = 0; i < images.length; i++) {
      await photos.doc(gownPhotoId(i)).set({ order: i, data: images[i] });
    }
    const thumb = await makeGownThumb(images[0]);
    if (thumb) await photos.doc('thumb').set({ data: thumb });

    // Last step on purpose: the originals go only after every copy is confirmed by the server
    await ref.update({ images: [], imageCount: gownPhotoTotal(gown), hasThumb: Boolean(thumb) });
  }

  $('btnConvert').addEventListener('click', () => runJob('convertStatus', 'btnConvert', async () => {
    const all = toConvert.length;
    const failed = [];
    for (let i = 0; i < all; i++) {
      say('convertStatus', `⏳ ${i + 1} من ${all}...`);
      try {
        await convertGown(toConvert[i]);
      } catch (err) {
        console.error('Conversion failed for', toConvert[i], err);
        failed.push(toConvert[i]);
      }
    }
    toConvert = failed;
    say('convertStatus', failed.length
      ? `⚠️ اتحوّل ${all - failed.length} من ${all}. الباقي زي ما هو، اضغط الزر تاني.`
      : `✅ اتحوّل ${all} فستان. خلاص كده.`);
  }));

  // ---------- restore ----------
  $('btnRestore').addEventListener('click', () => runJob('restoreStatus', 'btnRestore', async () => {
    const file = $('restoreFile').files[0];
    if (!file) { say('restoreStatus', 'اختار الملف الأول.'); return; }
    const backup = JSON.parse(await file.text());
    if (backup.kind !== 'once-gown-backup') throw new Error('الملف ده مش نسخة احتياطية');
    const gowns = backup.gowns.filter(g => (g.data.images || []).length);
    if (!confirm(`هترجع صور ${gowns.length} فستان لمكانها القديم. تكمّل؟`)) return;

    let done = 0;
    let missing = 0;
    for (const g of gowns) {
      const ref = dressesCol().doc(g.id);
      // Only the photo fields go back, so status or price changes made since are kept
      if ((await ref.get({ source: 'server' })).exists) {
        await ref.update({ images: g.data.images, imageCount: gownPhotoTotal(g.data), hasThumb: false });
        done++;
      } else {
        missing++;
      }
      say('restoreStatus', `⏳ ${done} من ${gowns.length}...`);
    }
    say('restoreStatus', `✅ رجع ${done} فستان.` + (missing ? ` (${missing} محذوف من بعد النسخة)` : ''));
  }));
});
