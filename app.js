/**
 * Once Gown Admin - Application Controller
 * Handles Admin Authentication, Real-Time Firestore Syncing, Multi-field Search,
 * Status Updates, Deletion, Bilingual Copywriting (i18n), and Comprehensive Modal Details.
 */

document.addEventListener('DOMContentLoaded', () => {

  // Admin Credentials Default Fallback
  const ADMIN_EMAIL = 'admin@oncegown.com';
  const ADMIN_PASS = 'OnceGownAdmin2026!';

  // App State
  let allDresses = [];
  let publicDresses = [];
  let privateById = {};
  let allOrders = [];
  const PAGE_SIZE = 10;
  let pageLimit = PAGE_SIZE;
  let hasMoreDresses = false;
  let dressesUnsub = null;
  let orderByCreated = true;
  let serverCounts = null;
  const extraPhotosCache = {};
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

  // Check Local Auth Session
  if (localStorage.getItem('once_gown_admin_session') === 'true') {
    showDashboard();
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
      const email = (elEmailInput.value || '').trim();
      const pass = (elPassInput.value || '').trim();
      elLoginError.classList.add('hidden');

      if (email === ADMIN_EMAIL && pass === ADMIN_PASS) {
        // Also sign in to Firebase Auth so admin-only collections (dresses_private) can be read
        if (typeof auth !== 'undefined' && auth) {
          try { await auth.signInWithEmailAndPassword(email, pass); } catch (err) { console.warn('Firebase auth note:', err.message); }
        }
        localStorage.setItem('once_gown_admin_session', 'true');
        showDashboard();
        return;
      }

      // Try Firebase Auth
      if (typeof auth !== 'undefined' && auth) {
        try {
          await auth.signInWithEmailAndPassword(email, pass);
          localStorage.setItem('once_gown_admin_session', 'true');
          showDashboard();
          return;
        } catch (err) {
          console.warn('Firebase auth attempt note:', err.message);
        }
      }

      elLoginError.classList.remove('hidden');
      elLoginError.textContent = adminI18n.t('admin.invalidLogin');
    });
  }

  if (elBtnLogout) {
    elBtnLogout.addEventListener('click', () => {
      localStorage.removeItem('once_gown_admin_session');
      if (typeof auth !== 'undefined' && auth) {
        auth.signOut();
      }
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

  // Dresses are loaded a page at a time (10 by default); "Show more" re-subscribes with a larger limit.
  // Documents already downloaded come from the local cache, so only the new ones are fetched.
  function startDressesListener() {
    if (dressesUnsub) dressesUnsub();
    let q = db.collection('dresses');
    if (currentFilter !== 'all') q = q.where('status', '==', currentFilter);
    if (orderByCreated) q = q.orderBy('createdAt', 'desc');
    dressesUnsub = q.limit(pageLimit).onSnapshot((snapshot) => {
      publicDresses = [];
      snapshot.forEach(doc => {
        publicDresses.push({ id: doc.id, ...doc.data() });
      });
      if (!orderByCreated) publicDresses.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      hasMoreDresses = snapshot.size >= pageLimit;
      mergeDresses();
      refreshServerCounts();
    }, (error) => {
      if (orderByCreated && error.code === 'failed-precondition') {
        console.warn('Create the suggested Firestore index for ordered filtering:', error.message);
        orderByCreated = false;
        startDressesListener();
        return;
      }
      console.error('❌ Error listening to Firestore collection:', error);
    });
  }

  // Totals for the stat cards come from server-side counts, not from the loaded page
  let countsTimer = null;
  function refreshServerCounts() {
    if (countsTimer) return;
    countsTimer = setTimeout(async () => {
      countsTimer = null;
      const col = db.collection('dresses');
      if (typeof col.count !== 'function') { serverCounts = null; updateStats(); return; }
      try {
        const get = q => q.count().get().then(s => s.data().count);
        const [total, approved, rejected] = await Promise.all([
          get(col), get(col.where('status', '==', 'approved')), get(col.where('status', '==', 'rejected'))
        ]);
        serverCounts = { total, approved, rejected, pending: Math.max(0, total - approved - rejected) };
      } catch (e) {
        console.warn('Count aggregation unavailable:', e.message);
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
      pageLimit = PAGE_SIZE;
      if (typeof db !== 'undefined' && db) startDressesListener();
      renderDressesGrid();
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

  function photoTotal(d) {
    return Math.max(Number(d.imageCount) || 0, (d.images || []).length);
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

    if (filtered.length === 0 && !hasMoreDresses) {
      elDressesGrid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 48px; color: var(--text-secondary); background: var(--surface-card); border-radius: var(--radius-luxury); border: 1px solid var(--border-color);">
          ${adminI18n.t('toolbar.noResults')}
        </div>
      `;
      return;
    }

    filtered.forEach(dress => {
      const coverImage = (dress.images && dress.images.length > 0) ? dress.images[0] : 'assets/logo.jpg';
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
          <img src="${coverImage}" class="dress-cover-img" alt="صورة الفستان" loading="lazy" decoding="async" />
          <span class="status-badge ${badgeClass}">${statusText}</span>
          <span class="listing-type-badge">${listingTypeStr}</span>
          ${(dress.availability && dress.availability !== 'available') ? `<span class="avail-badge">${adminI18n.t('avail.' + dress.availability)}</span>` : ''}
          ${photoTotal(dress) > 1 ? `<span class="photo-count-badge">📷 ${photoTotal(dress)}</span>` : ''}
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
      if (coverEl && dress.images && dress.images.length) {
        coverEl.style.cursor = 'zoom-in';
        coverEl.addEventListener('click', (e) => { e.stopPropagation(); openLightbox(dress.images, 0, dress); });
      }

      elDressesGrid.appendChild(card);
    });

    if (hasMoreDresses) {
      const more = document.createElement('div');
      more.style.cssText = 'grid-column: 1 / -1; text-align: center; padding: 10px;';
      more.innerHTML = `<button type="button" class="btn-sm" id="btnShowMore" style="padding: 12px 28px; font-size: 0.9rem;">${adminI18n.lang === 'ar' ? 'عرض المزيد' : 'Show more'}</button>`;
      elDressesGrid.appendChild(more);
      more.querySelector('#btnShowMore').addEventListener('click', (e) => {
        e.target.disabled = true;
        pageLimit += PAGE_SIZE;
        startDressesListener();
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

    let images = (dress.images || []).slice();
    if (extraPhotosCache[dress.id]) images = [images[0], ...extraPhotosCache[dress.id]];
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
      ${images.length > 0 ? `
        <div class="gallery-scroller">
          ${images.map((img, idx) => `
            <img src="${img}" class="gallery-thumb" alt="صورة ${idx + 1}" data-idx="${idx}" />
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
        <button type="button" class="btn-sm btn-approve" style="padding: 10px 20px; font-size: 0.88rem;" onclick="updateDressStatusDirect('${dress.id}', 'approved')">${adminI18n.t('card.approveBtn')} ✨</button>
        <button type="button" class="btn-sm btn-reject" style="padding: 10px 20px; font-size: 0.88rem;" onclick="updateDressStatusDirect('${dress.id}', 'rejected')">${adminI18n.t('card.rejectBtn')} ❌</button>
        <button type="button" class="btn-sm" style="padding: 10px 20px; font-size: 0.88rem; background: var(--status-rejected); color:#FFF;" onclick="deleteDressDirect('${dress.id}')">${adminI18n.t('card.deleteBtn')} 🗑️</button>
      </div>
    `;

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

    const bindThumbs = () => {
      elModalContent.querySelectorAll('.gallery-thumb').forEach(img => {
        img.addEventListener('click', () => openLightbox(images, Number(img.dataset.idx), { ...dress, images }));
      });
    };
    bindThumbs();

    // Only the cover is on the dress document; the reviewer gets the rest as soon as the details open
    if (images.length < photoTotal(dress)) {
      loadExtraPhotos(dress.id).then(extras => {
        extraPhotosCache[dress.id] = extras;
        images = [images[0], ...extras];
        const scroller = elModalContent.querySelector('.gallery-scroller');
        if (scroller) {
          scroller.innerHTML = images.map((img, idx) => `<img src="${img}" class="gallery-thumb" alt="${idx + 1}" data-idx="${idx}" />`).join('');
          bindThumbs();
        }
      }).catch(err => console.warn('Extra photos unavailable:', err.message));
    }

    if (elModalOverlay) elModalOverlay.classList.add('active');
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
        await db.collection('dresses').doc(id).delete();
        try { await db.collection('dresses_private').doc(id).delete(); } catch (e) { console.warn(e.message); }
        try {
          const photos = await db.collection('dresses').doc(id).collection('photos').get();
          await Promise.all(photos.docs.map(p => p.ref.delete()));
        } catch (e) { console.warn(e.message); }
        if (elModalOverlay) elModalOverlay.classList.remove('active');
      }
    }
  };

  if (elBtnCloseModal) {
    elBtnCloseModal.addEventListener('click', () => {
      if (elModalOverlay) elModalOverlay.classList.remove('active');
    });
  }

  if (elModalOverlay) {
    elModalOverlay.addEventListener('click', (e) => {
      if (e.target === elModalOverlay) {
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
        const dress = allDresses.find(d => d.id === it.dressId);
        const img = (dress && dress.images && dress.images[0]) || 'assets/logo.jpg';
        return `<div style="display:flex; gap:10px; align-items:center; margin-bottom:8px;">
          <img src="${escHtml(img)}" alt="" style="width:46px; height:60px; object-fit:cover; border-radius:8px;" />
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
  // 9. One-time optimisation of old gowns: move extra photos to dresses/{id}/photos
  // -------------------------------------------------------------

  async function optimizeOldDresses() {
    const isAr = adminI18n.lang === 'ar';
    const msg = isAr
      ? 'سيتم نقل الصور الإضافية للفساتين القديمة إلى مكان منفصل لتسريع التحميل (الصورة الأولى تبقى في الفستان). لا تُحذف أي صورة. هل تريدين المتابعة؟'
      : 'Extra photos of old gowns will be moved to a separate place to speed up loading (the cover stays on the gown). No photo is deleted. Continue?';
    if (!confirm(msg)) return;

    const btn = document.getElementById('btnOptimizeOld');
    if (btn) btn.disabled = true;
    let done = 0;
    try {
      const snap = await db.collection('dresses').get();
      for (const doc of snap.docs) {
        const d = doc.data();
        const imgs = Array.isArray(d.images) ? d.images : [];
        if (imgs.length <= 1 || d.imageCount) continue;
        const batch = db.batch();
        imgs.slice(1).forEach((data, i) => {
          batch.set(doc.ref.collection('photos').doc(String(i + 1).padStart(3, '0')), { order: i + 1, data });
        });
        batch.update(doc.ref, { images: imgs.slice(0, 1), imageCount: imgs.length });
        await batch.commit();
        done++;
        if (btn) btn.textContent = `⏳ ${done}`;
      }
      alert(isAr ? `تم تحسين ${done} فستان.` : `Optimised ${done} gowns.`);
    } catch (err) {
      alert((isAr ? 'حدث خطأ: ' : 'Error: ') + err.message);
    }
    if (btn) { btn.disabled = false; btn.textContent = isAr ? '⚡ تحسين الفساتين القديمة' : '⚡ Optimise old gowns'; }
  }
  const elBtnOptimize = document.getElementById('btnOptimizeOld');
  if (elBtnOptimize) elBtnOptimize.addEventListener('click', optimizeOldDresses);

  // -------------------------------------------------------------
  // 8. Image Lightbox (browse all photos of a gown)
  // -------------------------------------------------------------

  let lbImages = [];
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

  let lbDress = null;
  let lbTotal = 0;
  let lbLoading = false;

  function renderLightboxStrip() {
    const strip = elLightbox.querySelector('.lightbox-strip');
    let html = lbImages.map((src, i) => `<img src="${escHtml(src)}" data-i="${i}" alt="" />`).join('');
    // Photos that are not downloaded yet show as empty slots
    for (let i = lbImages.length; i < lbTotal; i++) html += '<div class="lightbox-slot"></div>';
    strip.innerHTML = html;
  }

  // images: what is loaded so far; dress: used to fetch the remaining photos when the viewer flips
  function openLightbox(images, index, dress) {
    if (!images || !images.length) return;
    if (!elLightbox) buildLightbox();
    lbImages = images;
    lbIndex = index || 0;
    lbDress = dress || null;
    lbTotal = dress ? Math.max(photoTotal(dress), images.length) : images.length;
    lbLoading = false;
    if (dress && extraPhotosCache[dress.id] && images.length < lbTotal) lbImages = [images[0], ...extraPhotosCache[dress.id]];
    renderLightboxStrip();
    elLightbox.classList.add('active');
    showLightbox();
  }

  async function stepLightbox(delta) {
    if (lbLoading) return;
    if (lbImages.length < lbTotal && lbDress) {
      lbLoading = true;
      elLightbox.querySelector('.lightbox-counter').textContent = '…';
      try {
        const extras = extraPhotosCache[lbDress.id] || await loadExtraPhotos(lbDress.id);
        extraPhotosCache[lbDress.id] = extras;
        lbImages = [lbImages[0], ...extras];
        lbTotal = lbImages.length;
        renderLightboxStrip();
      } catch (err) {
        console.warn('Extra photos unavailable:', err.message);
        lbLoading = false;
        showLightbox();
        return;
      }
      lbLoading = false;
    }
    lbIndex = (lbIndex + delta + lbImages.length) % lbImages.length;
    showLightbox();
  }

  function showLightbox() {
    elLightbox.querySelector('.lightbox-img').src = lbImages[lbIndex];
    elLightbox.querySelector('.lightbox-counter').textContent = `${lbIndex + 1} / ${Math.max(lbTotal, lbImages.length)}`;
    const multi = Math.max(lbTotal, lbImages.length) > 1;
    elLightbox.querySelectorAll('.lightbox-nav, .lightbox-strip').forEach(el => { el.style.display = multi ? '' : 'none'; });
    elLightbox.querySelectorAll('.lightbox-strip img').forEach((el, i) => {
      el.classList.toggle('current', i === lbIndex);
      if (i === lbIndex) el.scrollIntoView({ block: 'nearest', inline: 'center' });
    });
  }

  function closeLightbox() {
    if (elLightbox) elLightbox.classList.remove('active');
  }
});
