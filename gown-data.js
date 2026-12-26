/**
 * Once Gown - shared gown loading (keep this file identical in user/ and admin/)
 *
 * How photos are stored:
 *   dresses/{id}               text data + imageCount + hasThumb (no photos, so lists arrive fast)
 *   dresses/{id}/photos/thumb  small card photo
 *   dresses/{id}/photos/000..  full photos, 000 is the cover
 * Older gowns still keep some or all photos inside dresses/{id}.images; every helper here accepts both.
 */

const GOWN_BLANK_PHOTO = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const GOWN_FALLBACK_PHOTO = 'assets/logo.jpg';

const gownPhotoRequests = {}; // key -> Promise<string>
const gownPhotoReady = {};    // key -> string

function gownPhotoId(index) {
  return index === 'thumb' ? 'thumb' : String(index).padStart(3, '0');
}

function gownPhotoTotal(dress) {
  return Math.max(Number(dress.imageCount) || 0, (dress.images || []).length);
}

/** Photo that is already on this device's memory, or '' if it still has to be fetched. */
function gownPhotoIfReady(dress, index) {
  if (index === 'thumb' && !dress.hasThumb) index = 0;
  const inline = (dress.images || [])[index];
  return inline || gownPhotoReady[dress.id + '/' + gownPhotoId(index)] || '';
}

/**
 * Load one photo of a gown.
 * @param {Object} dress Gown data including its id
 * @param {number|'thumb'} index
 * @returns {Promise<string>}
 */
function loadGownPhoto(dress, index) {
  const ready = gownPhotoIfReady(dress, index);
  if (ready) return Promise.resolve(ready);
  if (index === 'thumb' && !dress.hasThumb) index = 0;

  const key = dress.id + '/' + gownPhotoId(index);
  if (!gownPhotoRequests[key]) {
    const ref = db.collection('dresses').doc(dress.id).collection('photos').doc(gownPhotoId(index));
    // Photos never change, so a copy in the local cache is always good enough
    gownPhotoRequests[key] = ref.get({ source: 'cache' })
      .catch(() => null)
      .then(snap => (snap && snap.exists) ? snap : ref.get())
      .then(snap => {
        if (!snap.exists) throw new Error('Photo not found: ' + key);
        gownPhotoReady[key] = snap.data().data;
        return gownPhotoReady[key];
      });
    gownPhotoRequests[key].catch(() => { delete gownPhotoRequests[key]; });
  }
  return gownPhotoRequests[key];
}

/**
 * Show a photo in an <img>, with a loading placeholder until it arrives.
 * If the same <img> is asked for another photo meanwhile, the late one is ignored.
 */
function showGownPhoto(img, dress, index) {
  const want = dress.id + '/' + index;
  img.dataset.photo = want;
  const ready = gownPhotoIfReady(dress, index);
  if (ready) {
    img.classList.remove('photo-loading');
    img.src = ready;
    return Promise.resolve(true);
  }
  // Showing the small photo while the full one loads beats an empty box
  img.src = (index === 0 && gownPhotoIfReady(dress, 'thumb')) || GOWN_BLANK_PHOTO;
  img.classList.add('photo-loading');
  const finish = src => {
    if (img.dataset.photo !== want) return false;
    img.classList.remove('photo-loading');
    img.src = src;
    return true;
  };
  if (!gownPhotoTotal(dress)) return Promise.resolve(finish(GOWN_FALLBACK_PHOTO));
  return loadGownPhoto(dress, index).then(finish, err => {
    console.warn('Gown photo unavailable:', err.message);
    finish(GOWN_FALLBACK_PHOTO);
    return false;
  });
}

/**
 * Make the small card photo from a full Base64 photo.
 * @returns {Promise<string>} Base64 JPEG, or '' when the browser cannot decode the photo
 */
function makeGownThumb(base64, maxSize = 400, quality = 0.6) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (err) {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = base64;
  });
}

/**
 * Live, paged list of gowns, newest first. A few gowns are requested first so something shows quickly,
 * then the rest of the first page. Each page has its own listener, so "show more" never re-downloads.
 *
 * @param {Object} options
 * @param {string} [options.status] Only gowns with this status
 * @param {number} options.firstSize Gowns in the first, quick request
 * @param {number} options.pageSize Gowns per page
 * @param {(gowns: Object[], state: {hasMore: boolean, loading: boolean}) => void} options.onChange
 * @param {(error: Error) => void} options.onError
 */
function createGownPager({ status, firstSize, pageSize, onChange, onError }) {
  const NO_INDEX_KEY = 'once_gown_no_index';
  let ordered = true;
  if (status) {
    try { ordered = sessionStorage.getItem(NO_INDEX_KEY) !== '1'; } catch (e) { /* ignore */ }
  }
  let pages = [];
  let pushedOut = {}; // gowns a newer one pushed off a full page: id -> { gown, unsub }
  let generation = 0;

  const toGown = doc => ({ ...doc.data(), id: doc.id });
  const sortsAfter = (a, b) => ordered
    ? String(a.createdAt || '') < String(b.createdAt || '')
    : a.id > b.id;

  function emit() {
    const byId = {};
    Object.values(pushedOut).forEach(p => { byId[p.gown.id] = p.gown; });
    pages.forEach(p => p.gowns.forEach(g => { byId[g.id] = g; }));
    const last = pages[pages.length - 1];
    onChange(
      Object.values(byId).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
      { hasMore: last.ready && last.full, loading: !last.ready }
    );
  }

  function keepPushedOut(gown) {
    if (pushedOut[gown.id]) return;
    const entry = { gown, unsub: null };
    pushedOut[gown.id] = entry;
    entry.unsub = db.collection('dresses').doc(gown.id).onSnapshot(doc => {
      if (pushedOut[gown.id] !== entry) return;
      if (!doc.exists || (status && doc.data().status !== status)) {
        delete pushedOut[gown.id];
        if (entry.unsub) entry.unsub();
      } else {
        entry.gown = toGown(doc);
      }
      emit();
    }, err => console.warn('Gown listener error:', err.message));
  }

  function openPage(after, size) {
    const page = { gowns: [], last: null, full: false, ready: false, shown: false, unsub: null };
    const myGeneration = generation;
    pages.push(page);

    let q = db.collection('dresses');
    if (status) q = q.where('status', '==', status);
    if (ordered) q = q.orderBy('createdAt', 'desc');
    if (after) q = q.startAfter(after);

    page.unsub = q.limit(size).onSnapshot({ includeMetadataChanges: true }, snap => {
      if (myGeneration !== generation) return;
      const full = snap.size >= size;
      const confirmed = full || !snap.metadata.fromCache;
      // On a slow connection the SDK first reports an empty cache; that does not mean "no gowns"
      if (!confirmed && snap.empty && !page.ready) return;
      if (page.shown && page.ready && !snap.docChanges().length) return;

      const gowns = snap.docs.map(toGown);
      if (page.ready && full) {
        const ids = new Set(gowns.map(g => g.id));
        const dropped = page.gowns.filter(g => !ids.has(g.id));
        const isLastPage = pages[pages.length - 1] === page;
        // Nothing in common with before: gowns may be missing between this page and the next, so start over
        if (!isLastPage && dropped.length === page.gowns.length) { restart(); return; }
        dropped.filter(g => sortsAfter(g, gowns[gowns.length - 1])).forEach(keepPushedOut);
      }

      const justReady = confirmed && !page.ready;
      page.gowns = gowns;
      page.last = snap.docs[snap.docs.length - 1] || null;
      page.full = full;
      page.ready = page.ready || confirmed;
      page.shown = true;
      if (justReady && full && pages.length === 1 && pageSize > size) openPage(page.last, pageSize - size);
      emit();
    }, err => {
      if (myGeneration !== generation) return;
      if (status && ordered && err.code === 'failed-precondition') {
        // Newest-first within one status needs a composite index; work unordered until it is created
        console.warn('Create the suggested Firestore index for newest-first ordering:', err.message);
        try { sessionStorage.setItem(NO_INDEX_KEY, '1'); } catch (e) { /* ignore */ }
        ordered = false;
        restart();
        return;
      }
      onError(err);
    });
  }

  function stop() {
    generation++;
    pages.forEach(p => { if (p.unsub) p.unsub(); });
    Object.values(pushedOut).forEach(p => { if (p.unsub) p.unsub(); });
    pages = [];
    pushedOut = {};
  }

  function restart() {
    stop();
    openPage(null, firstSize);
  }

  function more() {
    const last = pages[pages.length - 1];
    if (last && last.ready && last.full) {
      openPage(last.last, pageSize);
      emit();
    }
  }

  openPage(null, firstSize);
  return { more, stop };
}
