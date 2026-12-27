/**
 * Once Gown Admin - Application Controller
 * Handles Admin Authentication, Real-Time Firestore Syncing, Multi-field Search,
 * Status Updates, Deletion, Bilingual Copywriting (i18n), and Comprehensive Modal Details.
 */

document.addEventListener('DOMContentLoaded', () => {

  // Must match isAdmin() in firestore.rules
  const ADMIN_EMAIL = 'admin@oncegown.com';

  // App State
  let allDresses = [];
  let publicDresses = [];
  let privateById = {};
  let allOrders = [];
  const PAGE_SIZE = 10;
  const FIRST_SIZE = 3;
  let dressPager = null;
  let hasMoreDresses = false;
  let dressesLoading = true;
  let serverCounts = null;
  let orderFilter = 'all';
  let currentFilter = 'all';
  let searchQuery = '';
  const POLL_KEYS = ['evening', 'guest', 'engagement', 'bridal', 'gala'];
  let pollCounts = {};

  // DOM Elements
  const elLoginWrapper = document.getElementById('loginWrapper');
  const elDashboardWrapper = document.getElementById('dashboardWrapper');
  const elLoginForm = document.getElementById('adminLoginForm');
  const elEmailInput = document.getElementById('adminEmail');
  const elPassInput = document.getElementById('adminPassword');
  const elLoginError = document.getElementById('loginError');
  const elBtnLogout = document.getElementById('btnLogout');
  const elAdminLangSwitchBtn = document.getElementById('adminLangSwitchBtn');

  // Stats Counters
  const elStatTotal = document.getElementById('statTotal');
  const elStatPending = document.getElementById('statPending');
  const elStatApproved = document.getElementById('statApproved');
  const elStatRejected = document.getElementById('statRejected');

  // Dress Grid & Filter Elements
  const elDressesGrid = document.getElementById('dressesGrid');
  const elSearchInput = document.getElementById('searchInput');
  const elModalOverlay = document.getElementById('modalOverlay');
  const elModalContent = document.getElementById('modalContent');
  const elBtnCloseModal = document.getElementById('btnCloseModal');

  // Setup Language Switcher
  setupLanguageSwitcher();

  // Open the dashboard only for a real Firebase session, since the database rules require one
  if (auth) {
    const unsubscribe = auth.onAuthStateChanged(user => {
      unsubscribe();
      if (user && user.email === ADMIN_EMAIL) showDashboard();
    });
  }

  // -------------------------------------------------------------
  // 1. Language Switcher Setup
  // -------------------------------------------------------------

  function setupLanguageSwitcher() {
    if (elAdminLangSwitchBtn) {
      elAdminLangSwitchBtn.addEventListener('click', (e) => {
        const option = e.target.closest('[data-lang]');
        const targetLang = option ? option.getAttribute('data-lang') : (adminI18n.lang === 'en' ? 'ar' : 'en');
        adminI18n.setLanguage(targetLang);
      });
    }

    adminI18n.setLanguage(adminI18n.lang);

    window.addEventListener('adminLanguageChanged', () => {
      renderPollResults();
      renderDressesGrid();
      renderOrders();
    });
  }

  // -------------------------------------------------------------
  // 2. Admin Authentication Handler
  // -------------------------------------------------------------

  if (elLoginForm) {
    elLoginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = (elEmailInput.value || '').trim().toLowerCase();
      const pass = (elPassInput.value || '').trim();
      elLoginError.classList.add('hidden');

      const fail = (message) => {
        elLoginError.classList.remove('hidden');
        elLoginError.textContent = message;
      };

      if (email !== ADMIN_EMAIL) return fail(adminI18n.t('admin.invalidLogin'));
      if (!auth) return fail('Firebase did not load. Check the connection and reload the page.');

      try {
        await auth.signInWithEmailAndPassword(email, pass);
        showDashboard();
      } catch (err) {
        console.warn('Firebase auth attempt note:', err.message);
        fail(`${adminI18n.t('admin.invalidLogin')} (${err.code || err.message})`);
      }
    });
  }

  if (elBtnLogout) {
    elBtnLogout.addEventListener('click', async () => {
      if (auth) await auth.signOut();
      window.location.reload();
    });
  }

  function showDashboard() {
    if (elLoginWrapper) elLoginWrapper.classList.add('hidden');
    if (elDashboardWrapper) elDashboardWrapper.classList.remove('hidden');
    startFirestoreListener();
  }

  // -------------------------------------------------------------
  // 3. Real-Time Firestore Synchronization
  // -------------------------------------------------------------

  function renderPollResults() {
    const elList = document.getElementById('pollResultsList');
    const elTotal = document.getElementById('pollResultsTotal');
    if (!elList) return;
    const total = POLL_KEYS.reduce((s, k) => s + (pollCounts[k] || 0), 0);
    elList.innerHTML = POLL_KEYS.map(k => {
      const count = pollCounts[k] || 0;
      const pct = total ? Math.round((count / total) * 100) : 0;
      return `<div class="poll-row">
        <div class="poll-row-head"><span>${adminI18n.t('poll.' + k)}</span><strong>${count} · ${pct}%</strong></div>
        <div class="poll-bar"><div class="poll-bar-fill" style="width:${pct}%"></div></div>
      </div>`;
    }).join('');
    if (elTotal) elTotal.textContent = `${total} ${adminI18n.t('poll.total')}`;
  }

  function startPollListener() {
    renderPollResults();
    db.collection('polls').doc('gownInterest').onSnapshot(snap => {
      pollCounts = snap.exists ? snap.data() : {};
      renderPollResults();
    }, err => {
      console.warn('Poll read error:', err.message);
      const elTotal = document.getElementById('pollResultsTotal');
      if (elTotal) elTotal.textContent = '⚠️ ' + err.message;
    });
  }

  function startFirestoreListener() {
    if (typeof db === 'undefined' || !db) {
      console.warn('Firestore instance not available yet.');
      return;
    }

    startPollListener();

    // Owner contact details live in an admin-only collection; merge them onto each dress
    const authReady = (typeof auth !== 'undefined' && auth)
      ? new Promise(res => { const un = auth.onAuthStateChanged(() => { un(); res(); }); })
      : Promise.resolve();

    authReady.then(() => {
      refreshServerCounts();
      db.collection('dresses_private').onSnapshot((snapshot) => {
        privateById = {};
        snapshot.forEach(doc => { privateById[doc.id] = doc.data(); });
        mergeDresses();
      }, (error) => {
        console.warn('Private owner data unavailable (sign in with Firebase Auth):', error.message);
      });

      db.collection('orders').onSnapshot((snapshot) => {
        allOrders = [];
        snapshot.forEach(doc => allOrders.push({ id: doc.id, ...doc.data() }));
        allOrders.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        renderOrders();
      }, (error) => {
        console.warn('Orders unavailable (sign in with Firebase Auth):', error.message);
        if (elOrdersGrid) elOrdersGrid.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1; padding: 30px;">⚠️ ' + error.message + '</div>';
      });
    });

    startDressesListener();
  }

  // Dresses load a page at a time: a few first, then the rest of the page (see gown-data.js)
  function startDressesListener() {
    if (dressPager) dressPager.stop();
    publicDresses = [];
    hasMoreDresses = false;
    dressesLoading = true;
    dressPager = createGownPager({
      status: currentFilter === 'all' ? '' : currentFilter,
      firstSize: FIRST_SIZE,
      pageSize: PAGE_SIZE,
      onChange: (list, state) => {
        publicDresses = list;
        hasMoreDresses = state.hasMore;
        dressesLoading = state.loading;
        mergeDresses();
        refreshServerCounts();
      },
      onError: (error) => {
        console.error('❌ Error listening to Firestore collection:', error);
        dressesLoading = false;
        mergeDresses();
      }
    });
  }

  // Totals for the stat cards are counted on the server, not from the loaded page.
  // The compat SDK has no count(), so this calls the REST endpoint as the signed-in admin.
  async function countDresses(status) {
    const structuredQuery = { from: [{ collectionId: 'dresses' }] };
    if (status) structuredQuery.where = { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: status } } };
    const token = await auth.currentUser.getIdToken();
    const res = await fetch(`https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents:runAggregationQuery`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredAggregationQuery: { structuredQuery, aggregations: [{ alias: 'n', count: {} }] } })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Number((await res.json())[0].result.aggregateFields.n.integerValue);
  }

  let countsTimer = null;
  function refreshServerCounts() {
    if (countsTimer) return;
    countsTimer = setTimeout(async () => {
      countsTimer = null;
      if (!auth || !auth.currentUser) return;
      try {
        const [total, approved, rejected] = await Promise.all([countDresses(), countDresses('approved'), countDresses('rejected')]);
        serverCounts = { total, approved, rejected, pending: Math.max(0, total - approved - rejected) };
      } catch (e) {
        console.warn('Server counts unavailable:', e.message);
        serverCounts = null;
      }
      updateStats();
    }, 300);
  }

  // Coalesce back-to-back snapshots (dresses + dresses_private) into a single re-render
  let mergeTimer = null;
  function mergeDresses() {
    if (mergeTimer) return;
    mergeTimer = setTimeout(() => {
      mergeTimer = null;
      allDresses = publicDresses.map(d => ({ ...d, ...(privateById[d.id] || {}) }));
      console.log(`✨ [Once Gown Admin] Synced ${allDresses.length} dresses from Firestore.`);
      updateStats();
      renderDressesGrid();
    }, 80);
  }

  // -------------------------------------------------------------
  // 4. Stats & Filter Calculation
  // -------------------------------------------------------------

  function updateStats() {
    const total = allDresses.length;
    const pending = allDresses.filter(d => (d.status || 'pending_review') === 'pending_review').length;
    const approved = allDresses.filter(d => d.status === 'approved').length;
    const rejected = allDresses.filter(d => d.status === 'rejected').length;

    const c = serverCounts || { total, pending, approved, rejected };
    if (elStatTotal) elStatTotal.textContent = c.total;
    if (elStatPending) elStatPending.textContent = c.pending;
    if (elStatApproved) elStatApproved.textContent = c.approved;
    if (elStatRejected) elStatRejected.textContent = c.rejected;
  }

  // Setup Filter Chips & Search
  document.querySelectorAll('.filter-chip[data-filter]').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.filter-chip[data-filter]').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      currentFilter = chip.dataset.filter;
      if (typeof db !== 'undefined' && db) startDressesListener();
      mergeDresses();
    });
  });

  if (elSearchInput) {
    elSearchInput.addEventListener('input', (e) => {
      searchQuery = (e.target.value || '').trim().toLowerCase();
      renderDressesGrid();
    });
  }

  // -------------------------------------------------------------
  // 5. Render Submissions Grid Cards
  // -------------------------------------------------------------

  function dressesLoadingHtml() {
    return `<div style="grid-column: 1 / -1; text-align: center; padding: 24px; color: var(--text-secondary);">⏳ ${adminI18n.lang === 'ar' ? 'جاري تحميل الفساتين...' : 'Loading gowns...'}</div>`;
  }

  function renderDressesGrid() {
    let filtered = [...allDresses];

    // Filter by Status
    if (currentFilter !== 'all') {
      filtered = filtered.filter(d => (d.status || 'pending_review') === currentFilter);
    }

    // Comprehensive Multi-Field Search Query
    if (searchQuery) {
      filtered = filtered.filter(d => {
        const ownerName = (d.ownerName || '').toLowerCase();
        const phone = (d.phone || '').toLowerCase();
        const gov = (d.governorate || '').toLowerCase();
        const city = (d.city || '').toLowerCase();
        const brand = (d.brand || '').toLowerCase();
        const color = (d.color || '').toLowerCase();
        const size = (d.size || '').toLowerCase();
        const tailor = (d.tailorName || '').toLowerCase();
        const notes = (d.notes || '').toLowerCase();

        return ownerName.includes(searchQuery) ||
               phone.includes(searchQuery) ||
               gov.includes(searchQuery) ||
               city.includes(searchQuery) ||
               brand.includes(searchQuery) ||
               color.includes(searchQuery) ||
               size.includes(searchQuery) ||
               tailor.includes(searchQuery) ||
               notes.includes(searchQuery);
      });
    }

    if (!elDressesGrid) return;
    elDressesGrid.innerHTML = '';

    if (dressesLoading && filtered.length === 0) {
      elDressesGrid.innerHTML = dressesLoadingHtml();
      return;
    }

    if (filtered.length === 0 && !hasMoreDresses) {
      elDressesGrid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 48px; color: var(--text-secondary); background: var(--surface-card); border-radius: var(--radius-luxury); border: 1px solid var(--border-color);">
          ${adminI18n.t('toolbar.noResults')}
        </div>
      `;
      return;
    }

    filtered.forEach(dress => {
      const formattedPhone = (dress.phone || '').replace(/\D/g, '');
      const waNumber = formattedPhone.startsWith('0') ? '20' + formattedPhone.substring(1) : formattedPhone;

      const status = dress.status || 'pending_review';
      let statusText = adminI18n.t('status.pending');
      let badgeClass = 'badge-pending';
      let cardStatusBoxClass = 'card-status-pending';

      if (status === 'approved') {
        statusText = adminI18n.t('status.approved');
        badgeClass = 'badge-approved';
        cardStatusBoxClass = 'card-status-approved';
      } else if (status === 'rejected') {
        statusText = adminI18n.t('status.rejected');
        badgeClass = 'badge-rejected';
        cardStatusBoxClass = 'card-status-rejected';
      }

      const listingTypeStr = dress.listingType || (adminI18n.lang === 'ar' ? 'للإيجار والبيع' : 'Rent & Sale');

      const card = document.createElement('div');
      card.className = 'dress-card';
      card.innerHTML = `
        <div class="dress-cover-frame">
          <img class="dress-cover-img" alt="صورة الفستان" decoding="async" />
          <span class="status-badge ${badgeClass}">${statusText}</span>
          <span class="listing-type-badge">${listingTypeStr}</span>
          ${(dress.availability && dress.availability !== 'available') ? `<span class="avail-badge">${adminI18n.t('avail.' + dress.availability)}</span>` : ''}
          ${gownPhotoTotal(dress) > 1 ? `<span class="photo-count-badge">📷 ${gownPhotoTotal(dress)}</span>` : ''}
        </div>

        <div class="dress-body">
          <div class="dress-title">${dress.brand ? dress.brand : (adminI18n.lang === 'ar' ? 'فستان فاخر' : 'Luxury Gown')} ${dress.color ? `• ${dress.color}` : ''}</div>
          
          <div class="owner-meta">
            <span>${adminI18n.t('card.owner')} <strong>${dress.ownerName || '-'}</strong></span>
            <a href="https://wa.me/${waNumber}?text=${encodeURIComponent(adminI18n.lang === 'ar' ? 'مرحباً، أهلاً بكِ في Once Gown. بخصوص طلب إدراج فستانكِ...' : 'Hello! Regarding your Once Gown submission...')}" target="_blank" class="whatsapp-link">
              📱 ${adminI18n.t('card.whatsapp')}
            </a>
          </div>

          <div class="owner-meta" style="font-size: 0.8rem;">
            <span>${adminI18n.t('card.governorate')} ${dress.governorate || '-'}</span>
            <span>${adminI18n.t('card.size')} ${dress.size || '-'}</span>
          </div>

          <div class="price-tag">
            ${dress.rentPrice ? `${dress.rentPrice.toLocaleString()} ${adminI18n.t('modal.currency')} (${adminI18n.lang === 'ar' ? 'إيجار' : 'Rent'})` : ''} 
            ${dress.sellPrice ? `${dress.sellPrice.toLocaleString()} ${adminI18n.t('modal.currency')} (${adminI18n.lang === 'ar' ? 'بيع' : 'Sale'})` : (!dress.rentPrice ? (adminI18n.lang === 'ar' ? 'السعر غير محدد' : 'Price not set') : '')}
          </div>

          <!-- Bottom Card Status Banner & Rejection Reason Notice -->
          <div class="card-status-box ${cardStatusBoxClass}">
            <div style="display: flex; align-items: center; justify-content: space-between; font-weight: 700;">
              <span>${adminI18n.t('card.currentStatus')}</span>
              <span>${statusText}</span>
            </div>
            ${(status === 'rejected' && dress.rejectionReason) ? `
              <div class="card-rejection-reason-text">
                <strong>❌ ${adminI18n.t('modal.rejectionReasonLabel')}</strong> ${dress.rejectionReason}
              </div>
            ` : ''}
          </div>

          <div class="dress-footer-actions">
            <button type="button" class="btn-sm btn-view btn-details" data-id="${dress.id}">${adminI18n.t('card.detailsBtn')}</button>
            <button type="button" class="btn-sm btn-approve btn-change-status ${status === 'approved' ? 'active-status' : ''}" data-id="${dress.id}" data-status="approved">
              ${status === 'approved' ? '✓ ' : ''}${adminI18n.t('card.approveBtn')}
            </button>
            <button type="button" class="btn-sm btn-reject btn-change-status ${status === 'rejected' ? 'active-status' : ''}" data-id="${dress.id}" data-status="rejected">
              ${status === 'rejected' ? '✓ ' : ''}${adminI18n.t('card.rejectBtn')}
            </button>
          </div>
        </div>
      `;
      const coverEl = card.querySelector('.dress-cover-frame');
      showGownPhoto(card.querySelector('.dress-cover-img'), dress, 'thumb');
      if (gownPhotoTotal(dress)) {
        coverEl.style.cursor = 'zoom-in';
        coverEl.addEventListener('click', (e) => { e.stopPropagation(); openLightbox(dress, 0); });
      }

      elDressesGrid.appendChild(card);
    });

    if (dressesLoading) elDressesGrid.insertAdjacentHTML('beforeend', dressesLoadingHtml());

    if (hasMoreDresses) {
      const more = document.createElement('div');
      more.style.cssText = 'grid-column: 1 / -1; text-align: center; padding: 10px;';
      more.innerHTML = `<button type="button" class="btn-sm" id="btnShowMore" style="padding: 12px 28px; font-size: 0.9rem;">${adminI18n.lang === 'ar' ? 'عرض المزيد' : 'Show more'}</button>`;
      elDressesGrid.appendChild(more);
      more.querySelector('#btnShowMore').addEventListener('click', (e) => {
        e.target.disabled = true;
        dressPager.more();
      });
    }

    // Attach Action Event Listeners
    elDressesGrid.querySelectorAll('.btn-change-status').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        updateDressStatus(btn.dataset.id, btn.dataset.status);
      });
    });

    elDressesGrid.querySelectorAll('.btn-details').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDressModal(btn.dataset.id);
      });
    });
  }

  // -------------------------------------------------------------
  // 6. Detailed Inspection Modal Renderer
  // -------------------------------------------------------------

  // -------------------------------------------------------------
  // 6. Detailed Inspection Modal & Rejection Prompt System
  // -------------------------------------------------------------

  let pendingRejectionId = null;

  const elRejectionModalOverlay = document.getElementById('rejectionModalOverlay');
  const elRejectionReasonInput = document.getElementById('rejectionReasonInput');
  const elBtnConfirmRejectionSubmit = document.getElementById('btnConfirmRejectionSubmit');
  const elBtnCloseRejectionModal = document.getElementById('btnCloseRejectionModal');

  async function updateDressStatus(id, newStatus, customReason = null) {
    if (typeof db === 'undefined' || !db) return;

    if (newStatus === 'rejected' && customReason === null) {
      // Open rejection reason prompt modal
      pendingRejectionId = id;
      if (elRejectionReasonInput) elRejectionReasonInput.value = '';
      if (elRejectionModalOverlay) elRejectionModalOverlay.classList.add('active');
      return;
    }

    try {
      const updateData = {
        status: newStatus,
        reviewedAt: new Date().toISOString(),
        approvedBy: 'Admin'
      };

      if (newStatus === 'rejected') {
        updateData.rejectionReason = (customReason || '').trim();
      } else if (newStatus === 'approved') {
        updateData.rejectionReason = '';
      }

      await db.collection('dresses').doc(id).update(updateData);
      console.log(`✨ Updated dress ${id} status to ${newStatus}`);
    } catch (err) {
      alert((adminI18n.lang === 'ar' ? 'حدث خطأ أثناء تحديث الحالة: ' : 'Error updating status: ') + err.message);
    }
  }

  if (elBtnConfirmRejectionSubmit) {
    elBtnConfirmRejectionSubmit.addEventListener('click', async () => {
      if (!pendingRejectionId) return;
      const reasonText = elRejectionReasonInput ? elRejectionReasonInput.value : '';
      const idToUpdate = pendingRejectionId;
      pendingRejectionId = null;
      if (elRejectionModalOverlay) elRejectionModalOverlay.classList.remove('active');
      await updateDressStatus(idToUpdate, 'rejected', reasonText);
      if (elModalOverlay) elModalOverlay.classList.remove('active');
    });
  }

  if (elBtnCloseRejectionModal) {
    elBtnCloseRejectionModal.addEventListener('click', () => {
      pendingRejectionId = null;
      if (elRejectionModalOverlay) elRejectionModalOverlay.classList.remove('active');
    });
  }

  if (elRejectionModalOverlay) {
    elRejectionModalOverlay.addEventListener('click', (e) => {
      if (e.target === elRejectionModalOverlay) {
        pendingRejectionId = null;
        elRejectionModalOverlay.classList.remove('active');
      }
    });
  }

  function openDressModal(id) {
    const dress = allDresses.find(d => d.id === id);
    if (!dress || !elModalContent) return;

    const total = gownPhotoTotal(dress);
    const formattedPhone = (dress.phone || '').replace(/\D/g, '');
    const waNumber = formattedPhone.startsWith('0') ? '20' + formattedPhone.substring(1) : formattedPhone;

    const isAr = adminI18n.lang === 'ar';

    elModalContent.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; border-bottom: 1px solid var(--border-color); padding-bottom: 14px;">
        <h2 style="font-size: 1.35rem; font-weight: 700; color: var(--rose-deep);" class="brand-title">
          ${adminI18n.t('modal.title')} ${dress.brand ? `- ${dress.brand}` : ''}
        </h2>
      </div>

      <!-- Image Scroller Gallery -->
      ${total > 0 ? `
        <div class="gallery-scroller">
          ${Array.from({ length: total }, (_, idx) => `
            <img class="gallery-thumb" alt="صورة ${idx + 1}" data-idx="${idx}" />
          `).join('')}
        </div>
      ` : ''}

      <!-- Rejection Reason Notice if Rejected -->
      ${(dress.status === 'rejected' && dress.rejectionReason) ? `
        <div style="background: var(--status-rejected-bg); border: 1px solid rgba(231,76,60,0.4); padding: 14px 18px; border-radius: 12px; margin-bottom: 18px; color: var(--status-rejected); font-size: 0.9rem;">
          <strong>❌ ${adminI18n.t('modal.rejectionReasonLabel')}</strong> ${dress.rejectionReason}
        </div>
      ` : ''}

      <!-- 1. Owner & Contact Section -->
      <div class="modal-section-card">
        <div class="modal-section-title">👤 ${adminI18n.t('modal.ownerSection')}</div>
        <div class="modal-info-grid">
          <div><strong>${adminI18n.t('modal.ownerName')}</strong> ${dress.ownerName || '-'}</div>
          <div>
            <strong>${adminI18n.t('modal.phone')}</strong> 
            <a href="https://wa.me/${waNumber}?text=${encodeURIComponent(isAr ? 'مرحباً، بخصوص طلب فستانكِ عبر Once Gown...' : 'Hello! Regarding your Once Gown submission...')}" target="_blank" style="color: #25D366; text-decoration: underline; font-weight: 600;">
              ${dress.phone} 📱
            </a>
          </div>
          <div><strong>${adminI18n.t('modal.secondPhone')}</strong> ${dress.secondPhone || adminI18n.t('modal.none')}</div>
          <div><strong>${adminI18n.t('modal.location')}</strong> ${dress.governorate || ''} ${dress.city ? `• ${dress.city}` : ''} ${dress.address ? `(${dress.address})` : ''}</div>
        </div>
      </div>

      <!-- 2. Specifications & Sizing Section -->
      <div class="modal-section-card">
        <div class="modal-section-title">👗 ${adminI18n.t('modal.specsSection')}</div>
        <div class="modal-info-grid">
          <div><strong>${adminI18n.t('card.listingType')}</strong> ${dress.listingType || '-'}</div>
          <div><strong>${adminI18n.t('card.brand')}</strong> ${dress.brand || adminI18n.t('modal.none')}</div>
          <div><strong>${adminI18n.t('card.color')}</strong> ${dress.color || '-'}</div>
          <div><strong>${adminI18n.t('card.size')}</strong> ${dress.size || '-'}</div>
          <div><strong>${adminI18n.t('modal.readyOrTailored')}</strong> ${dress.readyOrTailored || '-'}</div>
          <div><strong>${adminI18n.t('modal.tailorName')}</strong> ${dress.tailorName || adminI18n.t('modal.none')}</div>
          <div><strong>${adminI18n.t('modal.weightRange')}</strong> ${dress.weightRange || '-'}</div>
          <div><strong>${adminI18n.t('modal.heightRange')}</strong> ${dress.heightRange || '-'}</div>
        </div>
      </div>

      <!-- 3. Condition & Alterations Section -->
      <div class="modal-section-card">
        <div class="modal-section-title">✨ ${adminI18n.t('modal.conditionSection')}</div>
        <div class="modal-info-grid">
          <div><strong>${adminI18n.t('modal.condition')}</strong> ${dress.condition || '-'}</div>
          <div>
            <strong>${adminI18n.t('modal.defects')}</strong> 
            ${dress.hasDefects ? `<span style="color: var(--status-rejected); font-weight:600;">${isAr ? 'يوجد ملاحظات:' : 'Notes present:'} ${dress.defectDetails || ''}</span>` : `<span style="color: var(--status-approved);">${isAr ? 'بحالة ممتازة' : 'Flawless condition'}</span>`}
          </div>
          <div>
            <strong>${adminI18n.t('modal.alterations')}</strong> 
            ${dress.alterationsAllowed ? `${adminI18n.t('modal.yes')} ${dress.alterationDetails ? `(${dress.alterationDetails})` : ''}` : adminI18n.t('modal.no')}
          </div>
        </div>
      </div>

      <!-- 4. Financials Section -->
      <div class="modal-section-card" style="background: rgba(245, 230, 202, 0.25); border-color: rgba(197, 155, 39, 0.4);">
        <div class="modal-section-title" style="color: var(--gold-dark);">💎 ${adminI18n.t('modal.financialSection')}</div>
        <div class="modal-info-grid">
          <div><strong>${adminI18n.t('modal.rentPrice')}</strong> ${dress.rentPrice ? `${dress.rentPrice.toLocaleString()} ${adminI18n.t('modal.currency')}` : (isAr ? 'غير متاح للإيجار' : 'Not for rent')}</div>
          <div><strong>${adminI18n.t('modal.sellPrice')}</strong> ${dress.sellPrice ? `${dress.sellPrice.toLocaleString()} ${adminI18n.t('modal.currency')}` : (isAr ? 'غير متاح للبيع' : 'Not for sale')}</div>
        </div>
      </div>

      <!-- 5. Additional Notes -->
      <div class="modal-section-card">
        <div class="modal-section-title">📝 ${adminI18n.t('modal.notesSection')}</div>
        <p style="font-size: 0.9rem; color: var(--text-secondary); margin-top: 6px;">
          ${dress.notes ? dress.notes : adminI18n.t('modal.noNotes')}
        </p>
      </div>

      <!-- Footer Modal Decision Actions -->
      <div class="modal-section-card" style="margin-top: 18px;">
        <div class="modal-section-title">🏷️ ${adminI18n.t('avail.label')}</div>
        <select id="availabilitySelect" class="form-input">
          ${['available', 'reserved', 'rented', 'sold'].map(v => `<option value="${v}" ${(dress.availability || 'available') === v ? 'selected' : ''}>${adminI18n.t('avail.' + v)}</option>`).join('')}
        </select>
      </div>

      <div style="display: flex; gap: 10px; justify-content: flex-end; margin-top: 24px; flex-wrap: wrap;">
        <button type="button" class="btn-sm btn-view" id="btnEditDress" style="padding: 10px 20px; font-size: 0.88rem;">${adminI18n.t('edit.btn')} ✏️</button>
        <button type="button" class="btn-sm btn-approve" style="padding: 10px 20px; font-size: 0.88rem;" onclick="updateDressStatusDirect('${dress.id}', 'approved')">${adminI18n.t('card.approveBtn')} ✨</button>
        <button type="button" class="btn-sm btn-reject" style="padding: 10px 20px; font-size: 0.88rem;" onclick="updateDressStatusDirect('${dress.id}', 'rejected')">${adminI18n.t('card.rejectBtn')} ❌</button>
        <button type="button" class="btn-sm" style="padding: 10px 20px; font-size: 0.88rem; background: var(--status-rejected); color:#FFF;" onclick="deleteDressDirect('${dress.id}')">${adminI18n.t('card.deleteBtn')} 🗑️</button>
      </div>
    `;

    document.getElementById('btnEditDress').addEventListener('click', () => openDressEditor(dress.id));

    const elAvail = document.getElementById('availabilitySelect');
    if (elAvail) {
      elAvail.addEventListener('change', async () => {
        try {
          await db.collection('dresses').doc(dress.id).update({ availability: elAvail.value });
        } catch (err) {
          alert(err.message);
        }
      });
    }

    // The reviewer needs every photo, so they all start loading as soon as the details open
    elModalContent.querySelectorAll('.gallery-thumb').forEach(img => {
      const idx = Number(img.dataset.idx);
      showGownPhoto(img, dress, idx);
      img.addEventListener('click', () => openLightbox(dress, idx));
    });

    if (elModalOverlay) elModalOverlay.classList.add('active');
  }

  // -------------------------------------------------------------
  // Edit gown details (inside the same modal)
  // -------------------------------------------------------------

  // Option values must stay identical to the ones the submission form saves (user/index.html)
  const YES_NO = [[true, 'modal.yes'], [false, 'modal.no']];
  const EDIT_SECTIONS = [
    ['modal.ownerSection', [
      { key: 'ownerName', label: 'modal.ownerName' },
      { key: 'phone', label: 'modal.phone' },
      { key: 'secondPhone', label: 'modal.secondPhone' },
      { key: 'governorate', label: 'card.governorate' },
      { key: 'city', label: 'edit.city' },
      { key: 'address', label: 'edit.address' }
    ]],
    ['modal.specsSection', [
      { key: 'listingType', label: 'card.listingType', options: ['للإيجار والبيع', 'للإيجار', 'للبيع'] },
      { key: 'dressCategory', label: 'edit.category' },
      { key: 'brand', label: 'card.brand' },
      { key: 'color', label: 'card.color' },
      { key: 'size', label: 'card.size', options: ['', 'XS (34)', 'S (36)', 'M (38)', 'L (40)', 'XL (42)', 'XXL (44)', 'تفصيل / مقاس خاص'] },
      { key: 'fabric', label: 'edit.fabric' },
      { key: 'readyOrTailored', label: 'modal.readyOrTailored', options: ['جاهز', 'تفصيل'] },
      { key: 'tailorName', label: 'modal.tailorName' },
      { key: 'weightRange', label: 'modal.weightRange' },
      { key: 'heightRange', label: 'modal.heightRange' }
    ]],
    ['modal.conditionSection', [
      { key: 'condition', label: 'modal.condition', options: ['جديد (بالتكت)', 'لبس مرة واحدة', 'لبس مرتين', 'أكثر من مرتين'] },
      { key: 'hasDefects', label: 'modal.defects', bool: true },
      { key: 'defectDetails', label: 'edit.defectDetails' },
      { key: 'alterationsAllowed', label: 'modal.alterations', bool: true },
      { key: 'alterationDetails', label: 'edit.alterationDetails' }
    ]],
    ['modal.financialSection', [
      { key: 'rentPrice', label: 'modal.rentPrice', number: true },
      { key: 'rentDuration', label: 'edit.rentDuration' },
      { key: 'deposit', label: 'edit.deposit', number: true },
      { key: 'sellPrice', label: 'modal.sellPrice', number: true }
    ]],
    ['modal.notesSection', [
      { key: 'notes', label: 'modal.notesSection', multiline: true }
    ]]
  ];
  // Kept in the admin-only collection dresses_private (see user/firebase-config.js)
  const PRIVATE_KEYS = ['ownerName', 'phone', 'secondPhone', 'address'];

  function editFieldValue(dress, f) {
    if (f.bool) return String(Boolean(dress[f.key]));
    if (f.number) return dress[f.key] ? String(dress[f.key]) : '';
    return String(dress[f.key] || '');
  }

  function editFieldHtml(dress, f) {
    const value = editFieldValue(dress, f);
    const attrs = `class="form-input" name="${f.key}"`;
    let control;
    if (f.bool || f.options) {
      let options = f.bool
        ? YES_NO.map(([v, key]) => [String(v), adminI18n.t(key)])
        : f.options.map(v => [v, v || '-']);
      // Keep a stored value that is not in the list, so saving never replaces it silently
      if (!options.some(([v]) => v === value)) options = [[value, value || '-'], ...options];
      control = `<select ${attrs}>${options.map(([v, text]) => `<option value="${escHtml(v)}" ${v === value ? 'selected' : ''}>${escHtml(text)}</option>`).join('')}</select>`;
    } else if (f.multiline) {
      control = `<textarea ${attrs} style="min-height: 90px; resize: vertical;">${escHtml(value)}</textarea>`;
    } else {
      control = `<input ${attrs} type="${f.number ? 'number' : 'text'}" ${f.number ? 'min="0"' : ''} value="${escHtml(value)}" />`;
    }
    return `<label style="display: block;"><strong>${adminI18n.t(f.label)}</strong>${control}</label>`;
  }

  function openDressEditor(id) {
    const dress = allDresses.find(d => d.id === id);
    if (!dress || !elModalContent) return;

    elModalContent.innerHTML = `
      <h2 style="font-size: 1.35rem; font-weight: 700; color: var(--rose-deep); margin-bottom: 18px;" class="brand-title">✏️ ${adminI18n.t('edit.title')}</h2>
      <form id="dressEditForm">
        ${EDIT_SECTIONS.map(([title, fields]) => `
          <div class="modal-section-card">
            <div class="modal-section-title">${adminI18n.t(title)}</div>
            <div class="modal-info-grid">${fields.map(f => editFieldHtml(dress, f)).join('')}</div>
          </div>
        `).join('')}
        <div style="display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap;">
          <button type="button" class="btn-sm" id="btnCancelEdit" style="padding: 10px 20px; font-size: 0.88rem;">${adminI18n.t('edit.cancel')}</button>
          <button type="submit" class="btn-sm btn-approve" style="padding: 10px 20px; font-size: 0.88rem;">${adminI18n.t('edit.save')} 💾</button>
        </div>
      </form>
    `;

    const form = document.getElementById('dressEditForm');
    document.getElementById('btnCancelEdit').addEventListener('click', () => openDressModal(id));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const publicChanges = {};
      const privateChanges = {};
      // Only changed fields are written, so data that failed to load is never overwritten with blanks
      EDIT_SECTIONS.forEach(([, fields]) => fields.forEach(f => {
        const raw = form.elements[f.key].value.trim();
        if (raw === editFieldValue(dress, f).trim()) return;
        const value = f.bool ? raw === 'true' : f.number ? Number(raw) || 0 : raw;
        (PRIVATE_KEYS.includes(f.key) ? privateChanges : publicChanges)[f.key] = value;
      }));

      if (!Object.keys(publicChanges).length && !Object.keys(privateChanges).length) {
        openDressModal(id);
        return;
      }

      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        const batch = db.batch();
        batch.update(db.collection('dresses').doc(id), { ...publicChanges, updatedAt: new Date().toISOString() });
        if (Object.keys(privateChanges).length) {
          batch.set(db.collection('dresses_private').doc(id), privateChanges, { merge: true });
        }
        await batch.commit();
        const current = allDresses.find(d => d.id === id);
        if (current) Object.assign(current, publicChanges, privateChanges);
        renderDressesGrid();
        // The modal may have been closed or switched to another gown while saving
        if (form.isConnected && elModalOverlay.classList.contains('active')) openDressModal(id);
      } catch (err) {
        submitBtn.disabled = false;
        const who = (auth && auth.currentUser && auth.currentUser.email) || 'NOT SIGNED IN';
        alert(`${adminI18n.t('edit.error')} ${err.message}\n\nFirebase user: ${who}\nProject: ${firebaseConfig.projectId}`);
      }
    });
  }

  window.updateDressStatusDirect = async function(id, newStatus) {
    await updateDressStatus(id, newStatus);
    if (newStatus !== 'rejected' && elModalOverlay) {
      elModalOverlay.classList.remove('active');
    }
  };

  window.deleteDressDirect = async function(id) {
    const confirmMsg = adminI18n.lang === 'ar' ? 'هل أنتِ متأكدة من حذف هذا الفستان نهائياً من قاعدة البيانات؟' : 'Are you sure you want to delete this dress submission permanently?';
    if (confirm(confirmMsg)) {
      if (typeof db !== 'undefined' && db) {
        const dress = allDresses.find(d => d.id === id);
        await db.collection('dresses').doc(id).delete();
        try { await db.collection('dresses_private').doc(id).delete(); } catch (e) { console.warn(e.message); }
        try {
          const photos = db.collection('dresses').doc(id).collection('photos');
          const ids = ['thumb', ...Array.from({ length: dress ? gownPhotoTotal(dress) : 0 }, (_, i) => gownPhotoId(i))];
          await Promise.all(ids.map(p => photos.doc(p).delete()));
        } catch (e) { console.warn(e.message); }
        if (elModalOverlay) elModalOverlay.classList.remove('active');
      }
    }
  };

  if (elBtnCloseModal) {
    elBtnCloseModal.addEventListener('click', () => {
      if (elModalOverlay) elModalOverlay.classList.remove('active');
      if (elModalContent) elModalContent.innerHTML = '';
    });
  }

  if (elModalOverlay) {
    elModalOverlay.addEventListener('click', (e) => {
      if (e.target === elModalOverlay && !document.getElementById('dressEditForm')) {
        elModalOverlay.classList.remove('active');
      }
    });
  }

  // -------------------------------------------------------------
  // 7. Orders (cash-on-delivery orders from the store)
  // -------------------------------------------------------------

  const elOrdersGrid = document.getElementById('ordersGrid');
  const elDressesView = document.getElementById('dressesView');
  const elOrdersView = document.getElementById('ordersView');
  const elTabDresses = document.getElementById('tabDresses');
  const elTabOrders = document.getElementById('tabOrders');
  const elOrdersNewBadge = document.getElementById('ordersNewBadge');
  const ORDER_STATUSES = ['new', 'confirmed', 'delivered', 'cancelled'];

  function escHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function showTab(tab) {
    const isOrders = tab === 'orders';
    if (elDressesView) elDressesView.classList.toggle('hidden', isOrders);
    if (elOrdersView) elOrdersView.classList.toggle('hidden', !isOrders);
    if (elTabDresses) elTabDresses.classList.toggle('active', !isOrders);
    if (elTabOrders) elTabOrders.classList.toggle('active', isOrders);
    if (isOrders) showOrderPhotos();
  }

  // An ordered gown may not be on a loaded page, so its document is fetched when needed
  const orderDresses = {};
  function showOrderPhotos() {
    if (!elOrdersView || elOrdersView.classList.contains('hidden')) return;
    elOrdersGrid.querySelectorAll('.order-item-img').forEach(async img => {
      const id = img.dataset.dress;
      try {
        const loaded = allDresses.find(d => d.id === id);
        if (!loaded && !orderDresses[id]) orderDresses[id] = db.collection('dresses').doc(id).get();
        const dress = loaded || await orderDresses[id].then(doc => doc.exists ? { ...doc.data(), id } : null);
        if (dress) showGownPhoto(img, dress, 'thumb');
      } catch (err) {
        delete orderDresses[id];
        console.warn('Order photo unavailable:', err.message);
      }
    });
  }
  if (elTabDresses) elTabDresses.addEventListener('click', () => showTab('dresses'));
  if (elTabOrders) elTabOrders.addEventListener('click', () => showTab('orders'));

  document.querySelectorAll('[data-ofilter]').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-ofilter]').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      orderFilter = chip.dataset.ofilter;
      renderOrders();
    });
  });


  // Keep each gown's store availability in step with its order:
  // confirmed -> reserved, delivered -> rented (rent) / sold (buy), new/cancelled -> available again
  async function syncAvailabilityForOrder(orderId, newStatus) {
    const order = allOrders.find(o => o.id === orderId);
    if (!order) return;
    const batch = db.batch();
    let writes = 0;
    (order.items || []).forEach(it => {
      let next;
      if (newStatus === 'confirmed') next = 'reserved';
      else if (newStatus === 'delivered') next = it.mode === 'rent' ? 'rented' : 'sold';
      else next = 'available';

      if (next === 'available') {
        // Don't free a gown that another active order still holds
        const heldElsewhere = allOrders.some(o => o.id !== orderId &&
          ['confirmed', 'delivered'].includes(o.status) &&
          (o.items || []).some(x => x.dressId === it.dressId));
        if (heldElsewhere) return;
      }
      batch.update(db.collection('dresses').doc(it.dressId), { availability: next });
      writes++;
    });
    if (!writes) return;
    try { await batch.commit(); } catch (err) { console.warn('Availability sync failed:', err.message); }
  }

  function renderOrders() {
    if (!elOrdersGrid) return;
    const t = k => adminI18n.t(k);
    const newCount = allOrders.filter(o => (o.status || 'new') === 'new').length;
    if (elOrdersNewBadge) {
      elOrdersNewBadge.textContent = newCount;
      elOrdersNewBadge.classList.toggle('hidden', newCount === 0);
    }

    const list = allOrders.filter(o => orderFilter === 'all' || (o.status || 'new') === orderFilter);
    if (!list.length) {
      elOrdersGrid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1; text-align:center; padding: 40px; color: var(--text-secondary);">${t('order.noResults')}</div>`;
      return;
    }

    elOrdersGrid.innerHTML = list.map(o => {
      const c = o.customer || {};
      const status = o.status || 'new';
      const digits = String(c.phone || '').replace(/\D/g, '');
      const wa = digits.startsWith('0') ? '20' + digits.substring(1) : digits;
      const when = o.createdAt ? new Date(o.createdAt).toLocaleString(adminI18n.lang === 'ar' ? 'ar-EG' : 'en-GB') : '';
      const items = (o.items || []).map(it => {
        return `<div style="display:flex; gap:10px; align-items:center; margin-bottom:8px;">
          <img class="order-item-img" data-dress="${escHtml(it.dressId)}" src="assets/logo.jpg" alt="" style="width:46px; height:60px; object-fit:cover; border-radius:8px;" />
          <div style="font-size:0.85rem;">
            <strong>${escHtml(it.title)}</strong><br />
            ${it.mode === 'rent' ? t('order.rent') : t('order.buy')} • ${Number(it.price).toLocaleString()}
            ${it.deposit ? ` + ${t('order.deposit')} ${Number(it.deposit).toLocaleString()}` : ''}
            ${it.rentDuration ? ` • ${escHtml(it.rentDuration)}` : ''}
          </div>
        </div>`;
      }).join('');

      return `
        <div class="dress-card" style="padding:18px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <strong>${t('order.no')} #${escHtml(o.id.slice(0, 8).toUpperCase())}</strong>
            <span style="font-size:0.78rem; color:var(--text-secondary);">${escHtml(when)}</span>
          </div>
          <div style="font-size:0.88rem; line-height:1.8; margin-bottom:10px;">
            <div><strong>${t('order.customer')}:</strong> ${escHtml(c.name)}</div>
            <div><strong>${t('order.phone')}:</strong> ${escHtml(c.phone)}
              ${wa ? `<a href="https://wa.me/${wa}" target="_blank" class="whatsapp-link">📱 ${t('order.whatsapp')}</a>` : ''}</div>
            <div><strong>${t('order.address')}:</strong> ${escHtml([c.governorate, c.city, c.address].filter(Boolean).join(' - '))}</div>
            ${c.notes ? `<div><strong>${t('order.notes')}:</strong> ${escHtml(c.notes)}</div>` : ''}
          </div>
          <div style="margin-bottom:10px;"><strong style="font-size:0.85rem;">${t('order.items')}</strong><div style="margin-top:6px;">${items}</div></div>
          <div style="font-weight:700; color:var(--rose-deep); margin-bottom:12px;">${t('order.total')}: ${Number(o.total || 0).toLocaleString()}</div>
          <div style="display:flex; gap:8px; align-items:center;">
            <select class="form-input order-status-select" data-id="${escHtml(o.id)}" style="flex:1;">
              ${ORDER_STATUSES.map(st => `<option value="${st}" ${st === status ? 'selected' : ''}>${t('order.status.' + st)}</option>`).join('')}
            </select>
            <button type="button" class="btn-sm btn-reject order-delete-btn" data-id="${escHtml(o.id)}">${t('order.delete')} 🗑️</button>
          </div>
        </div>`;
    }).join('');

    showOrderPhotos();
    elOrdersGrid.querySelectorAll('.order-status-select').forEach(sel => {
      sel.addEventListener('change', async () => {
        try {
          await db.collection('orders').doc(sel.dataset.id).update({ status: sel.value, updatedAt: new Date().toISOString() });
          await syncAvailabilityForOrder(sel.dataset.id, sel.value);
        } catch (err) {
          alert(err.message);
        }
      });
    });
    elOrdersGrid.querySelectorAll('.order-delete-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(t('order.deleteConfirm'))) return;
        try { await db.collection('orders').doc(btn.dataset.id).delete(); } catch (err) { alert(err.message); }
      });
    });
  }


  // -------------------------------------------------------------
  // 8. Image Lightbox (browse all photos of a gown)
  // -------------------------------------------------------------

  let lbDress = null;
  let lbTotal = 0;
  let lbIndex = 0;
  let elLightbox = null;

  function buildLightbox() {
    elLightbox = document.createElement('div');
    elLightbox.className = 'lightbox-overlay';
    elLightbox.innerHTML = `
      <button type="button" class="lightbox-close" aria-label="Close">✕</button>
      <button type="button" class="lightbox-nav lightbox-prev" aria-label="Previous">‹</button>
      <img class="lightbox-img" alt="" />
      <button type="button" class="lightbox-nav lightbox-next" aria-label="Next">›</button>
      <div class="lightbox-counter"></div>
      <div class="lightbox-strip"></div>`;
    document.body.appendChild(elLightbox);

    elLightbox.addEventListener('click', (e) => { if (e.target === elLightbox) closeLightbox(); });
    elLightbox.querySelector('.lightbox-close').addEventListener('click', closeLightbox);
    // Physical direction: left button goes to the previous photo in both LTR and RTL
    elLightbox.querySelector('.lightbox-prev').addEventListener('click', () => stepLightbox(-1));
    elLightbox.querySelector('.lightbox-next').addEventListener('click', () => stepLightbox(1));
    elLightbox.querySelector('.lightbox-strip').addEventListener('click', (e) => {
      const th = e.target.closest('[data-i]');
      if (th) { lbIndex = Number(th.dataset.i); showLightbox(); }
    });

    let touchX = null;
    elLightbox.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
    elLightbox.addEventListener('touchend', (e) => {
      if (touchX === null) return;
      const dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 50) stepLightbox(dx < 0 ? 1 : -1);
    });

    document.addEventListener('keydown', (e) => {
      if (!elLightbox.classList.contains('active')) return;
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowRight') stepLightbox(1);
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
    });
  }

  // Photos that are not downloaded yet show as empty slots; clicking a slot loads its photo
  function renderLightboxStrip() {
    const strip = elLightbox.querySelector('.lightbox-strip');
    strip.innerHTML = Array.from({ length: lbTotal }, (_, i) => {
      const src = gownPhotoIfReady(lbDress, i);
      const current = i === lbIndex ? 'current' : '';
      return src
        ? `<img src="${escHtml(src)}" data-i="${i}" class="${current}" alt="" />`
        : `<div class="lightbox-slot ${current}" data-i="${i}"></div>`;
    }).join('');
    const el = strip.querySelector('.current');
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function openLightbox(dress, index) {
    if (!gownPhotoTotal(dress)) return;
    if (!elLightbox) buildLightbox();
    lbDress = dress;
    lbTotal = gownPhotoTotal(dress);
    lbIndex = index || 0;
    elLightbox.classList.add('active');
    showLightbox();
  }

  function stepLightbox(delta) {
    lbIndex = (lbIndex + delta + lbTotal) % lbTotal;
    showLightbox();
  }

  function showLightbox() {
    const dress = lbDress;
    elLightbox.querySelector('.lightbox-counter').textContent = `${lbIndex + 1} / ${lbTotal}`;
    elLightbox.querySelectorAll('.lightbox-nav, .lightbox-strip').forEach(el => { el.style.display = lbTotal > 1 ? '' : 'none'; });
    renderLightboxStrip();
    if (gownPhotoIfReady(dress, lbIndex)) {
      showGownPhoto(elLightbox.querySelector('.lightbox-img'), dress, lbIndex);
    } else {
      showGownPhoto(elLightbox.querySelector('.lightbox-img'), dress, lbIndex)
        .then(() => { if (lbDress === dress) renderLightboxStrip(); });
    }
  }

  function closeLightbox() {
    if (elLightbox) elLightbox.classList.remove('active');
  }
});
