// client/org.js — Organization Workspace Controller
import { apiFetch, compressImageIfNeeded, uploadWithProgress, downloadAuthenticatedFile } from './api.js';
import { el, clearNode, showToast, openModal, closeModal, statusBadge, formatShortDate, formatEventDateDisplay, initNavbarCommon } from './ui.js';

let orgData = null;
let reviewingApp = null;
let scannerStream = null;
let scannerTimer = null;
let evPreviewObjectUrl = null;
let avatarPreviewObjectUrl = null;
let pendingAvatarFile = null;
let pendingEventFile = null;
let qrPosterObjectUrl = null;
let qrPosterRequestSeq = 0;

let activeTabId = 'panel-overview';
let attSubTab = 'roster';
let attSortField = 'date';
let attSortAsc = false;

let overviewAppFilter = 'all';
let overviewIdFilter = 'all';
let overviewEventFilter = 'all';
let eventsFilter = 'all';

let selectedSkillTags = [];
let selectedAreaTags = [];
let selectedRosterIds = new Set();
let recentScans = [];
let profileDirty = false;
let checklistHidden = false;
let offlineSyncInFlight = false;

function localTodayYmd() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function isValidPhPhoneClient(phone) {
  const compact = String(phone || '').replace(/[\s\-().]/g, '');
  return /^(?:\+?63|0)9\d{9}$/.test(compact);
}

function playSuccessBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {
    // Audio feedback unavailable
  }
}

function flashScannerStage() {
  const overlay = document.getElementById('qr-flash-overlay');
  if (!overlay) return;
  overlay.classList.add('active');
  setTimeout(() => overlay.classList.remove('active'), 420);
}

function showInlineError(elId, inputId, msg) {
  const box = document.getElementById(elId);
  const inp = inputId ? document.getElementById(inputId) : null;
  if (box) {
    box.textContent = msg || '';
    box.style.display = msg ? 'block' : 'none';
  }
  if (inp) {
    inp.classList.toggle('is-invalid', Boolean(msg));
  }
}

function clearEventValidationErrors() {
  showInlineError('ev-err-title', 'ev-title', '');
  showInlineError('ev-err-category', 'ev-category', '');
  showInlineError('ev-err-category-custom', 'ev-category-custom', '');
  showInlineError('ev-err-date', 'ev-date', '');
  showInlineError('ev-err-end-time', 'ev-end-time', '');
  showInlineError('ev-err-location', 'ev-location', '');
}

function clearEventImageSelection() {
  pendingEventFile = null;
  if (evPreviewObjectUrl) {
    URL.revokeObjectURL(evPreviewObjectUrl);
    evPreviewObjectUrl = null;
  }
  const input = document.getElementById('ev-image');
  if (input) input.value = '';
  const prev = document.getElementById('ev-image-preview');
  if (prev) {
    prev.style.display = 'none';
    prev.removeAttribute('src');
  }
  const dz = document.getElementById('ev-image-dropzone');
  dz?.classList.remove('has-file');
  const fn = document.getElementById('ev-image-filename');
  if (fn) fn.textContent = '';
}

function handleSelectedEventImage(file) {
  clearEventImageSelection();
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    return showToast('Please choose a JPG, PNG, or WEBP image.', 'error');
  }
  pendingEventFile = file;
  evPreviewObjectUrl = URL.createObjectURL(file);
  const prev = document.getElementById('ev-image-preview');
  if (prev) {
    prev.src = evPreviewObjectUrl;
    prev.style.display = 'block';
  }
  document.getElementById('ev-image-dropzone')?.classList.add('has-file');
  const fn = document.getElementById('ev-image-filename');
  if (fn) fn.textContent = file.name;
}

function recalcEventHours() {
  const override = document.getElementById('ev-hours-override')?.checked;
  const hoursInput = document.getElementById('ev-hours');
  const startVal = document.getElementById('ev-time')?.value || '';
  const endVal = document.getElementById('ev-end-time')?.value || '';
  if (!hoursInput) return;

  if (override) {
    hoursInput.readOnly = false;
    hoursInput.style.background = 'var(--bg-white)';
    return;
  }

  hoursInput.readOnly = true;
  hoursInput.style.background = 'var(--surface-subtle)';

  const sm = startVal.match(/^(\d{2}):(\d{2})$/);
  const em = endVal.match(/^(\d{2}):(\d{2})$/);
  if (!sm || !em) return;
  const startMins = Number(sm[1]) * 60 + Number(sm[2]);
  const endMins = Number(em[1]) * 60 + Number(em[2]);
  if (endMins > startMins) {
    const hrs = Math.max(1, Math.min(24, Math.round((endMins - startMins) / 60)));
    hoursInput.value = String(hrs);
  }
}

function renderTagChips(containerId, list, onRemove) {
  const container = document.getElementById(containerId);
  if (!container) return;
  clearNode(container);
  list.forEach((tag, idx) => {
    container.appendChild(
      el('span', { class: 'vh-tag-pill' }, [
        el('span', { text: tag }),
        el('button', {
          type: 'button',
          class: 'vh-tag-remove',
          'aria-label': `Remove ${tag}`,
          text: '×',
          onClick: () => onRemove(idx)
        })
      ])
    );
  });
}

function addSkillTag(raw) {
  const val = String(raw || '').trim().replace(/,$/, '').slice(0, 40);
  if (!val) return;
  if (!selectedSkillTags.some(t => t.toLowerCase() === val.toLowerCase())) {
    selectedSkillTags.push(val);
    renderTagChips('ev-skills-chips', selectedSkillTags, idx => {
      selectedSkillTags.splice(idx, 1);
      renderTagChips('ev-skills-chips', selectedSkillTags, () => {});
    });
    renderSkillTags();
  }
}

function renderSkillTags() {
  renderTagChips('ev-skills-chips', selectedSkillTags, idx => {
    selectedSkillTags.splice(idx, 1);
    renderSkillTags();
  });
}

function renderAreaTags() {
  renderTagChips('org-areas-chips', selectedAreaTags, idx => {
    selectedAreaTags.splice(idx, 1);
    renderAreaTags();
    setProfileDirty(true);
  });
}

function resetEventModalForm() {
  document.getElementById('create-event-form')?.reset();
  clearEventValidationErrors();
  clearEventImageSelection();
  selectedSkillTags = [];
  renderSkillTags();

  const catSel = document.getElementById('ev-category');
  const customWrap = document.getElementById('ev-category-custom-group');
  const customInput = document.getElementById('ev-category-custom');
  if (catSel) catSel.value = '';
  if (customWrap) customWrap.style.display = 'none';
  if (customInput) {
    customInput.value = '';
    customInput.required = false;
  }

  const ymd = localTodayYmd();
  const dateInput = document.getElementById('ev-date');
  const timeInput = document.getElementById('ev-time');
  const endInput = document.getElementById('ev-end-time');
  const overrideChk = document.getElementById('ev-hours-override');
  if (dateInput) {
    dateInput.min = ymd;
    dateInput.value = ymd;
  }
  if (timeInput) timeInput.value = '08:00';
  if (endInput) endInput.value = '12:00';
  if (overrideChk) overrideChk.checked = false;
  recalcEventHours();

  const descCounter = document.getElementById('ev-desc-counter');
  if (descCounter) descCounter.textContent = '0 / 2000';
}

function setProfileDirty(isDirty) {
  profileDirty = Boolean(isDirty);
  const elStatus = document.getElementById('profile-save-status');
  if (!elStatus) return;
  if (profileDirty) {
    elStatus.textContent = 'You have unsaved profile changes';
    elStatus.style.color = 'var(--warning-amber)';
  } else {
    elStatus.textContent = 'All changes saved';
    elStatus.style.color = '#166534';
  }
}

function switchOrgTab(tabId) {
  if (activeTabId === 'panel-org-profile' && tabId !== 'panel-org-profile' && profileDirty) {
    showToast('Unsaved profile changes remain in Profile & Permit until saved.', 'info');
  }
  activeTabId = tabId;
  document.querySelectorAll('.vh-nav-btn[data-tab]').forEach(b => {
    const active = b.dataset.tab === tabId;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === tabId);
  });
}

function switchAttendanceSubTab(subTab) {
  attSubTab = subTab || 'roster';
  document.querySelectorAll('.vh-att-tab[data-att-tab]').forEach(btn => {
    const active = btn.getAttribute('data-att-tab') === attSubTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  const map = {
    roster: 'att-panel-roster',
    schedule: 'att-panel-schedule',
    log: 'att-panel-log'
  };
  document.querySelectorAll('.vh-att-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === map[attSubTab]);
  });
}

function syncScheduleSummaryInput() {
  const days = Array.from(document.querySelectorAll('#org-sched-days input:checked')).map(c => c.value);
  const start = document.getElementById('org-sched-start')?.value || '07:00';
  const end = document.getElementById('org-sched-end')?.value || '12:00';
  const fmt = t => {
    const [h, m] = t.split(':').map(Number);
    if (Number.isNaN(h)) return t;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const hr12 = h % 12 === 0 ? 12 : h % 12;
    return `${hr12}:${String(m || 0).padStart(2, '0')} ${ampm}`;
  };
  const summary = days.length > 0 ? `${days.join(', ')} · ${fmt(start)} – ${fmt(end)}` : `Flexible · ${fmt(start)} – ${fmt(end)}`;
  const availInput = document.getElementById('org-prof-availability');
  if (availInput) availInput.value = summary;
}

document.addEventListener('DOMContentLoaded', async () => {
  initNavbarCommon();

  window.addEventListener('beforeunload', e => {
    if (profileDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  document.getElementById('org-brand-link')?.addEventListener('click', e => {
    e.preventDefault();
    switchOrgTab('panel-overview');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const openPrintSheetModal = () => {
    document.getElementById('profile-dropdown')?.classList.remove('show');
    switchOrgTab('panel-attendance');
    populatePrintSheetModal();
    openModal(document.getElementById('print-sheet-modal'));
  };
  document.getElementById('print-btn')?.addEventListener('click', openPrintSheetModal);
  document.getElementById('att-print-btn')?.addEventListener('click', openPrintSheetModal);
  document.getElementById('close-print-sheet-btn')?.addEventListener('click', () => {
    closeModal(document.getElementById('print-sheet-modal'));
  });
  document.getElementById('print-sheet-event-select')?.addEventListener('change', updatePrintSheetSummary);
  document.getElementById('confirm-print-sheet-btn')?.addEventListener('click', () => {
    buildPrintableAttendanceSheet();
    closeModal(document.getElementById('print-sheet-modal'));
    document.body.classList.add('printing-att-sheet');
    setTimeout(() => {
      window.print();
      setTimeout(() => document.body.classList.remove('printing-att-sheet'), 350);
    }, 80);
  });

  // Navigation tabs & profile dropdown shortcuts
  document.querySelectorAll('.vh-nav-btn[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchOrgTab(btn.dataset.tab));
  });
  document.getElementById('dropdown-org-profile')?.addEventListener('click', () => {
    document.getElementById('profile-dropdown')?.classList.remove('show');
    switchOrgTab('panel-org-profile');
  });
  document.getElementById('dropdown-team-privacy')?.addEventListener('click', () => {
    document.getElementById('profile-dropdown')?.classList.remove('show');
    switchOrgTab('panel-team');
  });

  // Overview filters & KPI clicks
  document.getElementById('org-search-input')?.addEventListener('input', e => {
    renderOverviewTable(e.target.value);
  });
  document.getElementById('overview-event-filter')?.addEventListener('change', e => {
    overviewEventFilter = e.target.value || 'all';
    renderOverviewTable(document.getElementById('org-search-input')?.value || '');
  });
  document.getElementById('overview-filter-chips')?.addEventListener('click', e => {
    const btn = e.target.closest('.vh-filter-chip');
    if (!btn) return;
    if (btn.dataset.appFilter) {
      overviewAppFilter = btn.dataset.appFilter;
      if (overviewAppFilter === 'all') overviewIdFilter = 'all';
    } else if (btn.dataset.idFilter) {
      overviewIdFilter = overviewIdFilter === btn.dataset.idFilter ? 'all' : btn.dataset.idFilter;
    }
    syncOverviewChipHighlight();
    renderOverviewTable(document.getElementById('org-search-input')?.value || '');
  });

  document.getElementById('kpi-btn-events')?.addEventListener('click', () => switchOrgTab('panel-events'));
  document.getElementById('kpi-btn-pending')?.addEventListener('click', () => {
    overviewAppFilter = 'pending';
    syncOverviewChipHighlight();
    renderOverviewTable(document.getElementById('org-search-input')?.value || '');
    document.getElementById('applicants-tbody')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  document.getElementById('kpi-btn-hours')?.addEventListener('click', () => switchOrgTab('panel-attendance'));

  document.getElementById('dismiss-checklist-btn')?.addEventListener('click', () => {
    checklistHidden = true;
    renderOnboardingChecklist();
  });

  // Events tab filters
  document.getElementById('events-status-chips')?.addEventListener('click', e => {
    const btn = e.target.closest('.vh-filter-chip');
    if (!btn) return;
    eventsFilter = btn.dataset.evFilter || 'all';
    document.querySelectorAll('#events-status-chips .vh-filter-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.evFilter === eventsFilter);
    });
    renderEventsGrid();
  });

  // Attendance sub-tabs, filters, bulk & sorting
  document.querySelectorAll('.vh-att-tab[data-att-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchAttendanceSubTab(btn.getAttribute('data-att-tab')));
  });
  document.getElementById('att-search-input')?.addEventListener('input', renderAttendanceSystem);
  document.getElementById('att-event-filter')?.addEventListener('change', renderAttendanceSystem);
  document.getElementById('att-status-filter')?.addEventListener('change', renderAttendanceSystem);
  document.getElementById('att-date-from')?.addEventListener('change', renderAttendanceSystem);
  document.getElementById('att-date-to')?.addEventListener('change', renderAttendanceSystem);
  document.getElementById('att-clear-filters-btn')?.addEventListener('click', () => {
    const s = document.getElementById('att-search-input');
    const ev = document.getElementById('att-event-filter');
    const st = document.getElementById('att-status-filter');
    const df = document.getElementById('att-date-from');
    const dt = document.getElementById('att-date-to');
    if (s) s.value = '';
    if (ev) ev.value = 'all';
    if (st) st.value = 'all';
    if (df) df.value = '';
    if (dt) dt.value = '';
    renderAttendanceSystem();
  });
  document.getElementById('att-sort-date-btn')?.addEventListener('click', () => {
    attSortAsc = attSortField === 'date' ? !attSortAsc : true;
    attSortField = 'date';
    renderAttendanceSystem();
  });
  document.getElementById('att-sort-hours-btn')?.addEventListener('click', () => {
    attSortAsc = attSortField === 'hours' ? !attSortAsc : false;
    attSortField = 'hours';
    renderAttendanceSystem();
  });

  document.getElementById('att-select-all')?.addEventListener('change', e => {
    const checked = e.target.checked;
    document.querySelectorAll('.att-row-check').forEach(cb => {
      cb.checked = checked;
      const id = Number(cb.dataset.appId);
      if (checked) selectedRosterIds.add(id);
      else selectedRosterIds.delete(id);
    });
    updateBulkBar();
  });
  document.getElementById('att-bulk-clear-btn')?.addEventListener('click', () => {
    selectedRosterIds.clear();
    const master = document.getElementById('att-select-all');
    if (master) master.checked = false;
    document.querySelectorAll('.att-row-check').forEach(cb => { cb.checked = false; });
    updateBulkBar();
  });
  document.getElementById('att-bulk-checkin-btn')?.addEventListener('click', () => performBulkAttendance('check_in'));
  document.getElementById('att-bulk-checkout-btn')?.addEventListener('click', () => performBulkAttendance('check_out'));

  // Attendance Note Modal
  const noteModal = document.getElementById('att-note-modal');
  document.getElementById('close-att-note-btn')?.addEventListener('click', () => closeModal(noteModal));
  document.getElementById('att-note-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const appId = Number(document.getElementById('att-note-app-id').value);
    const note = document.getElementById('att-note-input').value.trim();
    try {
      await apiFetch('/api/org/attendance/note', {
        method: 'POST',
        body: JSON.stringify({ application_id: appId, note })
      });
      closeModal(noteModal);
      showToast('Attendance note saved.', 'success');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Notifications
  const notifBtn = document.getElementById('notif-btn');
  const notifDropdown = document.getElementById('notif-dropdown');
  if (notifBtn && notifDropdown) {
    notifBtn.addEventListener('click', e => {
      e.stopPropagation();
      notifDropdown.classList.toggle('show');
    });
    document.addEventListener('click', () => notifDropdown.classList.remove('show'));
  }
  document.getElementById('mark-notifs-read')?.addEventListener('click', async () => {
    await apiFetch('/api/notifications/read', { method: 'POST', body: JSON.stringify({}) });
    await loadOrgDashboard();
  });

  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    profileDirty = false;
    await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    window.location.href = 'login.html';
  });

  // One-Click Organization Logo Preview + Upload
  const avatarInput = document.getElementById('org-avatar-file');
  document.getElementById('org-avatar-click-btn')?.addEventListener('click', () => avatarInput?.click());
  avatarInput?.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (avatarPreviewObjectUrl) URL.revokeObjectURL(avatarPreviewObjectUrl);
    pendingAvatarFile = file;
    avatarPreviewObjectUrl = URL.createObjectURL(file);
    const preview = document.getElementById('org-avatar-preview');
    if (preview) {
      clearNode(preview);
      preview.appendChild(el('img', { src: avatarPreviewObjectUrl, alt: 'Logo preview' }));
    }
    document.getElementById('org-upload-avatar-btn').style.display = 'inline-flex';
    document.getElementById('org-cancel-avatar-btn').style.display = 'inline-flex';
  });
  document.getElementById('org-cancel-avatar-btn')?.addEventListener('click', () => {
    pendingAvatarFile = null;
    if (avatarPreviewObjectUrl) {
      URL.revokeObjectURL(avatarPreviewObjectUrl);
      avatarPreviewObjectUrl = null;
    }
    if (avatarInput) avatarInput.value = '';
    document.getElementById('org-upload-avatar-btn').style.display = 'none';
    document.getElementById('org-cancel-avatar-btn').style.display = 'none';
    if (orgData?.user) renderOrgAvatars(orgData.user);
  });
  document.getElementById('org-upload-avatar-btn')?.addEventListener('click', async () => {
    if (!pendingAvatarFile) return showToast('Click your logo avatar to select an image first.', 'error');
    try {
      const compressed = await compressImageIfNeeded(pendingAvatarFile, 800, 0.85);
      const fd = new FormData();
      fd.append('avatar', compressed);
      await uploadWithProgress('/api/profile/avatar', fd);
      pendingAvatarFile = null;
      if (avatarPreviewObjectUrl) {
        URL.revokeObjectURL(avatarPreviewObjectUrl);
        avatarPreviewObjectUrl = null;
      }
      if (avatarInput) avatarInput.value = '';
      document.getElementById('org-upload-avatar-btn').style.display = 'none';
      document.getElementById('org-cancel-avatar-btn').style.display = 'none';
      showToast('Organization logo saved!', 'success');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('org-remove-avatar-btn')?.addEventListener('click', async () => {
    try {
      await apiFetch('/api/profile/avatar/remove', { method: 'POST', body: JSON.stringify({}) });
      showToast('Organization logo removed.', 'info');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Operating Areas Chips & Profile Form Listeners
  const areasInput = document.getElementById('org-areas-input');
  areasInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const val = areasInput.value.trim().replace(/,$/, '').slice(0, 60);
      if (val && !selectedAreaTags.some(t => t.toLowerCase() === val.toLowerCase())) {
        selectedAreaTags.push(val);
        renderAreaTags();
        setProfileDirty(true);
      }
      areasInput.value = '';
    }
  });

  document.getElementById('org-prof-bio')?.addEventListener('input', e => {
    const counter = document.getElementById('org-bio-counter');
    if (counter) counter.textContent = `${e.target.value.length} / 1200`;
  });
  document.querySelectorAll('#org-sched-days input, #org-sched-start, #org-sched-end').forEach(ctrl => {
    ctrl.addEventListener('change', () => {
      syncScheduleSummaryInput();
      setProfileDirty(true);
    });
  });

  const profileForm = document.getElementById('org-profile-form');
  profileForm?.addEventListener('input', () => setProfileDirty(true));
  profileForm?.addEventListener('submit', async e => {
    e.preventDefault();
    showInlineError('prof-err-name', 'org-prof-name', '');
    showInlineError('prof-err-contact', 'org-prof-contact', '');
    showInlineError('prof-err-phone', 'org-prof-phone', '');
    showInlineError('prof-err-email', 'org-prof-contact-email', '');
    showInlineError('prof-err-website', 'org-prof-website', '');
    showInlineError('prof-err-address', 'org-prof-address', '');

    const orgName = document.getElementById('org-prof-name').value.trim();
    const contactPerson = document.getElementById('org-prof-contact').value.trim();
    const phone = document.getElementById('org-prof-phone').value.trim();
    const contactEmail = document.getElementById('org-prof-contact-email').value.trim();
    const website = document.getElementById('org-prof-website').value.trim();
    const orgAddress = document.getElementById('org-prof-address').value.trim();

    let bad = false;
    if (!orgName) {
      showInlineError('prof-err-name', 'org-prof-name', 'Organization name is required.');
      bad = true;
    }
    if (!contactPerson) {
      showInlineError('prof-err-contact', 'org-prof-contact', 'Contact person is required.');
      bad = true;
    }
    if (!isValidPhPhoneClient(phone)) {
      showInlineError('prof-err-phone', 'org-prof-phone', 'Enter a valid Philippine mobile number (09XX XXX XXXX or +63).');
      bad = true;
    }
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
      showInlineError('prof-err-email', 'org-prof-contact-email', 'Enter a valid email address.');
      bad = true;
    }
    if (website && !/^https?:\/\//i.test(website)) {
      showInlineError('prof-err-website', 'org-prof-website', 'Website URL must start with http:// or https://.');
      bad = true;
    }
    if (!orgAddress) {
      showInlineError('prof-err-address', 'org-prof-address', 'Office or HQ address is required.');
      bad = true;
    }
    if (bad) return;

    const pendingArea = areasInput?.value.trim();
    if (pendingArea && !selectedAreaTags.includes(pendingArea)) {
      selectedAreaTags.push(pendingArea);
      areasInput.value = '';
      renderAreaTags();
    }

    try {
      await apiFetch('/api/profile/update', {
        method: 'POST',
        body: JSON.stringify({
          org_name: orgName,
          contact_person: contactPerson,
          phone,
          location_city: selectedAreaTags[0] || '',
          operating_areas: selectedAreaTags.join(', '),
          org_address: orgAddress,
          headline: document.getElementById('org-prof-headline').value.trim(),
          website_url: website,
          contact_email: contactEmail,
          social_facebook: document.getElementById('org-prof-facebook').value.trim(),
          social_instagram: document.getElementById('org-prof-instagram').value.trim(),
          availability: document.getElementById('org-prof-availability').value.trim(),
          bio: document.getElementById('org-prof-bio').value.trim()
        })
      });
      setProfileDirty(false);
      showToast('Organization profile saved!', 'success');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Public Profile Preview
  const orgPreviewModal = document.getElementById('org-preview-modal');
  document.getElementById('close-org-preview-btn')?.addEventListener('click', () => closeModal(orgPreviewModal));
  document.getElementById('preview-public-profile-btn')?.addEventListener('click', () => {
    const mount = document.getElementById('org-preview-mount');
    clearNode(mount);
    const name = document.getElementById('org-prof-name').value.trim() || 'Your Organization';
    const headline = document.getElementById('org-prof-headline').value.trim();
    const bio = document.getElementById('org-prof-bio').value.trim() || 'No mission description added yet.';
    const areas = selectedAreaTags.length ? selectedAreaTags.join(' · ') : document.getElementById('org-prof-address').value.trim();
    const schedule = document.getElementById('org-prof-availability').value.trim();
    const fb = document.getElementById('org-prof-facebook').value.trim();
    const ig = document.getElementById('org-prof-instagram').value.trim();
    const web = document.getElementById('org-prof-website').value.trim();

    mount.appendChild(
      el('div', { class: 'card' }, [
        el('div', { style: 'display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.75rem;' }, [
          el('div', { class: 'vh-org-thumb', text: name[0].toUpperCase() }),
          el('div', {}, [
            el('h4', { style: 'margin: 0;', text: name }),
            headline ? el('div', { style: 'font-size: 0.86rem; color: var(--text-muted);', text: headline }) : null
          ])
        ]),
        el('p', { style: 'font-size: 0.92rem; margin-bottom: 0.75rem;', text: bio }),
        areas ? el('div', { class: 'meta-line', text: `Areas: ${areas}` }) : null,
        schedule ? el('div', { class: 'meta-line', text: `Typical Schedule: ${schedule}` }) : null,
        web || fb || ig
          ? el('div', { class: 'meta-line', style: 'margin-top: 0.45rem;' }, [
              web ? el('span', { text: web }) : null,
              fb ? el('span', { text: `Facebook: ${fb}` }) : null,
              ig ? el('span', { text: `Instagram: ${ig}` }) : null
            ])
          : null
      ])
    );
    openModal(orgPreviewModal);
  });

  // Create Event Modal & Draft / Preview
  const eventModal = document.getElementById('event-modal');
  const openCreateEventModal = () => {
    if (orgData?.user?.team_role === 'scanner') {
      return showToast('Scanner-only accounts cannot create events.', 'error');
    }
    resetEventModalForm();
    openModal(eventModal);
  };
  document.getElementById('create-event-btn')?.addEventListener('click', openCreateEventModal);
  document.getElementById('events-tab-create-btn')?.addEventListener('click', openCreateEventModal);
  document.getElementById('close-event-modal')?.addEventListener('click', () => {
    clearEventImageSelection();
    closeModal(eventModal);
  });

  // Drag-and-drop Event Image
  const evDropzone = document.getElementById('ev-image-dropzone');
  const evFileInput = document.getElementById('ev-image');
  evDropzone?.addEventListener('click', e => {
    if (e.target.closest('#ev-image-clear-btn')) return;
    evFileInput?.click();
  });
  evDropzone?.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      evFileInput?.click();
    }
  });
  evDropzone?.addEventListener('dragover', e => {
    e.preventDefault();
    evDropzone.classList.add('is-dragover');
  });
  evDropzone?.addEventListener('dragleave', () => evDropzone.classList.remove('is-dragover'));
  evDropzone?.addEventListener('drop', e => {
    e.preventDefault();
    evDropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.[0]) handleSelectedEventImage(e.dataTransfer.files[0]);
  });
  evFileInput?.addEventListener('change', e => {
    if (e.target.files?.[0]) handleSelectedEventImage(e.target.files[0]);
  });
  document.getElementById('ev-image-clear-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    clearEventImageSelection();
  });

  // Event Skills Tag Chips
  const skillsInput = document.getElementById('ev-skills-input');
  skillsInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addSkillTag(skillsInput.value);
      skillsInput.value = '';
    }
  });

  document.getElementById('ev-time')?.addEventListener('change', recalcEventHours);
  document.getElementById('ev-end-time')?.addEventListener('change', recalcEventHours);
  document.getElementById('ev-hours-override')?.addEventListener('change', recalcEventHours);

  document.getElementById('ev-desc')?.addEventListener('input', e => {
    const counter = document.getElementById('ev-desc-counter');
    if (counter) counter.textContent = `${e.target.value.length} / 2000`;
  });

  document.getElementById('ev-category')?.addEventListener('change', e => {
    const isOther = e.target.value === 'Other';
    const customWrap = document.getElementById('ev-category-custom-group');
    const customInput = document.getElementById('ev-category-custom');
    if (customWrap) customWrap.style.display = isOther ? 'block' : 'none';
    if (customInput) {
      customInput.required = isOther;
      if (isOther) customInput.focus();
      else customInput.value = '';
    }
  });

  // Volunteer Card Preview
  const evPreviewModal = document.getElementById('event-preview-modal');
  document.getElementById('close-ev-preview-btn')?.addEventListener('click', () => closeModal(evPreviewModal));
  document.getElementById('ev-preview-btn')?.addEventListener('click', () => {
    const title = document.getElementById('ev-title').value.trim() || 'Untitled Volunteer Opportunity';
    const cat = document.getElementById('ev-category').value === 'Other'
      ? document.getElementById('ev-category-custom').value.trim() || 'Community'
      : document.getElementById('ev-category').value || 'Category';
    const loc = document.getElementById('ev-location').value.trim() || 'Location TBD';
    const dateVal = document.getElementById('ev-date').value || localTodayYmd();
    const startVal = document.getElementById('ev-time').value || '08:00';
    const endVal = document.getElementById('ev-end-time').value || '12:00';
    const hoursVal = document.getElementById('ev-hours').value || '4';
    const capVal = document.getElementById('ev-capacity').value || '20';
    const orgName = orgData?.user?.org_name || 'Your Organization';

    const mount = document.getElementById('ev-preview-card-mount');
    clearNode(mount);
    mount.appendChild(
      el('div', { class: 'vh-opp-card' }, [
        evPreviewObjectUrl
          ? el('img', { src: evPreviewObjectUrl, alt: title, class: 'vh-event-cover' })
          : null,
        el('div', { class: 'vh-opp-top' }, [
          el('div', {}, [
            el('h4', { class: 'vh-opp-title', text: title }),
            el('div', { class: 'vh-opp-org', text: `${orgName} · ${cat}` })
          ])
        ]),
        el('div', { class: 'vh-opp-facts' }, [
          el('div', { text: `${loc}` }),
          el('div', { text: `${formatEventDateDisplay(`${dateVal} ${startVal}`)} – ${endVal} (${hoursVal} hrs credit)` }),
          el('div', { text: `0 / ${capVal} confirmed${document.getElementById('ev-waitlist').checked ? ' · Waitlist enabled' : ''}` })
        ]),
        selectedSkillTags.length > 0
          ? el('div', { class: 'meta-line', style: 'margin-top: 0.65rem;', text: `Skills: ${selectedSkillTags.join(', ')}` })
          : null
      ])
    );
    openModal(evPreviewModal);
  });

  async function submitCreateEvent(saveMode) {
    clearEventValidationErrors();
    if (skillsInput?.value.trim()) {
      addSkillTag(skillsInput.value);
      skillsInput.value = '';
    }

    const title = document.getElementById('ev-title').value.trim();
    const selectedCategory = document.getElementById('ev-category').value.trim();
    const customCategory = document.getElementById('ev-category-custom')?.value.trim() || '';
    const finalCategory = selectedCategory === 'Other' ? customCategory : selectedCategory;
    const dateVal = document.getElementById('ev-date').value.trim();
    const startVal = document.getElementById('ev-time').value.trim() || '08:00';
    const endVal = document.getElementById('ev-end-time').value.trim() || '12:00';
    const location = document.getElementById('ev-location').value.trim();

    let invalid = false;
    if (!title) {
      showInlineError('ev-err-title', 'ev-title', 'Event title is required.');
      invalid = true;
    }
    if (!selectedCategory) {
      showInlineError('ev-err-category', 'ev-category', 'Select a category.');
      invalid = true;
    } else if (selectedCategory === 'Other' && !customCategory) {
      showInlineError('ev-err-category-custom', 'ev-category-custom', 'Enter your custom category.');
      invalid = true;
    }
    if (!dateVal) {
      showInlineError('ev-err-date', 'ev-date', 'Select an event date.');
      invalid = true;
    }
    if (endVal <= startVal) {
      showInlineError('ev-err-end-time', 'ev-end-time', 'End time must be after start time.');
      invalid = true;
    }
    if (!location) {
      showInlineError('ev-err-location', 'ev-location', 'Event location is required.');
      invalid = true;
    }
    if (invalid) return;

    const pubBtn = document.getElementById('publish-event-submit-btn');
    const draftBtn = document.getElementById('save-draft-event-btn');
    if (pubBtn) pubBtn.disabled = true;
    if (draftBtn) draftBtn.disabled = true;

    try {
      const fd = new FormData();
      fd.append('title', title);
      fd.append('category', finalCategory);
      fd.append('schedule_type', document.getElementById('ev-schedule').value);
      fd.append('capacity', String(Number(document.getElementById('ev-capacity').value) || 20));
      fd.append('waitlist_enabled', document.getElementById('ev-waitlist').checked ? '1' : '0');
      fd.append('hours_credit', String(Number(document.getElementById('ev-hours').value) || 4));
      fd.append('location', location);
      fd.append('event_date', `${dateVal} ${startVal}`);
      fd.append('end_time', endVal);
      fd.append('skills_needed', selectedSkillTags.join(', '));
      fd.append('meeting_point', document.getElementById('ev-meeting-point').value.trim());
      fd.append('what_to_bring', document.getElementById('ev-what-to-bring').value.trim());
      fd.append('description', document.getElementById('ev-desc').value.trim());
      fd.append('save_mode', saveMode === 'draft' ? 'draft' : 'publish');

      if (pendingEventFile) {
        const compressed = await compressImageIfNeeded(pendingEventFile, 1400, 0.85);
        fd.append('image', compressed);
      }

      const res = await uploadWithProgress('/api/events', fd);
      closeModal(eventModal);
      resetEventModalForm();
      if (res.visibility === 'draft') {
        showToast('Event saved as draft. Publish it anytime from the Events tab.', 'info');
      } else if (res.visibility === 'pending_approval') {
        showToast('First event queued for moderator approval (pending verified permit).', 'info');
      } else {
        showToast('Event published! Volunteers can now find it in Discover.', 'success');
      }
      await loadOrgDashboard();
      switchOrgTab('panel-events');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (pubBtn) pubBtn.disabled = false;
      if (draftBtn) draftBtn.disabled = false;
    }
  }

  document.getElementById('create-event-form')?.addEventListener('submit', e => {
    e.preventDefault();
    submitCreateEvent('publish');
  });
  document.getElementById('save-draft-event-btn')?.addEventListener('click', () => submitCreateEvent('draft'));

  // QR Attendance Modal & Smart Scanner
  const qrModal = document.getElementById('qr-attendance-modal');
  const openQrScannerModal = (preferredEventId = null) => {
    document.getElementById('profile-dropdown')?.classList.remove('show');
    document.getElementById('qr-poster-more-menu')?.classList.remove('show');
    document.getElementById('qr-regen-confirm-box').style.display = 'none';
    const nameSearch = document.getElementById('org-qr-name-search');
    if (nameSearch) nameSearch.value = '';
    populateQrEventSelect(preferredEventId);
    renderQrNameSearchResults();
    renderOfflineBar();
    const resBanner = document.getElementById('org-qr-result');
    if (resBanner) resBanner.style.display = 'none';
    const camHelp = document.getElementById('qr-camera-help');
    if (camHelp) camHelp.style.display = 'none';
    openModal(qrModal);
    // Start camera automatically on open so staff do not need an extra tap on event day
    startOrgCameraScanner();
  };
  qrModal?.addEventListener('vh:modal-closed', () => {
    stopOrgCameraScanner();
    document.getElementById('qr-poster-more-menu')?.classList.remove('show');
  });
  document.getElementById('open-qr-attendance-btn')?.addEventListener('click', () => openQrScannerModal());
  document.getElementById('att-open-qr-btn')?.addEventListener('click', () => {
    const filterVal = document.getElementById('att-event-filter')?.value;
    openQrScannerModal(filterVal && filterVal !== 'all' ? Number(filterVal) : null);
  });
  document.getElementById('dropdown-qr-scanner')?.addEventListener('click', () => openQrScannerModal());
  document.getElementById('close-qr-attendance-btn')?.addEventListener('click', () => {
    stopOrgCameraScanner();
    closeModal(qrModal);
  });
  document.getElementById('qr-event-select')?.addEventListener('change', () => {
    updateEventQrPoster();
    renderQrNameSearchResults();
  });

  document.getElementById('org-qr-name-search')?.addEventListener('input', renderQrNameSearchResults);
  document.getElementById('qr-sync-offline-btn')?.addEventListener('click', syncOfflineScanQueue);
  window.addEventListener('online', () => {
    renderOfflineBar();
    syncOfflineScanQueue();
  });
  window.addEventListener('offline', renderOfflineBar);

  // Poster Print & More Menu + Confirmation before Regenerate QR
  const posterMoreBtn = document.getElementById('qr-poster-more-btn');
  const posterMoreMenu = document.getElementById('qr-poster-more-menu');
  posterMoreBtn?.addEventListener('click', e => {
    e.stopPropagation();
    const isOpen = posterMoreMenu?.classList.toggle('show');
    posterMoreBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
  document.addEventListener('click', () => {
    posterMoreMenu?.classList.remove('show');
    posterMoreBtn?.setAttribute('aria-expanded', 'false');
  });

  document.getElementById('print-event-qr-poster-btn')?.addEventListener('click', () => {
    posterMoreMenu?.classList.remove('show');
    document.body.classList.add('printing-qr-poster');
    window.print();
    setTimeout(() => document.body.classList.remove('printing-qr-poster'), 300);
  });
  document.getElementById('download-event-qr-png-btn')?.addEventListener('click', async () => {
    posterMoreMenu?.classList.remove('show');
    const eventId = Number(document.getElementById('qr-event-select')?.value);
    if (!eventId) return;
    try {
      await downloadAuthenticatedFile(`/api/qr/event/${eventId}.png?download=1`, 'image/png', `event-${eventId}-checkin-qr.png`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('download-event-qr-svg-btn')?.addEventListener('click', async () => {
    posterMoreMenu?.classList.remove('show');
    const eventId = Number(document.getElementById('qr-event-select')?.value);
    if (!eventId) return;
    try {
      await downloadAuthenticatedFile(`/api/qr/event/${eventId}.svg?download=1`, 'image/svg+xml', `event-${eventId}-checkin-qr.svg`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('regenerate-event-qr-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    posterMoreMenu?.classList.remove('show');
    const confirmBox = document.getElementById('qr-regen-confirm-box');
    if (confirmBox) confirmBox.style.display = 'block';
  });
  document.getElementById('qr-regen-cancel-btn')?.addEventListener('click', () => {
    const confirmBox = document.getElementById('qr-regen-confirm-box');
    if (confirmBox) confirmBox.style.display = 'none';
  });
  document.getElementById('qr-regen-confirm-btn')?.addEventListener('click', async () => {
    const eventId = Number(document.getElementById('qr-event-select')?.value);
    const confirmBox = document.getElementById('qr-regen-confirm-box');
    if (confirmBox) confirmBox.style.display = 'none';
    if (!eventId) return;
    try {
      await apiFetch(`/api/org/events/${eventId}/regenerate-qr`, { method: 'POST', body: JSON.stringify({}) });
      showToast('Event QR regenerated. Previously printed posters are now invalidated.', 'success');
      await loadOrgDashboard();
      populateQrEventSelect(eventId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('org-start-camera-btn')?.addEventListener('click', startOrgCameraScanner);
  document.getElementById('org-stop-camera-btn')?.addEventListener('click', stopOrgCameraScanner);
  document.getElementById('org-qr-scan-btn')?.addEventListener('click', () => submitOrgQrAttendance('auto'));

  // Applicant Drawer
  const drawerOverlay = document.getElementById('applicant-drawer-overlay');
  document.getElementById('close-applicant-drawer-btn')?.addEventListener('click', () => {
    drawerOverlay?.classList.remove('open');
    drawerOverlay?.setAttribute('aria-hidden', 'true');
  });
  drawerOverlay?.addEventListener('click', e => {
    if (e.target === drawerOverlay) {
      drawerOverlay.classList.remove('open');
      drawerOverlay.setAttribute('aria-hidden', 'true');
    }
  });

  // Evidence Modal
  const evidenceModal = document.getElementById('evidence-modal');
  document.getElementById('close-evidence-btn')?.addEventListener('click', () => closeModal(evidenceModal));
  document.getElementById('verify-confirm-btn')?.addEventListener('click', async () => {
    if (!reviewingApp) return;
    try {
      await apiFetch(`/api/org/applications/${reviewingApp.application_id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          action: 'verify_and_confirm',
          note: document.getElementById('review-note').value.trim()
        })
      });
      closeModal(evidenceModal);
      showToast('Volunteer ID approved and application confirmed.', 'success');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('decline-id-btn')?.addEventListener('click', async () => {
    if (!reviewingApp) return;
    try {
      await apiFetch(`/api/org/applications/${reviewingApp.application_id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          action: 'decline_id',
          rejection_preset: document.getElementById('decline-preset').value,
          note: document.getElementById('review-note').value.trim()
        })
      });
      closeModal(evidenceModal);
      showToast('ID declined with feedback.', 'info');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Permit Modal
  const permitModal = document.getElementById('permit-modal');
  const openPermitModal = () => {
    document.getElementById('profile-dropdown')?.classList.remove('show');
    openModal(permitModal);
  };
  document.getElementById('open-permit-btn')?.addEventListener('click', openPermitModal);
  document.getElementById('permit-header-btn')?.addEventListener('click', openPermitModal);
  document.getElementById('profile-permit-btn')?.addEventListener('click', openPermitModal);
  document.getElementById('banner-submit-permit-btn')?.addEventListener('click', openPermitModal);
  document.getElementById('close-permit-modal')?.addEventListener('click', () => closeModal(permitModal));
  document.getElementById('permit-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const file = document.getElementById('permit-file').files?.[0];
    if (!file) return showToast('Select a permit file first.', 'error');
    try {
      const compressed = await compressImageIfNeeded(file);
      const fd = new FormData();
      fd.append('doc_type', 'org_permit');
      fd.append('id_label', document.getElementById('permit-label').value.trim() || 'Organization Permit');
      fd.append('document', compressed);
      await uploadWithProgress('/api/evidence/upload', fd);
      closeModal(permitModal);
      document.getElementById('permit-form').reset();
      showToast('Permit uploaded for moderator verification.', 'success');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Team Access Add Form
  document.getElementById('org-team-add-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const name = document.getElementById('team-name').value.trim();
    const role = document.getElementById('team-role').value;
    const email = document.getElementById('team-email').value.trim();
    const password = document.getElementById('team-password').value;
    try {
      await apiFetch('/api/org/team', {
        method: 'POST',
        body: JSON.stringify({ name, role, email, password })
      });
      document.getElementById('org-team-add-form').reset();
      showToast('Team member added.', 'success');
      await loadOrgDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Report Volunteer Modal
  const reportModal = document.getElementById('org-report-modal');
  document.getElementById('close-org-report-btn')?.addEventListener('click', () => closeModal(reportModal));
  document.getElementById('org-report-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          target_type: 'volunteer',
          target_id: Number(document.getElementById('org-report-target-id').value),
          category: document.getElementById('org-report-category').value,
          description: document.getElementById('org-report-desc').value.trim()
        })
      });
      closeModal(reportModal);
      document.getElementById('org-report-form').reset();
      showToast('Volunteer report submitted to moderators.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  await loadOrgDashboard();
});

async function loadOrgDashboard() {
  try {
    orgData = await apiFetch('/api/org/dashboard');
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      window.location.href = 'login.html';
      return;
    }
    showToast(err.message, 'error');
    return;
  }

  const u = orgData.user;
  const isScanner = u.team_role === 'scanner';
  document.getElementById('scanner-role-banner').style.display = isScanner ? 'block' : 'none';
  document.getElementById('create-event-btn').style.display = isScanner ? 'none' : '';
  document.getElementById('events-tab-create-btn').style.display = isScanner ? 'none' : '';
  document.getElementById('nav-tab-profile').style.display = isScanner ? 'none' : '';
  document.getElementById('nav-tab-team').style.display = isScanner ? 'none' : '';

  if (isScanner && ['panel-org-profile', 'panel-team'].includes(activeTabId)) {
    switchOrgTab('panel-attendance');
  }

  document.getElementById('org-workspace-title').textContent = u.org_name || 'Organization Workspace';
  document.getElementById('org-workspace-subtitle').textContent =
    u.headline || 'Review verified volunteers, publish opportunities, and record QR attendance.';

  renderOrgAvatars(u);
  populateOrgProfileForm(u);
  renderVerificationBannerAndPermitTracker();
  renderOnboardingChecklist();

  const stats = orgData.stats || {};
  document.getElementById('stat-active-events').textContent = stats.activeEvents ?? 0;
  document.getElementById('stat-pending-applicants').textContent = stats.pendingApplicants ?? 0;
  document.getElementById('stat-hours-verified').textContent = `${stats.hoursVerified ?? 0} hrs`;
  document.getElementById('trend-active-events').textContent = `+${stats.activeEventsDelta ?? 0} this week`;
  document.getElementById('trend-pending-applicants').textContent = `+${stats.pendingApplicantsDelta ?? 0} this week`;
  document.getElementById('trend-hours-verified').textContent = `+${stats.hoursVerifiedDelta ?? 0} hrs this week`;

  renderSuspensionBanner();
  renderNotifications();
  populateEventFilters();
  renderOverviewTable(document.getElementById('org-search-input')?.value || '');
  renderEventsGrid();
  renderAttendanceSystem();
  renderTeamAndAuditTab();
  renderOfflineBar();
  if (navigator.onLine && getOfflineScanQueue().length > 0) {
    syncOfflineScanQueue();
  }
}

function renderOrgAvatars(u) {
  const initial = (u.org_name || 'O')[0].toUpperCase();
  const topAvatar = document.getElementById('top-org-avatar');
  const topName = document.getElementById('top-org-name');
  const preview = document.getElementById('org-avatar-preview');
  const removeBtn = document.getElementById('org-remove-avatar-btn');
  const qrPosterAvatar = document.getElementById('qr-poster-org-avatar');
  const qrPosterName = document.getElementById('qr-poster-org-name');

  const displayName = u.team_member_name ? `${u.org_name || 'Org'} (${u.team_member_name})` : u.org_name || 'Organization';
  if (topName) topName.textContent = displayName;
  if (qrPosterName) qrPosterName.textContent = u.org_name || 'Organization';

  [topAvatar, preview, qrPosterAvatar].forEach(node => node && clearNode(node));

  if (u.avatar_url) {
    const cacheUrl = `${u.avatar_url}?v=${Date.now()}`;
    [topAvatar, preview, qrPosterAvatar].forEach(node => {
      node?.appendChild(el('img', { src: cacheUrl, alt: u.org_name || 'Org logo', referrerPolicy: 'no-referrer' }));
    });
    if (removeBtn) removeBtn.style.display = 'inline-flex';
  } else {
    [topAvatar, preview, qrPosterAvatar].forEach(node => {
      if (node) node.textContent = initial;
    });
    if (removeBtn) removeBtn.style.display = 'none';
  }
}

function populateOrgProfileForm(u) {
  document.getElementById('org-prof-name').value = u.org_name || '';
  document.getElementById('org-prof-contact').value = u.contact_person || '';
  document.getElementById('org-prof-phone').value = u.phone || '';
  document.getElementById('org-prof-address').value = u.org_address || '';
  document.getElementById('org-prof-headline').value = u.headline || '';
  document.getElementById('org-prof-website').value = u.website_url || '';
  document.getElementById('org-prof-contact-email').value = u.contact_email || '';
  document.getElementById('org-prof-facebook').value = u.social_facebook || '';
  document.getElementById('org-prof-instagram').value = u.social_instagram || '';
  document.getElementById('org-prof-availability').value = u.availability || '';
  document.getElementById('org-prof-bio').value = u.bio || '';

  const bioCounter = document.getElementById('org-bio-counter');
  if (bioCounter) bioCounter.textContent = `${(u.bio || '').length} / 1200`;

  const areasSource = u.operating_areas || u.location_city || '';
  selectedAreaTags = areasSource
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  renderAreaTags();

  const availText = u.availability || '';
  document.querySelectorAll('#org-sched-days input').forEach(cb => {
    cb.checked = availText.includes(cb.value);
  });

  setProfileDirty(false);
}

function renderVerificationBannerAndPermitTracker() {
  const permit = orgData.permitDoc;
  const status = permit ? permit.review_status : 'unverified';

  const permitBadgeWrap = document.getElementById('org-permit-badge');
  clearNode(permitBadgeWrap);
  permitBadgeWrap.appendChild(statusBadge(status));

  const permitInfo = document.getElementById('permit-current-info');
  if (permit) {
    permitInfo.style.display = 'block';
    permitInfo.textContent = `Current permit: ${permit.id_label || 'Organization Permit'} (${permit.review_status})`;
  } else {
    permitInfo.style.display = 'none';
  }

  const banner = document.getElementById('org-verify-banner');
  const titleEl = document.getElementById('org-verify-title');
  const descEl = document.getElementById('org-verify-desc');
  const btnEl = document.getElementById('banner-submit-permit-btn');
  if (banner && orgData.user.team_role !== 'scanner') {
    if (status === 'verified') {
      banner.style.display = 'none';
    } else if (status === 'pending' || status === 'resubmitted') {
      banner.style.display = 'flex';
      banner.className = 'vh-verify-alert is-pending';
      titleEl.textContent = 'Accreditation Permit Under Review';
      descEl.textContent = 'Our moderation team is reviewing your permit. You can still draft events while verification completes.';
      btnEl.textContent = 'View Permit';
    } else if (status === 'rejected') {
      banner.style.display = 'flex';
      banner.className = 'vh-verify-alert is-rejected';
      titleEl.textContent = 'Permit Needs Resubmission';
      descEl.textContent = permit?.review_note
        ? `Feedback: ${permit.review_note}. Upload an updated permit to unlock instant publishing.`
        : 'Please upload a clearer SEC, DTI, or Barangay permit document.';
      btnEl.textContent = 'Resubmit Permit';
    } else {
      banner.style.display = 'flex';
      banner.className = 'vh-verify-alert';
      titleEl.textContent = "Your organization isn't verified yet";
      descEl.textContent = 'Submit your accreditation permit to publish events immediately without moderator hold.';
      btnEl.textContent = 'Submit Permit';
    }
  } else if (banner) {
    banner.style.display = 'none';
  }

  // 3-step visual permit tracker
  const stepper = document.getElementById('permit-stepper');
  const trackerNote = document.getElementById('permit-tracker-note');
  if (stepper) {
    clearNode(stepper);
    const step1Done = Boolean(permit);
    const step2Done = status === 'verified' || status === 'rejected';
    const step2Active = status === 'pending' || status === 'resubmitted';
    const step3Done = status === 'verified';
    const step3Rejected = status === 'rejected';

    const makeStep = (num, label, cls) =>
      el('div', { class: `vh-permit-step ${cls}` }, [
        el('span', { class: 'vh-step-dot', text: cls === 'is-done' ? '✓' : String(num) }),
        el('span', { text: label })
      ]);

    stepper.appendChild(makeStep(1, step1Done ? 'Permit Submitted' : '1. Not Submitted', step1Done ? 'is-done' : 'is-active'));
    stepper.appendChild(makeStep(2, '2. Under Review', step2Done ? 'is-done' : step2Active ? 'is-active' : ''));
    stepper.appendChild(
      makeStep(
        3,
        step3Done ? '3. Approved & Verified' : step3Rejected ? '3. Rejected — Action Needed' : '3. Approved / Decision',
        step3Done ? 'is-done' : step3Rejected ? 'is-error' : ''
      )
    );
  }
  if (trackerNote) {
    if (status === 'verified') {
      trackerNote.textContent = `Verified: ${permit.id_label || 'Organization Permit'} is approved. Your events publish directly to volunteers.`;
    } else if (status === 'rejected') {
      trackerNote.textContent = `Rejection reason: ${permit.review_note || permit.rejection_preset || 'See moderator feedback and upload a clearer copy.'}`;
    } else if (status === 'pending' || status === 'resubmitted') {
      trackerNote.textContent = `Submitted "${permit.id_label || 'Organization Permit'}" on ${formatShortDate(permit.uploaded_at)}. Review is in progress.`;
    } else {
      trackerNote.textContent = 'No permit uploaded yet. Upload a clear scan or photo of your SEC, DTI, or Barangay permit.';
    }
  }
}

function renderOnboardingChecklist() {
  const card = document.getElementById('org-onboarding-checklist');
  if (!card || orgData?.user?.team_role === 'scanner' || checklistHidden) {
    if (card) card.style.display = 'none';
    return;
  }

  const u = orgData.user;
  const profileComplete = Boolean(u.bio && (u.operating_areas || u.location_city) && u.headline);
  const permitDone = Boolean(orgData.permitDoc);
  const eventCreated = (orgData.events || []).length > 0;
  const volunteerConfirmed = (orgData.applicants || []).some(a => ['confirmed', 'completed'].includes(a.application_status));

  const steps = [
    {
      num: 1,
      label: 'Complete profile',
      done: profileComplete,
      onClick: () => switchOrgTab('panel-org-profile')
    },
    {
      num: 2,
      label: 'Submit permit',
      done: permitDone,
      onClick: () => openModal(document.getElementById('permit-modal'))
    },
    {
      num: 3,
      label: 'Create first event',
      done: eventCreated,
      onClick: () => {
        resetEventModalForm();
        openModal(document.getElementById('event-modal'));
      }
    },
    {
      num: 4,
      label: 'Confirm volunteers',
      done: volunteerConfirmed,
      onClick: () => {
        overviewAppFilter = 'pending';
        syncOverviewChipHighlight();
        renderOverviewTable(document.getElementById('org-search-input')?.value || '');
      }
    }
  ];

  const completedCount = steps.filter(s => s.done).length;
  card.style.display = 'block';
  document.getElementById('checklist-progress-label').textContent = `${completedCount} of 4 completed`;
  document.getElementById('checklist-bar-fill').style.width = `${(completedCount / 4) * 100}%`;
  document.getElementById('dismiss-checklist-btn').style.display = completedCount === 4 ? 'inline-flex' : 'none';

  const container = document.getElementById('checklist-steps');
  clearNode(container);
  for (const st of steps) {
    container.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: `vh-step-item ${st.done ? 'is-done' : ''}`,
          onClick: st.onClick
        },
        [
          el('span', { style: 'display: inline-flex; align-items: center; gap: 0.5rem;' }, [
            el('span', { class: 'vh-step-dot', text: st.done ? '✓' : String(st.num) }),
            el('span', { style: 'font-weight: 600;', text: `${st.num}. ${st.label}` })
          ]),
          el('span', { style: 'font-size: 0.78rem;', text: st.done ? 'Done' : 'Go →' })
        ]
      )
    );
  }
}

function syncOverviewChipHighlight() {
  document.querySelectorAll('#overview-filter-chips .vh-filter-chip').forEach(chip => {
    if (chip.dataset.appFilter) {
      chip.classList.toggle('active', chip.dataset.appFilter === overviewAppFilter);
    } else if (chip.dataset.idFilter) {
      chip.classList.toggle('active', chip.dataset.idFilter === overviewIdFilter);
    }
  });
}

function renderSuspensionBanner() {
  const banner = document.getElementById('suspended-banner');
  if (orgData.user.account_status !== 'suspended') {
    banner.style.display = 'none';
    return;
  }
  banner.style.display = 'block';
  document.getElementById('suspended-reason').textContent = orgData.user.suspension_reason || 'Policy review';
  const area = document.getElementById('suspended-appeal-area');
  clearNode(area);
  if (orgData.appeal) {
    area.appendChild(el('span', { text: `Appeal status: ${orgData.appeal.status}` }));
  } else {
    const input = el('input', { type: 'text', placeholder: 'Appeal message...', style: 'max-width: 420px; margin-right: 0.5rem;' });
    const btn = el('button', {
      type: 'button',
      class: 'btn btn-blue btn-sm',
      text: 'Submit Appeal',
      onClick: async () => {
        try {
          await apiFetch('/api/appeals', { method: 'POST', body: JSON.stringify({ message: input.value.trim() }) });
          showToast('Appeal submitted.', 'success');
          await loadOrgDashboard();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
    area.appendChild(input);
    area.appendChild(btn);
  }
}

function renderNotifications() {
  const list = document.getElementById('notif-list');
  const countBadge = document.getElementById('notif-count');
  clearNode(list);
  const notifs = orgData.notifications || [];
  const unread = notifs.filter(n => !n.is_read).length;
  countBadge.textContent = unread;
  countBadge.style.display = unread > 0 ? 'inline-block' : 'none';

  if (notifs.length === 0) {
    list.appendChild(el('p', { style: 'padding: 0.75rem 0; color: var(--text-muted); font-size: 0.88rem;', text: 'No notifications yet.' }));
    return;
  }
  for (const n of notifs) {
    const targetTab =
      n.type?.includes('attendance') || n.type?.includes('hours')
        ? 'panel-attendance'
        : n.type?.includes('event')
        ? 'panel-events'
        : n.type?.includes('verification')
        ? 'panel-org-profile'
        : 'panel-overview';

    list.appendChild(
      el(
        'button',
        {
          type: 'button',
          style: `display: block; width: 100%; text-align: left; background: none; border: none; border-bottom: 1px solid var(--light-gray); padding: 0.65rem 0.15rem; cursor: pointer; font-family: inherit; font-size: 0.86rem; ${n.is_read ? 'opacity: 0.75;' : 'font-weight: 600;'}`,
          onClick: () => {
            document.getElementById('notif-dropdown')?.classList.remove('show');
            switchOrgTab(targetTab);
          }
        },
        [
          el('div', { style: 'color: var(--text-dark);', text: n.message }),
          el('div', { class: 'tabular-nums', style: 'font-size: 0.76rem; color: var(--text-muted); margin-top: 0.2rem;', text: formatShortDate(n.created_at) })
        ]
      )
    );
  }
}

function populateEventFilters() {
  const events = orgData?.events || [];
  ['overview-event-filter', 'att-event-filter'].forEach(selId => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prev = sel.value || 'all';
    clearNode(sel);
    sel.appendChild(el('option', { value: 'all', text: 'All events' }));
    for (const ev of events) {
      sel.appendChild(el('option', { value: String(ev.id), text: ev.title }));
    }
    sel.value = Array.from(sel.options).some(o => o.value === prev) ? prev : 'all';
  });
}

function openApplicantDrawer(app) {
  const overlay = document.getElementById('applicant-drawer-overlay');
  const body = document.getElementById('applicant-drawer-body');
  if (!overlay || !body) return;
  clearNode(body);

  const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim() || 'Volunteer';
  const skills = (app.volunteer_skills || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const isScanner = orgData?.user?.team_role === 'scanner';

  body.appendChild(
    el('div', { style: 'display: flex; align-items: center; gap: 0.9rem; margin-bottom: 1rem;' }, [
      el('div', { class: 'vh-avatar-lg', style: 'width: 60px; height: 60px; font-size: 1.35rem;' }, [
        app.volunteer_avatar_url
          ? el('img', { src: app.volunteer_avatar_url, alt: fullName, referrerPolicy: 'no-referrer' })
          : document.createTextNode(fullName[0].toUpperCase())
      ]),
      el('div', {}, [
        el('h2', { id: 'drawer-vol-name', class: 'vh-drawer-title', style: 'margin: 0; font-size: 1.35rem;', text: fullName }),
        app.volunteer_headline ? el('div', { style: 'color: var(--text-muted); font-size: 0.9rem;', text: app.volunteer_headline }) : null,
        el('div', { style: 'display: flex; gap: 0.45rem; flex-wrap: wrap; margin-top: 0.35rem;' }, [
          statusBadge(app.verification_status),
          statusBadge(app.application_status)
        ])
      ])
    ])
  );

  body.appendChild(
    el('div', { class: 'vh-kpi-strip', style: 'grid-template-columns: repeat(2, 1fr); margin-bottom: 1rem;' }, [
      el('div', { class: 'vh-kpi-cell' }, [
        el('div', { class: 'vh-kpi-label', text: 'Past Verified Hours' }),
        el('div', { class: 'vh-kpi-value', text: `${app.past_hours || 0} hrs` })
      ]),
      el('div', { class: 'vh-kpi-cell' }, [
        el('div', { class: 'vh-kpi-label', text: 'Events Completed' }),
        el('div', { class: 'vh-kpi-value', text: String(app.past_events_count || 0) })
      ])
    ])
  );

  body.appendChild(
    el('div', { class: 'vh-profile-section', style: 'margin-bottom: 1rem;' }, [
      el('h3', { text: 'Application & Contact Info' }),
      el('div', { style: 'font-size: 0.9rem; display: grid; gap: 0.35rem;' }, [
        el('div', { text: `Applied For: ${app.event_title} (${app.interest_role || 'General Volunteer'})` }),
        el('div', { text: `Phone: ${app.phone || '—'}` }),
        el('div', { text: `Email: ${app.email || '—'}` }),
        app.volunteer_city ? el('div', { text: `City: ${app.volunteer_city}` }) : null,
        app.volunteer_availability ? el('div', { text: `Availability: ${app.volunteer_availability}` }) : null
      ])
    ])
  );

  if (skills.length > 0) {
    body.appendChild(
      el('div', { class: 'vh-profile-section', style: 'margin-bottom: 1rem;' }, [
        el('h3', { text: 'Skills & Strengths' }),
        el('div', { style: 'display: flex; flex-wrap: wrap; gap: 0.4rem;' }, skills.map(s => el('span', { class: 'vh-tag-pill', text: s })))
      ])
    );
  }

  if (app.volunteer_bio) {
    body.appendChild(
      el('div', { class: 'vh-profile-section', style: 'margin-bottom: 1rem;' }, [
        el('h3', { text: 'Volunteer Bio' }),
        el('p', { style: 'font-size: 0.9rem; margin: 0;', text: app.volunteer_bio })
      ])
    );
  }

  if (!isScanner && app.application_status === 'pending') {
    body.appendChild(
      el('div', { style: 'display: flex; gap: 0.5rem; flex-wrap: wrap;' }, [
        app.canViewEvidence
          ? el('button', {
              type: 'button',
              class: 'btn btn-blue btn-sm',
              text: 'View ID',
              onClick: () => {
                overlay.classList.remove('open');
                openEvidenceReviewModal(app);
              }
            })
          : null,
        el('button', {
          type: 'button',
          class: 'btn btn-blue btn-sm',
          disabled: app.verification_status !== 'verified',
          text: 'Approve & Confirm',
          onClick: async () => {
            try {
              await apiFetch(`/api/org/applications/${app.application_id}/review`, {
                method: 'POST',
                body: JSON.stringify({ action: 'confirm' })
              });
              overlay.classList.remove('open');
              showToast('Volunteer confirmed.', 'success');
              await loadOrgDashboard();
            } catch (err) {
              showToast(err.message, 'error');
            }
          }
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          text: 'Decline',
          onClick: async () => {
            try {
              await apiFetch(`/api/org/applications/${app.application_id}/review`, {
                method: 'POST',
                body: JSON.stringify({ action: 'decline' })
              });
              overlay.classList.remove('open');
              showToast('Application declined.', 'info');
              await loadOrgDashboard();
            } catch (err) {
              showToast(err.message, 'error');
            }
          }
        })
      ])
    );
  }

  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
}

function renderOverviewTable(query = '') {
  const q = query.trim().toLowerCase();
  const tbody = document.getElementById('applicants-tbody');
  clearNode(tbody);
  const isScanner = orgData?.user?.team_role === 'scanner';

  const applicants = (orgData?.applicants || []).filter(a => {
    if (overviewEventFilter !== 'all' && String(a.event_id) !== overviewEventFilter) return false;
    if (overviewAppFilter !== 'all' && a.application_status !== overviewAppFilter) return false;
    if (overviewIdFilter === 'verified' && a.verification_status !== 'verified') return false;
    if (overviewIdFilter === 'unverified' && a.verification_status === 'verified') return false;
    if (!q) return true;
    return (
      `${a.first_name} ${a.last_name}`.toLowerCase().includes(q) ||
      a.event_title.toLowerCase().includes(q) ||
      (a.interest_role || '').toLowerCase().includes(q) ||
      a.application_status.toLowerCase().includes(q)
    );
  });

  if (applicants.length === 0) {
    const emptyWrap = el('div', { style: 'padding: 1rem 0;' }, [
      el('p', {
        style: 'margin-bottom: 0.75rem; font-size: 0.94rem;',
        text:
          (orgData?.events || []).length === 0
            ? 'No volunteer applications yet. Create an event to start receiving applicants.'
            : 'No volunteer applications match the active filters.'
      }),
      (orgData?.events || []).length === 0 && !isScanner
        ? el('button', {
            type: 'button',
            class: 'btn btn-blue btn-sm',
            text: '+ Create Event',
            onClick: () => {
              resetEventModalForm();
              openModal(document.getElementById('event-modal'));
            }
          })
        : null
    ]);
    tbody.appendChild(el('tr', {}, [el('td', { colspan: '7', class: 'empty-state' }, [emptyWrap])]));
    return;
  }

  for (const app of applicants) {
    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
    const actionCell = el('td', {}, [
      el('div', { style: 'display: flex; gap: 0.35rem; flex-wrap: wrap;' }, [
        app.canViewEvidence
          ? el('button', {
              type: 'button',
              class: 'btn btn-outline btn-sm',
              text: 'View ID',
              onClick: () => openEvidenceReviewModal(app)
            })
          : null,
        !isScanner && app.application_status === 'pending'
          ? el('button', {
              type: 'button',
              class: 'btn btn-blue btn-sm',
              disabled: app.verification_status !== 'verified',
              title: app.verification_status !== 'verified' ? 'Review ID first or wait for verification before approving' : 'Approve verified volunteer',
              text: 'Approve',
              onClick: async () => {
                try {
                  await apiFetch(`/api/org/applications/${app.application_id}/review`, {
                    method: 'POST',
                    body: JSON.stringify({ action: 'confirm' })
                  });
                  showToast('Volunteer approved and confirmed.', 'success');
                  await loadOrgDashboard();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          : null,
        !isScanner && app.application_status === 'pending'
          ? el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              text: 'Decline',
              onClick: async () => {
                try {
                  await apiFetch(`/api/org/applications/${app.application_id}/review`, {
                    method: 'POST',
                    body: JSON.stringify({ action: 'decline' })
                  });
                  showToast('Application declined.', 'info');
                  await loadOrgDashboard();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          : null,
        !isScanner && app.application_status === 'confirmed'
          ? el('button', {
              type: 'button',
              class: 'btn btn-blue btn-sm',
              text: `Log ${app.hours_credit || 4} hrs`,
              onClick: async () => {
                try {
                  await apiFetch(`/api/org/applications/${app.application_id}/review`, {
                    method: 'POST',
                    body: JSON.stringify({ action: 'complete', hours: app.hours_credit || 4 })
                  });
                  showToast('Volunteer hours logged.', 'success');
                  await loadOrgDashboard();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          : null,
        el('button', {
          type: 'button',
          class: 'btn btn-outline-muted btn-sm',
          text: 'Report',
          onClick: () => {
            document.getElementById('org-report-target-id').value = String(app.volunteer_id);
            document.getElementById('org-report-target-label').textContent = `Reporting Volunteer: ${fullName}`;
            openModal(document.getElementById('org-report-modal'));
          }
        })
      ])
    ]);

    const attendanceNote = app.checked_out_at
      ? `Checked out · ${app.logged_hours || 0} hrs`
      : app.checked_in_at
      ? `Checked in ${formatShortDate(app.checked_in_at)}`
      : null;

    const nameBtn = el('button', {
      type: 'button',
      style: 'background: none; border: none; padding: 0; font: inherit; font-weight: 700; color: var(--primary-blue); cursor: pointer; text-align: left;',
      text: fullName,
      onClick: () => openApplicantDrawer(app)
    });

    tbody.appendChild(
      el('tr', {}, [
        el('td', {}, [
          nameBtn,
          el('div', { style: 'font-size: 0.76rem; color: var(--text-muted);', text: `${app.past_hours || 0} past hrs` })
        ]),
        el('td', { text: app.event_title }),
        el('td', { text: app.interest_role || 'General' }),
        el('td', { class: 'tabular-nums', text: app.phone }),
        el('td', {}, [statusBadge(app.verification_status)]),
        el('td', {}, [
          statusBadge(app.application_status),
          attendanceNote
            ? el('div', { style: 'font-size: 0.76rem; color: var(--text-muted); margin-top: 0.25rem;', text: attendanceNote })
            : null
        ]),
        actionCell
      ])
    );
  }
}

function renderEventsGrid() {
  const eventsGrid = document.getElementById('org-events-grid');
  if (!eventsGrid || !orgData) return;
  clearNode(eventsGrid);
  const isScanner = orgData.user?.team_role === 'scanner';

  const events = (orgData.events || []).filter(ev => eventsFilter === 'all' || ev.visibility === eventsFilter);
  if (events.length === 0) {
    eventsGrid.appendChild(
      el('div', { class: 'empty-state', style: 'grid-column: 1 / -1;' }, [
        el('p', { style: 'margin-bottom: 0.65rem;', text: 'No events match this view yet.' }),
        !isScanner
          ? el('button', {
              type: 'button',
              class: 'btn btn-blue btn-sm',
              text: '+ Create Event',
              onClick: () => {
                resetEventModalForm();
                openModal(document.getElementById('event-modal'));
              }
            })
          : null
      ])
    );
    return;
  }

  for (const ev of events) {
    const photoInput = el('input', {
      type: 'file',
      accept: 'image/jpeg,image/png,image/webp',
      style: 'display: none;',
      onChange: async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const compressed = await compressImageIfNeeded(file, 1400, 0.85);
          const fd = new FormData();
          fd.append('image', compressed);
          await uploadWithProgress(`/api/events/${ev.id}/image`, fd);
          showToast('Event picture updated.', 'success');
          await loadOrgDashboard();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          e.target.value = '';
        }
      }
    });

    const dateDisplay = ev.end_time ? `${formatEventDateDisplay(ev.event_date)} – ${ev.end_time}` : formatEventDateDisplay(ev.event_date);

    eventsGrid.appendChild(
      el('div', { style: 'border: 1px solid var(--light-gray); padding: 1.15rem; border-radius: 6px; display: flex; flex-direction: column; gap: 0.45rem;' }, [
        ev.image_url
          ? el('img', { src: ev.image_url, alt: ev.title, class: 'vh-event-cover', referrerPolicy: 'no-referrer' })
          : null,
        el('div', { style: 'display: flex; justify-content: space-between; align-items: center;' }, [
          statusBadge(ev.visibility),
          el('span', {
            class: 'tabular-nums',
            style: 'font-size: 0.84rem; color: var(--text-muted);',
            text: `${ev.confirmed_count}/${ev.capacity} confirmed${ev.waitlist_enabled ? ' · Waitlist on' : ''}`
          })
        ]),
        el('h3', { style: 'margin: 0;', text: ev.title }),
        el('div', { class: 'meta-line' }, [
          el('span', { text: ev.schedule_type || 'On-site Shift' }),
          el('span', { text: '·' }),
          el('span', { text: ev.category }),
          el('span', { text: '·' }),
          el('span', { text: ev.location }),
          el('span', { text: '·' }),
          el('span', { class: 'tabular-nums', text: dateDisplay })
        ]),
        ev.skills_needed
          ? el('div', { style: 'font-size: 0.84rem; color: var(--text-muted);', text: `Skills: ${ev.skills_needed} · ${ev.hours_credit || 4} hrs credit` })
          : el('div', { style: 'font-size: 0.84rem; color: var(--text-muted);', text: `${ev.hours_credit || 4} service hours credit` }),
        ev.visibility === 'pending_approval'
          ? el('div', {
              style: 'font-size: 0.8rem; color: #92400e; background: #fef3c7; padding: 0.4rem 0.6rem; border-radius: 4px;',
              text: 'Awaiting moderator approval before appearing on the public feed (or upload & verify an organization permit).'
            })
          : null,
        el('div', { style: 'margin-top: 0.35rem; display: flex; gap: 0.45rem; flex-wrap: wrap;' }, [
          !isScanner ? photoInput : null,
          !isScanner
            ? el('button', {
                type: 'button',
                class: 'btn btn-outline-muted btn-sm',
                text: ev.image_url ? 'Change Photo' : 'Add Photo',
                onClick: () => photoInput.click()
              })
            : null,
          !isScanner && ev.visibility === 'draft'
            ? el('button', {
                type: 'button',
                class: 'btn btn-blue btn-sm',
                text: 'Publish Now',
                onClick: async () => {
                  try {
                    const res = await apiFetch(`/api/events/${ev.id}/publish`, { method: 'POST', body: JSON.stringify({}) });
                    showToast(
                      res.visibility === 'pending_approval'
                        ? 'Submitted for moderator approval.'
                        : 'Event is now active on the public feed!',
                      'success'
                    );
                    await loadOrgDashboard();
                  } catch (err) {
                    showToast(err.message, 'error');
                  }
                }
              })
            : null,
          ev.visibility === 'active'
            ? el('button', {
                type: 'button',
                class: 'btn btn-outline btn-sm',
                text: 'Scan / Poster',
                onClick: () => {
                  document.getElementById('qr-regen-confirm-box').style.display = 'none';
                  populateQrEventSelect(ev.id);
                  renderQrNameSearchResults();
                  renderOfflineBar();
                  openModal(document.getElementById('qr-attendance-modal'));
                  startOrgCameraScanner();
                }
              })
            : null
        ])
      ])
    );
  }
}

function updateBulkBar() {
  const bar = document.getElementById('att-bulk-bar');
  const countEl = document.getElementById('att-bulk-count');
  if (!bar || !countEl) return;
  const count = selectedRosterIds.size;
  countEl.textContent = `${count} selected`;
  bar.classList.toggle('show', count > 0);
}

async function performBulkAttendance(mode) {
  const ids = Array.from(selectedRosterIds);
  if (ids.length === 0) return;
  try {
    const res = await apiFetch('/api/org/attendance/bulk', {
      method: 'POST',
      body: JSON.stringify({ application_ids: ids, mode })
    });
    selectedRosterIds.clear();
    updateBulkBar();
    showToast(
      res.mode === 'check_in' ? `Checked in ${res.count} volunteers.` : `Checked out & credited hours for ${res.count} volunteers.`,
      'success'
    );
    await loadOrgDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function formatAttendanceMethod(method) {
  const map = {
    qr_scan: 'Volunteer QR Pass',
    event_qr: 'Event QR Poster',
    roster: 'Roster Desk',
    pass_code: 'Pass Code'
  };
  return map[method] || 'Roster Desk';
}

function formatAttendanceTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function parseEventStartEnd(ev) {
  const m = String(ev?.event_date || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const startHr = m[4] !== undefined ? Number(m[4]) : 8;
  const startMin = m[5] !== undefined ? Number(m[5]) : 0;
  const startDt = new Date(year, month, day, startHr, startMin);

  let endHr = 23;
  let endMin = 59;
  const em = String(ev?.end_time || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (em) {
    endHr = Number(em[1]);
    endMin = Number(em[2]);
  } else {
    const credit = Math.max(1, Number(ev?.hours_credit) || 4);
    const estEnd = new Date(startDt.getTime() + credit * 60 * 60 * 1000);
    endHr = estEnd.getHours();
    endMin = estEnd.getMinutes();
  }
  const endDt = new Date(year, month, day, endHr, endMin);
  return {
    ymd: `${m[1]}-${m[2]}-${m[3]}`,
    startDt,
    endDt: endDt.getTime() >= startDt.getTime() ? endDt : new Date(startDt.getTime() + 4 * 60 * 60 * 1000)
  };
}

function getEventTimingStatus(ev) {
  const parsed = parseEventStartEnd(ev);
  if (!parsed) return { code: 'upcoming', label: 'Upcoming', badgeCls: 'status-neutral', order: 2 };
  const now = new Date();
  const todayYmd = localTodayYmd();
  if (now.getTime() > parsed.endDt.getTime()) {
    return { code: 'ended', label: 'Ended', badgeCls: 'status-neutral', order: 3 };
  }
  if (now.getTime() >= parsed.startDt.getTime() && now.getTime() <= parsed.endDt.getTime()) {
    return { code: 'ongoing', label: 'Ongoing', badgeCls: 'status-verified', order: 0 };
  }
  if (parsed.ymd === todayYmd) {
    return { code: 'today', label: 'Today', badgeCls: 'status-pending', order: 1 };
  }
  return { code: 'upcoming', label: 'Upcoming', badgeCls: 'status-neutral', order: 2 };
}

function getEventCheckinWindowInfo(ev) {
  const parsed = parseEventStartEnd(ev);
  if (!parsed) return { state: 'open', label: 'Open now' };
  const openMs = parsed.startDt.getTime() - 2 * 60 * 60 * 1000;
  const closeMs = parsed.endDt.getTime() + 2 * 60 * 60 * 1000;
  const nowMs = Date.now();
  if (nowMs >= openMs && nowMs <= closeMs) {
    return { state: 'open', label: 'Open now' };
  }
  if (nowMs < openMs) {
    const diffMins = Math.max(1, Math.round((openMs - nowMs) / 60000));
    if (diffMins < 60) return { state: 'soon', label: `Opens in ${diffMins} min` };
    const diffHrs = Math.round(diffMins / 60);
    if (diffHrs < 24) return { state: 'soon', label: `Opens in ${diffHrs} hr${diffHrs === 1 ? '' : 's'}` };
    const diffDays = Math.round(diffHrs / 24);
    return { state: 'soon', label: `Opens in ${diffDays} day${diffDays === 1 ? '' : 's'}` };
  }
  return { state: 'closed', label: 'Window closed' };
}

function buildVolunteerPersonCell(app) {
  const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim() || 'Volunteer';
  const initial = (app.first_name || 'V')[0].toUpperCase();
  const volPassCode = `VOL-2026-${String(app.volunteer_id).padStart(4, '0')}`;
  const avatar = el('span', { class: 'vh-att-avatar' });
  if (app.volunteer_avatar_url) {
    avatar.appendChild(el('img', { src: app.volunteer_avatar_url, alt: fullName, referrerPolicy: 'no-referrer' }));
  } else {
    avatar.textContent = initial;
  }
  return el('div', { class: 'vh-att-person' }, [
    avatar,
    el('div', {}, [
      el('div', { class: 'vh-att-name', text: fullName }),
      el('div', { class: 'vh-att-sub', text: `${app.interest_role || 'General Volunteer'} · ${app.event_title}` }),
      el('div', { class: 'tabular-nums', style: 'font-size: 0.72rem; color: var(--text-muted);', text: volPassCode })
    ])
  ]);
}

async function performRosterAttendance(app, mode) {
  const passCode = `VOL-2026-${String(app.volunteer_id).padStart(4, '0')}`;
  try {
    const res = await apiFetch('/api/org/attendance/scan', {
      method: 'POST',
      body: JSON.stringify({
        event_id: app.event_id,
        code: passCode,
        mode,
        method: 'roster'
      })
    });
    showToast(
      res.action === 'check_in'
        ? `${res.volunteerName} checked in to "${res.eventTitle}".`
        : `${res.volunteerName} checked out (${res.hours} hrs credited).`,
      'success'
    );
    await loadOrgDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function deriveAttendanceState(app) {
  if (app.attendance_status === 'absent') return 'absent';
  if (app.checked_out_at || app.attendance_status === 'checked_out') return 'checked_out';
  if (app.checked_in_at || app.attendance_status === 'checked_in') return 'checked_in';
  return 'not_checked_in';
}

function setAttTabBadge(elId, count, actionNeeded) {
  const node = document.getElementById(elId);
  if (!node) return;
  node.textContent = String(count);
  node.classList.toggle('has-action', count > 0 && Boolean(actionNeeded));
}

function renderAttendanceSystem() {
  if (!orgData) return;
  const q = (document.getElementById('att-search-input')?.value || '').trim().toLowerCase();
  const eventFilter = document.getElementById('att-event-filter')?.value || 'all';
  const statusFilter = document.getElementById('att-status-filter')?.value || 'all';
  const dateFrom = document.getElementById('att-date-from')?.value || '';
  const dateTo = document.getElementById('att-date-to')?.value || '';

  const hasFilters = Boolean(q || eventFilter !== 'all' || statusFilter !== 'all' || dateFrom || dateTo);
  const clearBtn = document.getElementById('att-clear-filters-btn');
  if (clearBtn) clearBtn.style.display = hasFilters ? 'inline-flex' : 'none';

  const allApps = orgData.applicants || [];
  const allEvents = orgData.events || [];

  const rosterBase = allApps.filter(a => ['confirmed', 'completed'].includes(a.application_status));
  const logEvents = [];
  for (const a of rosterBase) {
    if (a.checked_in_at) logEvents.push({ ...a, logType: 'check_in', logTimestamp: a.checked_in_at });
    if (a.checked_out_at) logEvents.push({ ...a, logType: 'check_out', logTimestamp: a.checked_out_at });
  }
  logEvents.sort((a, b) => new Date(b.logTimestamp).getTime() - new Date(a.logTimestamp).getTime());

  const pendingCheckinOrOut = rosterBase.filter(a => {
    const st = deriveAttendanceState(a);
    return st === 'not_checked_in' || st === 'checked_in';
  }).length;
  const activeTodayCount = allEvents.filter(ev => {
    const t = getEventTimingStatus(ev);
    return t.code === 'ongoing' || t.code === 'today';
  }).length;

  setAttTabBadge('att-count-roster', rosterBase.length, pendingCheckinOrOut > 0);
  setAttTabBadge('att-count-schedule', allEvents.length, activeTodayCount > 0);
  setAttTabBadge('att-count-log', logEvents.length, false);

  const matchesFilter = row => {
    if (eventFilter !== 'all' && String(row.event_id) !== eventFilter) return false;
    const state = deriveAttendanceState(row);
    if (statusFilter !== 'all' && state !== statusFilter) return false;
    const evYmd = String(row.event_date || '').slice(0, 10);
    if (dateFrom && evYmd && evYmd < dateFrom) return false;
    if (dateTo && evYmd && evYmd > dateTo) return false;
    if (!q) return true;
    const fullName = `${row.first_name || ''} ${row.last_name || ''}`.toLowerCase();
    return (
      fullName.includes(q) ||
      (row.event_title || '').toLowerCase().includes(q) ||
      (row.interest_role || '').toLowerCase().includes(q) ||
      `vol-2026-${String(row.volunteer_id).padStart(4, '0')}`.includes(q)
    );
  };

  const rosterRows = rosterBase.filter(matchesFilter).sort((a, b) => {
    if (attSortField === 'hours') {
      const ha = Number(a.logged_hours || a.hours_credit || 4);
      const hb = Number(b.logged_hours || b.hours_credit || 4);
      return attSortAsc ? ha - hb : hb - ha;
    }
    const da = String(a.event_date || '');
    const db = String(b.event_date || '');
    return attSortAsc ? da.localeCompare(db) : db.localeCompare(da);
  });

  const rosterTbody = document.getElementById('att-roster-tbody');
  if (rosterTbody) {
    clearNode(rosterTbody);
    if (rosterRows.length === 0) {
      const emptyMsg =
        rosterBase.length === 0
          ? 'No confirmed volunteers yet.'
          : 'No attendance records match the current filters.';
      const emptySub =
        rosterBase.length === 0 && allEvents.length > 0
          ? 'Event Schedule lists your scheduled events, while the Attendance Roster only includes volunteers once their applications are confirmed.'
          : '';
      rosterTbody.appendChild(
        el('tr', {}, [
          el('td', { colspan: '6', class: 'empty-state' }, [
            el('div', { style: 'padding: 0.75rem 0;' }, [
              el('p', { style: 'margin-bottom: 0.3rem; font-weight: 600; color: var(--text-dark);', text: emptyMsg }),
              emptySub ? el('p', { style: 'margin-bottom: 0.75rem; font-size: 0.85rem;', text: emptySub }) : null,
              rosterBase.length === 0
                ? el('button', {
                    type: 'button',
                    class: 'btn btn-blue btn-sm',
                    text: 'Go to Applicants',
                    onClick: () => {
                      switchOrgTab('panel-overview');
                      document.getElementById('applicants-tbody')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                  })
                : null
            ])
          ])
        ])
      );
    } else {
      for (const app of rosterRows) {
        const creditHours = Number(app.hours_credit) || 4;
        const durationLabel = app.checked_out_at
          ? `${app.logged_hours || creditHours} Hours credited`
          : `${creditHours} Hours shift`;

        const state = deriveAttendanceState(app);
        let detailText = 'Not checked in yet';
        if (state === 'absent') {
          detailText = 'Marked absent';
        } else if (app.checked_out_at) {
          detailText = `In ${formatAttendanceTimestamp(app.checked_in_at)} · Out ${formatAttendanceTimestamp(app.checked_out_at)} · ${formatAttendanceMethod(app.attendance_method)}`;
        } else if (app.checked_in_at) {
          detailText = `Checked in ${formatAttendanceTimestamp(app.checked_in_at)} · ${formatAttendanceMethod(app.attendance_method)}`;
        }

        const actionWrap = el('div', { style: 'display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;' });
        if (state === 'absent') {
          actionWrap.appendChild(statusBadge('absent'));
          actionWrap.appendChild(
            el('button', {
              type: 'button',
              class: 'vh-att-btn vh-att-btn-primary',
              text: 'Check In',
              onClick: () => performRosterAttendance(app, 'check_in')
            })
          );
        } else if (!app.checked_in_at) {
          actionWrap.appendChild(
            el('button', {
              type: 'button',
              class: 'vh-att-btn vh-att-btn-primary',
              text: 'Check In',
              onClick: () => performRosterAttendance(app, 'check_in')
            })
          );
          actionWrap.appendChild(
            el('button', {
              type: 'button',
              class: 'vh-att-btn',
              style: 'color: var(--error-red); border-color: #fecaca;',
              text: 'Mark absent',
              onClick: async () => {
                try {
                  await apiFetch('/api/org/attendance/mark-absent', {
                    method: 'POST',
                    body: JSON.stringify({ application_id: app.application_id })
                  });
                  showToast('Volunteer marked absent.', 'info');
                  await loadOrgDashboard();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          );
        } else if (!app.checked_out_at) {
          actionWrap.appendChild(
            el('button', {
              type: 'button',
              class: 'vh-att-btn vh-att-btn-primary',
              text: `Check Out (${creditHours} hrs)`,
              onClick: () => performRosterAttendance(app, 'check_out')
            })
          );
        } else {
          actionWrap.appendChild(el('span', { class: 'status-label status-verified', text: `Completed · ${app.logged_hours || creditHours} hrs` }));
          actionWrap.appendChild(
            el('button', {
              type: 'button',
              class: 'vh-att-btn',
              text: app.certificate_issued_at ? 'View Certificate' : 'Issue Certificate',
              onClick: async () => {
                try {
                  const res = await apiFetch(`/api/org/attendance/${app.application_id}/certificate`, {
                    method: 'POST',
                    body: JSON.stringify({})
                  });
                  showToast(`Certificate ${res.certificate_code} ready!`, 'success');
                  window.open(res.url, '_blank', 'noopener');
                  await loadOrgDashboard();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          );
        }

        actionWrap.appendChild(
          el('button', {
            type: 'button',
            class: 'vh-att-btn',
            text: app.attendance_note ? 'Edit note' : 'Add note',
            onClick: () => {
              document.getElementById('att-note-app-id').value = String(app.application_id);
              document.getElementById('att-note-subtitle').textContent = `${app.first_name} ${app.last_name} · ${app.event_title}`;
              document.getElementById('att-note-input').value = app.attendance_note || '';
              openModal(document.getElementById('att-note-modal'));
            }
          })
        );

        const rowCb = el('input', {
          type: 'checkbox',
          class: 'att-row-check',
          'data-app-id': String(app.application_id),
          checked: selectedRosterIds.has(app.application_id),
          'aria-label': `Select ${app.first_name} ${app.last_name}`,
          onChange: e => {
            if (e.target.checked) selectedRosterIds.add(app.application_id);
            else selectedRosterIds.delete(app.application_id);
            updateBulkBar();
          }
        });

        rosterTbody.appendChild(
          el('tr', {}, [
            el('td', {}, [rowCb]),
            el('td', {}, [buildVolunteerPersonCell(app)]),
            el('td', { class: 'tabular-nums', text: formatEventDateDisplay(app.event_date) }),
            el('td', { class: 'tabular-nums', text: durationLabel }),
            el('td', { style: 'color: var(--text-muted);' }, [
              el('div', { text: detailText }),
              app.attendance_note
                ? el('div', { style: 'font-size: 0.78rem; color: var(--text-dark); margin-top: 0.2rem;', text: `Note: ${app.attendance_note}` })
                : null
            ]),
            el('td', {}, [actionWrap])
          ])
        );
      }
    }
    updateBulkBar();
  }

  // Event Schedule Table (sorted Today/Ongoing first, coverage bar + chips, Issue certificates on ended events)
  const scheduleTbody = document.getElementById('att-schedule-tbody');
  if (scheduleTbody) {
    clearNode(scheduleTbody);
    const filteredEvents = allEvents
      .filter(ev => {
        if (eventFilter !== 'all' && String(ev.id) !== eventFilter) return false;
        const evYmd = String(ev.event_date || '').slice(0, 10);
        if (dateFrom && evYmd && evYmd < dateFrom) return false;
        if (dateTo && evYmd && evYmd > dateTo) return false;
        if (!q) return true;
        return (
          (ev.title || '').toLowerCase().includes(q) ||
          (ev.category || '').toLowerCase().includes(q) ||
          (ev.location || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ta = getEventTimingStatus(a);
        const tb = getEventTimingStatus(b);
        if (ta.order !== tb.order) return ta.order - tb.order;
        if (ta.code === 'ended') return String(b.event_date || '').localeCompare(String(a.event_date || ''));
        return String(a.event_date || '').localeCompare(String(b.event_date || ''));
      });

    if (filteredEvents.length === 0) {
      scheduleTbody.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'empty-state', text: 'No events scheduled yet.' })]));
    } else {
      for (const ev of filteredEvents) {
        const evApps = rosterBase.filter(a => a.event_id === ev.id);
        const checkedOutCount = evApps.filter(a => Boolean(a.checked_out_at)).length;
        const checkedInOnlyCount = evApps.filter(a => Boolean(a.checked_in_at) && !a.checked_out_at).length;
        const checkedInTotal = evApps.filter(a => Boolean(a.checked_in_at)).length;
        const cap = Math.max(1, Number(ev.capacity) || 1);
        const outPct = Math.min(100, Math.round((checkedOutCount / cap) * 100));
        const inPct = Math.min(100 - outPct, Math.round((checkedInOnlyCount / cap) * 100));

        const timing = getEventTimingStatus(ev);
        const evThumb = el('span', { class: 'vh-att-avatar' });
        if (ev.image_url) {
          evThumb.appendChild(el('img', { src: ev.image_url, alt: ev.title, referrerPolicy: 'no-referrer' }));
        } else {
          evThumb.textContent = (ev.title || 'E')[0].toUpperCase();
        }

        const coverageCell = el('div', { class: 'vh-cov-wrap' }, [
          el('div', { class: 'vh-cov-track', title: `${checkedOutCount} checked out, ${checkedInOnlyCount} checked in of ${cap} capacity` }, [
            el('div', { class: 'vh-cov-fill-out', style: `width: ${outPct}%;` }),
            el('div', { class: 'vh-cov-fill-in', style: `width: ${inPct}%;` })
          ]),
          el('div', { class: 'vh-cov-chips' }, [
            el('span', { class: 'vh-cov-chip is-conf', text: `${ev.confirmed_count}/${ev.capacity} Confirmed` }),
            el('span', { class: 'vh-cov-chip is-in', text: `${checkedInTotal} Checked in` }),
            el('span', { class: 'vh-cov-chip is-out', text: `${checkedOutCount} Checked out` })
          ])
        ]);

        const actionBtns = [
          el('button', {
            type: 'button',
            class: 'vh-att-btn vh-att-btn-primary',
            text: 'Scan / Poster',
            onClick: () => {
              document.getElementById('qr-regen-confirm-box').style.display = 'none';
              populateQrEventSelect(ev.id);
              renderQrNameSearchResults();
              renderOfflineBar();
              openModal(document.getElementById('qr-attendance-modal'));
              startOrgCameraScanner();
            }
          })
        ];

        if (timing.code === 'ended') {
          const allIssued = checkedOutCount > 0 && evApps.filter(a => a.checked_out_at).every(a => a.certificate_issued_at);
          actionBtns.push(
            el('button', {
              type: 'button',
              class: 'vh-att-btn',
              text: allIssued ? 'Certificates issued' : 'Issue certificates',
              onClick: async () => {
                try {
                  const res = await apiFetch(`/api/org/events/${ev.id}/certificates`, {
                    method: 'POST',
                    body: JSON.stringify({})
                  });
                  if (res.issuedCount === 0) {
                    showToast(`All ${res.totalEligible} eligible certificates were already issued.`, 'info');
                  } else {
                    showToast(`Issued ${res.issuedCount} volunteer certificate${res.issuedCount === 1 ? '' : 's'}!`, 'success');
                  }
                  await loadOrgDashboard();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          );
        }

        scheduleTbody.appendChild(
          el('tr', {}, [
            el('td', {}, [
              el('div', { class: 'vh-att-person' }, [
                evThumb,
                el('div', {}, [
                  el('div', { class: 'vh-att-name', text: ev.title }),
                  el('div', { class: 'vh-att-sub', text: `${ev.category} · ${ev.location}` })
                ])
              ])
            ]),
            el('td', { class: 'tabular-nums' }, [
              el('div', { style: 'margin-bottom: 0.28rem;' }, [
                el('span', { class: `status-label ${timing.badgeCls}`, text: timing.label })
              ]),
              el('div', { text: ev.end_time ? `${formatEventDateDisplay(ev.event_date)} – ${ev.end_time}` : formatEventDateDisplay(ev.event_date) })
            ]),
            el('td', { class: 'tabular-nums', text: `${ev.hours_credit || 4} Hours` }),
            el('td', {}, [coverageCell]),
            el('td', {}, [el('div', { style: 'display: flex; gap: 0.4rem; flex-wrap: wrap;' }, actionBtns)])
          ])
        );
      }
    }
  }

  // Activity Log Table
  const logTbody = document.getElementById('att-log-tbody');
  if (logTbody) {
    clearNode(logTbody);
    const filteredLogs = logEvents.filter(matchesFilter);
    if (filteredLogs.length === 0) {
      logTbody.appendChild(el('tr', {}, [el('td', { colspan: '5', class: 'empty-state', text: 'No attendance check-in or check-out activity recorded yet.' })]));
    } else {
      for (const entry of filteredLogs) {
        const isOut = entry.logType === 'check_out';
        logTbody.appendChild(
          el('tr', {}, [
            el('td', {}, [buildVolunteerPersonCell(entry)]),
            el('td', { text: entry.event_title }),
            el('td', { text: formatAttendanceMethod(entry.attendance_method) }),
            el('td', { class: 'tabular-nums', text: formatAttendanceTimestamp(entry.logTimestamp) }),
            el('td', {}, [
              el('span', {
                class: `status-label ${isOut ? 'status-verified' : 'status-pending'}`,
                text: isOut ? `Checked Out · ${entry.logged_hours || entry.hours_credit || 4} hrs` : 'Checked In'
              })
            ])
          ])
        );
      }
    }
  }
}

function populatePrintSheetModal() {
  const sel = document.getElementById('print-sheet-event-select');
  if (!sel || !orgData) return;
  const prevFilter = document.getElementById('att-event-filter')?.value || 'all';
  clearNode(sel);
  const events = [...(orgData.events || [])].sort((a, b) => getEventTimingStatus(a).order - getEventTimingStatus(b).order);
  for (const ev of events) {
    sel.appendChild(el('option', { value: String(ev.id), text: `${ev.title} (${formatEventDateDisplay(ev.event_date)})` }));
  }
  sel.appendChild(el('option', { value: 'all', text: 'All Events (Combined Roster)' }));

  if (prevFilter && Array.from(sel.options).some(o => o.value === prevFilter)) {
    sel.value = prevFilter;
  } else if (events.length > 0) {
    sel.value = String(events[0].id);
  }
  updatePrintSheetSummary();
}

function updatePrintSheetSummary() {
  const sel = document.getElementById('print-sheet-event-select');
  const box = document.getElementById('print-sheet-summary');
  if (!sel || !box || !orgData) return;
  const val = sel.value;
  const roster = (orgData.applicants || []).filter(a => ['confirmed', 'completed'].includes(a.application_status));
  const matched = val === 'all' ? roster : roster.filter(a => String(a.event_id) === val);
  box.textContent =
    matched.length > 0
      ? `${matched.length} confirmed volunteer${matched.length === 1 ? '' : 's'} will be included with a blank Signature column.`
      : 'No confirmed volunteers in this event yet — printing will generate a blank sign-in sheet with signature lines.';
}

function buildPrintableAttendanceSheet() {
  const mount = document.getElementById('printable-attendance-sheet');
  const sel = document.getElementById('print-sheet-event-select');
  if (!mount || !sel || !orgData) return;
  clearNode(mount);

  const val = sel.value;
  const ev = val === 'all' ? null : (orgData.events || []).find(e => String(e.id) === val);
  const roster = (orgData.applicants || []).filter(a => ['confirmed', 'completed'].includes(a.application_status));
  const rows = val === 'all' ? roster : roster.filter(a => String(a.event_id) === val);

  mount.appendChild(el('h2', { style: 'margin-bottom: 0.15rem;', text: orgData.user?.org_name || 'Volunteer Hub Organization' }));
  mount.appendChild(
    el('div', { style: 'font-size: 0.95rem; font-weight: 700; margin-bottom: 0.2rem;', text: ev ? `Attendance Sign-Off Sheet: ${ev.title}` : 'Combined Volunteer Attendance Sign-Off Sheet' })
  );
  if (ev) {
    mount.appendChild(
      el('div', {
        style: 'font-size: 0.85rem; color: #475569;',
        text: `${ev.end_time ? `${formatEventDateDisplay(ev.event_date)} – ${ev.end_time}` : formatEventDateDisplay(ev.event_date)} · ${ev.location || ''}`
      })
    );
  }

  const tbody = el('tbody');
  const minRows = Math.max(rows.length, 8);
  for (let i = 0; i < minRows; i++) {
    const app = rows[i];
    if (app) {
      const pass = `VOL-2026-${String(app.volunteer_id).padStart(4, '0')}`;
      tbody.appendChild(
        el('tr', {}, [
          el('td', { text: String(i + 1) }),
          el('td', { text: `${app.first_name || ''} ${app.last_name || ''}`.trim() }),
          el('td', { text: app.interest_role || 'General Volunteer' }),
          el('td', { class: 'tabular-nums', text: pass }),
          el('td', { text: app.checked_in_at ? formatAttendanceTimestamp(app.checked_in_at) : '' }),
          el('td', { text: app.checked_out_at ? formatAttendanceTimestamp(app.checked_out_at) : '' }),
          el('td', { style: 'min-width: 150px; height: 28px;' })
        ])
      );
    } else {
      tbody.appendChild(
        el('tr', {}, [
          el('td', { text: String(i + 1) }),
          el('td'),
          el('td'),
          el('td'),
          el('td'),
          el('td'),
          el('td', { style: 'min-width: 150px; height: 28px;' })
        ])
      );
    }
  }

  mount.appendChild(
    el('table', { class: 'vh-print-sheet-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '#' }),
          el('th', { text: 'Volunteer Name' }),
          el('th', { text: 'Role' }),
          el('th', { text: 'Pass Code' }),
          el('th', { text: 'Time In' }),
          el('th', { text: 'Time Out' }),
          el('th', { text: 'Signature' })
        ])
      ]),
      tbody
    ])
  );
}

function renderTeamAndAuditTab() {
  const teamTbody = document.getElementById('org-team-tbody');
  if (teamTbody) {
    clearNode(teamTbody);
    const members = orgData?.teamMembers || [];
    if (members.length === 0) {
      teamTbody.appendChild(
        el('tr', {}, [el('td', { colspan: '4', class: 'empty-state', text: 'No additional team accounts yet. Only the primary organization owner has access.' })])
      );
    } else {
      for (const m of members) {
        teamTbody.appendChild(
          el('tr', {}, [
            el('td', {}, [
              el('strong', { text: m.name }),
              el('div', { style: 'font-size: 0.78rem; color: var(--text-muted);', text: m.email })
            ]),
            el('td', { text: m.role === 'admin' ? 'Admin' : 'Scanner-Only' }),
            el('td', {}, [statusBadge(m.status)]),
            el('td', {}, [
              el('div', { style: 'display: flex; gap: 0.35rem; flex-wrap: wrap;' }, [
                el('button', {
                  type: 'button',
                  class: 'btn btn-outline-muted btn-sm',
                  text: m.role === 'admin' ? 'Set Scanner' : 'Set Admin',
                  onClick: async () => {
                    try {
                      await apiFetch(`/api/org/team/${m.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ role: m.role === 'admin' ? 'scanner' : 'admin' })
                      });
                      showToast('Team role updated.', 'success');
                      await loadOrgDashboard();
                    } catch (err) {
                      showToast(err.message, 'error');
                    }
                  }
                }),
                el('button', {
                  type: 'button',
                  class: 'btn btn-danger btn-sm',
                  text: 'Remove',
                  onClick: async () => {
                    try {
                      await apiFetch(`/api/org/team/${m.id}`, { method: 'DELETE' });
                      showToast('Team member removed.', 'info');
                      await loadOrgDashboard();
                    } catch (err) {
                      showToast(err.message, 'error');
                    }
                  }
                })
              ])
            ])
          ])
        );
      }
    }
  }

  const auditTbody = document.getElementById('org-audit-tbody');
  if (auditTbody) {
    clearNode(auditTbody);
    const logs = orgData?.evidenceAuditLogs || [];
    if (logs.length === 0) {
      auditTbody.appendChild(
        el('tr', {}, [el('td', { colspan: '3', class: 'empty-state', text: 'No organization privacy or verification actions logged yet.' })])
      );
    } else {
      for (const row of logs) {
        auditTbody.appendChild(
          el('tr', {}, [
            el('td', { class: 'tabular-nums', style: 'white-space: nowrap;', text: formatAttendanceTimestamp(row.created_at) }),
            el('td', { text: row.actor_label }),
            el('td', {}, [
              el('div', { style: 'font-weight: 600;', text: `${row.action.replaceAll('_', ' ')} (${row.target})` }),
              row.reason ? el('div', { style: 'font-size: 0.78rem; color: var(--text-muted);', text: row.reason }) : null
            ])
          ])
        );
      }
    }
  }
}

function getOfflineQueueKey() {
  return `vh_offline_scan_queue_${orgData?.user?.id || 'org'}`;
}

function getOfflineScanQueue() {
  try {
    const raw = localStorage.getItem(getOfflineQueueKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOfflineScanQueue(queue) {
  try {
    localStorage.setItem(getOfflineQueueKey(), JSON.stringify(queue));
  } catch {
    // Storage quota exceeded
  }
  renderOfflineBar();
}

function renderOfflineBar() {
  const bar = document.getElementById('qr-offline-bar');
  const msg = document.getElementById('qr-offline-msg');
  const btn = document.getElementById('qr-sync-offline-btn');
  if (!bar || !msg || !btn) return;
  const queue = getOfflineScanQueue();
  const offline = !navigator.onLine;
  if (!offline && queue.length === 0) {
    bar.classList.remove('show');
    return;
  }
  bar.classList.add('show');
  if (offline) {
    msg.textContent =
      queue.length > 0
        ? `Offline mode — ${queue.length} queued scan${queue.length === 1 ? '' : 's'} waiting for signal.`
        : 'Offline mode — scans will be queued and synced automatically when online.';
    btn.style.display = 'none';
  } else {
    msg.textContent = `${queue.length} queued offline scan${queue.length === 1 ? '' : 's'} ready to sync.`;
    btn.style.display = 'inline-flex';
  }
}

async function syncOfflineScanQueue() {
  if (offlineSyncInFlight || !navigator.onLine) return;
  const queue = getOfflineScanQueue();
  if (queue.length === 0) return;

  offlineSyncInFlight = true;
  const btn = document.getElementById('qr-sync-offline-btn');
  if (btn) btn.disabled = true;

  let synced = 0;
  const remaining = [];
  for (const item of queue) {
    try {
      const res = await apiFetch('/api/org/attendance/scan', {
        method: 'POST',
        body: JSON.stringify({
          event_id: item.event_id,
          code: item.code,
          mode: item.mode || 'auto',
          hours: item.hours,
          method: item.method || 'qr_scan'
        })
      });
      synced += 1;
      const t = new Date(res.timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      recentScans.unshift({
        ok: true,
        label: `Synced: ${res.volunteerName} ${res.action === 'check_in' ? 'checked in' : 'checked out'}`,
        time: t
      });
    } catch (err) {
      if (!navigator.onLine || err instanceof TypeError) {
        remaining.push(item);
      } else {
        recentScans.unshift({
          ok: false,
          label: `Offline scan failed (${item.code}): ${err.message}`,
          time: new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
        });
      }
    }
  }

  saveOfflineScanQueue(remaining);
  renderRecentScans();
  if (synced > 0) {
    showToast(`Synced ${synced} offline scan${synced === 1 ? '' : 's'}!`, 'success');
    await loadOrgDashboard();
  }
  if (btn) btn.disabled = false;
  offlineSyncInFlight = false;
}

function renderQrNameSearchResults() {
  const input = document.getElementById('org-qr-name-search');
  const box = document.getElementById('org-qr-name-results');
  const sel = document.getElementById('qr-event-select');
  if (!input || !box || !sel || !orgData) return;

  const eventId = Number(sel.value);
  const query = input.value.trim().toLowerCase();
  clearNode(box);

  if (!eventId || !query) {
    box.style.display = 'none';
    return;
  }

  const confirmed = (orgData.applicants || []).filter(
    a =>
      a.event_id === eventId &&
      ['confirmed', 'completed'].includes(a.application_status) &&
      (`${a.first_name || ''} ${a.last_name || ''}`.toLowerCase().includes(query) ||
        `vol-2026-${String(a.volunteer_id).padStart(4, '0')}`.includes(query))
  );

  box.style.display = 'block';
  if (confirmed.length === 0) {
    box.appendChild(
      el('div', { class: 'vh-name-row', style: 'color: var(--text-muted);', text: 'No confirmed volunteer matches that name for this event.' })
    );
    return;
  }

  for (const app of confirmed.slice(0, 8)) {
    const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
    const passCode = `VOL-2026-${String(app.volunteer_id).padStart(4, '0')}`;
    const state = deriveAttendanceState(app);

    let actionNode = null;
    if (state === 'checked_out') {
      actionNode = el('span', { class: 'status-label status-verified', text: 'Checked out' });
    } else {
      const nextMode = state === 'checked_in' ? 'check_out' : 'check_in';
      actionNode = el('button', {
        type: 'button',
        class: 'vh-att-btn vh-att-btn-primary',
        text: nextMode === 'check_in' ? 'Check In' : 'Check Out',
        onClick: () => submitOrgQrAttendance(nextMode, passCode, 'roster', fullName)
      });
    }

    box.appendChild(
      el('div', { class: 'vh-name-row' }, [
        el('div', {}, [
          el('strong', { text: fullName }),
          el('div', { class: 'tabular-nums', style: 'font-size: 0.74rem; color: var(--text-muted);', text: passCode })
        ]),
        actionNode
      ])
    );
  }
}

function populateQrEventSelect(preferredEventId = null) {
  const sel = document.getElementById('qr-event-select');
  if (!sel) return;
  clearNode(sel);

  // Sort Ongoing / Today / Open now first
  const events = [...(orgData?.events || [])].sort((a, b) => {
    const ta = getEventTimingStatus(a);
    const tb = getEventTimingStatus(b);
    if (ta.order !== tb.order) return ta.order - tb.order;
    const wa = getEventCheckinWindowInfo(a).state === 'open' ? 0 : 1;
    const wb = getEventCheckinWindowInfo(b).state === 'open' ? 0 : 1;
    if (wa !== wb) return wa - wb;
    return String(a.event_date || '').localeCompare(String(b.event_date || ''));
  });

  if (events.length === 0) {
    sel.appendChild(el('option', { value: '', text: 'Create an event first' }));
  } else {
    for (const ev of events) {
      const timing = getEventTimingStatus(ev);
      const win = getEventCheckinWindowInfo(ev);
      const prefix = timing.code === 'ongoing' || timing.code === 'today' ? 'Today · ' : '';
      sel.appendChild(el('option', { value: String(ev.id), text: `${prefix}${ev.title} (${win.label})` }));
    }
    if (preferredEventId && Array.from(sel.options).some(o => o.value === String(preferredEventId))) {
      sel.value = String(preferredEventId);
    }
  }
  updateEventQrPoster();
}

async function updateEventQrPoster() {
  const sel = document.getElementById('qr-event-select');
  const box = document.getElementById('event-qr-poster-box');
  const actions = document.getElementById('download-event-qr-actions');
  const titleEl = document.getElementById('qr-poster-event-title');
  const dateEl = document.getElementById('qr-poster-event-date');
  const locEl = document.getElementById('qr-poster-event-location');
  const winNote = document.getElementById('qr-window-note');
  const winBadge = document.getElementById('qr-window-status-badge');
  if (!sel || !box || !actions) return;

  const seq = ++qrPosterRequestSeq;
  if (qrPosterObjectUrl) {
    URL.revokeObjectURL(qrPosterObjectUrl);
    qrPosterObjectUrl = null;
  }
  clearNode(box);

  const eventId = Number(sel.value);
  const ev = (orgData?.events || []).find(e => e.id === eventId);
  if (!eventId || !ev) {
    if (titleEl) titleEl.textContent = 'Select an Event';
    if (dateEl) dateEl.textContent = '';
    if (locEl) locEl.textContent = '';
    if (winBadge) winBadge.style.display = 'none';
    if (winNote) winNote.textContent = 'Check-in opens 2 hours before the event and closes 2 hours after it ends.';
    box.appendChild(el('span', { style: 'font-size: 0.85rem; color: var(--text-muted);', text: 'No event selected' }));
    actions.style.display = 'none';
    return;
  }

  const win = getEventCheckinWindowInfo(ev);
  if (winBadge) {
    winBadge.style.display = 'inline-flex';
    winBadge.textContent = win.label;
    winBadge.className = `vh-window-pill ${win.state === 'open' ? 'is-open' : win.state === 'soon' ? 'is-soon' : 'is-closed'}`;
  }

  if (titleEl) titleEl.textContent = ev.title;
  if (dateEl) dateEl.textContent = ev.end_time ? `${formatEventDateDisplay(ev.event_date)} – ${ev.end_time}` : formatEventDateDisplay(ev.event_date);
  if (locEl) locEl.textContent = ev.location || '';
  if (winNote) {
    winNote.textContent = 'Check-in opens 2 hours before the event and closes 2 hours after it ends.';
  }

  box.appendChild(el('span', { style: 'font-size: 0.85rem; color: var(--text-muted);', text: 'Generating QR code...' }));
  actions.style.display = 'block';

  try {
    const res = await fetch(`/api/qr/event/${eventId}.png`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'X-Requested-With': 'VolunteerHub' }
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !contentType.includes('image/png')) {
      throw new Error('Could not load event QR preview.');
    }
    const blob = await res.blob();
    if (seq !== qrPosterRequestSeq) return;
    qrPosterObjectUrl = URL.createObjectURL(blob);
    clearNode(box);
    box.appendChild(el('img', { src: qrPosterObjectUrl, alt: 'Event Self Check-In QR', width: 170, height: 170 }));
  } catch {
    if (seq !== qrPosterRequestSeq) return;
    clearNode(box);
    box.appendChild(el('span', { style: 'font-size: 0.85rem; color: var(--text-muted);', text: 'QR preview unavailable.' }));
  }
}

async function startOrgCameraScanner() {
  const video = document.getElementById('org-scanner-video');
  const placeholder = document.getElementById('org-scanner-placeholder');
  const startBtn = document.getElementById('org-start-camera-btn');
  const stopBtn = document.getElementById('org-stop-camera-btn');
  const camHelp = document.getElementById('qr-camera-help');

  if (!navigator.mediaDevices?.getUserMedia) {
    if (placeholder) placeholder.textContent = 'Camera unavailable in this browser.';
    if (camHelp) camHelp.style.display = 'block';
    if (startBtn) startBtn.style.display = 'inline-flex';
    document.getElementById('qr-manual-details')?.setAttribute('open', '');
    return;
  }
  const hasNativeDetector = 'BarcodeDetector' in window;
  const hasJsQr = typeof window.jsQR === 'function';
  if (!hasNativeDetector && !hasJsQr) {
    if (placeholder) placeholder.textContent = 'QR decoder unavailable here.';
    if (camHelp) camHelp.style.display = 'block';
    if (startBtn) startBtn.style.display = 'inline-flex';
    document.getElementById('qr-manual-details')?.setAttribute('open', '');
    return;
  }

  try {
    stopOrgCameraScanner();
    if (placeholder) placeholder.textContent = 'Requesting camera permission...';
    if (camHelp) camHelp.style.display = 'none';
    scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = scannerStream;
    await video.play().catch(() => {});
    video.style.display = 'block';
    placeholder.style.display = 'none';
    startBtn.style.display = 'none';
    stopBtn.style.display = 'inline-flex';

    const detector = hasNativeDetector ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let busy = false;

    scannerTimer = setInterval(async () => {
      if (busy || !scannerStream || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      busy = true;
      try {
        let detectedValue = '';
        if (detector) {
          try {
            const codes = await detector.detect(video);
            if (codes.length > 0 && codes[0].rawValue) detectedValue = codes[0].rawValue;
          } catch {
            // Fall through to jsQR canvas decode
          }
        }
        if (!detectedValue && typeof window.jsQR === 'function' && ctx) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = window.jsQR(imageData.data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
          if (decoded?.data) detectedValue = decoded.data;
        }
        if (detectedValue) {
          const input = document.getElementById('org-qr-code-input');
          if (input) input.value = detectedValue;
          stopOrgCameraScanner();
          await submitOrgQrAttendance('auto');
        }
      } finally {
        busy = false;
      }
    }, 300);
  } catch {
    stopOrgCameraScanner();
    if (placeholder) placeholder.textContent = 'Camera access denied or unavailable.';
    if (camHelp) camHelp.style.display = 'block';
    if (startBtn) startBtn.style.display = 'inline-flex';
    document.getElementById('qr-manual-details')?.setAttribute('open', '');
  }
}

function stopOrgCameraScanner() {
  if (scannerTimer) {
    clearInterval(scannerTimer);
    scannerTimer = null;
  }
  if (scannerStream) {
    for (const track of scannerStream.getTracks()) track.stop();
    scannerStream = null;
  }
  const video = document.getElementById('org-scanner-video');
  const placeholder = document.getElementById('org-scanner-placeholder');
  const startBtn = document.getElementById('org-start-camera-btn');
  const stopBtn = document.getElementById('org-stop-camera-btn');
  if (video) {
    video.srcObject = null;
    video.style.display = 'none';
  }
  if (placeholder) {
    placeholder.style.display = 'block';
    placeholder.textContent = 'Camera paused. Tap "Restart Camera" to scan again.';
  }
  if (startBtn) startBtn.style.display = 'inline-flex';
  if (stopBtn) stopBtn.style.display = 'none';
}

function renderRecentScans() {
  const wrap = document.getElementById('org-qr-recent-wrap');
  const list = document.getElementById('org-qr-recent-list');
  if (!wrap || !list) return;
  clearNode(list);
  if (recentScans.length === 0) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = 'block';
  for (const item of recentScans.slice(0, 8)) {
    const icon = item.queued ? '⏳' : item.ok ? '✔' : '✖';
    const color = item.queued ? 'var(--warning-amber)' : item.ok ? '#166534' : 'var(--error-red)';
    list.appendChild(
      el('div', { class: 'vh-scan-feed-item' }, [
        el('span', { style: `color: ${color}; font-weight: 500;`, text: `${icon} ${item.label}` }),
        el('span', { class: 'tabular-nums', style: 'color: var(--text-muted); flex-shrink: 0;', text: item.time })
      ])
    );
  }
}

async function submitOrgQrAttendance(mode = 'auto', overrideCode = null, method = 'qr_scan', nameHint = null) {
  const eventId = Number(document.getElementById('qr-event-select')?.value);
  const code = overrideCode !== null ? String(overrideCode).trim() : document.getElementById('org-qr-code-input')?.value.trim();
  const hoursRaw = document.getElementById('org-qr-hours')?.value.trim();
  const resultBox = document.getElementById('org-qr-result');

  if (!eventId) return showToast('Select an event first.', 'error');
  if (!code) {
    document.getElementById('qr-manual-details')?.setAttribute('open', '');
    return showToast('Scan a QR code, search a volunteer name, or enter a pass code.', 'error');
  }

  const queueScanOffline = () => {
    const queue = getOfflineScanQueue();
    const nowTime = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    queue.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      event_id: eventId,
      code,
      mode,
      hours: hoursRaw ? Number(hoursRaw) : undefined,
      method,
      queuedAt: new Date().toISOString()
    });
    saveOfflineScanQueue(queue);
    const label = `${nameHint || code} queued offline (will sync when online)`;
    recentScans.unshift({ ok: true, queued: true, label, time: nowTime });
    renderRecentScans();
    if (resultBox) {
      resultBox.className = 'banner-warn';
      resultBox.style.display = 'block';
      resultBox.style.marginBottom = '0.65rem';
      resultBox.textContent = `⏳ Offline — ${label}`;
    }
    showToast('Offline: scan queued and will sync automatically when online.', 'info');
    if (overrideCode === null) document.getElementById('org-qr-code-input').value = '';
  };

  if (!navigator.onLine) {
    queueScanOffline();
    return;
  }

  try {
    const res = await apiFetch('/api/org/attendance/scan', {
      method: 'POST',
      body: JSON.stringify({
        event_id: eventId,
        code,
        mode,
        hours: hoursRaw ? Number(hoursRaw) : undefined,
        method
      })
    });
    const timeLabel = new Date(res.timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const summaryText =
      res.action === 'check_in'
        ? `${res.volunteerName} checked in at ${timeLabel}`
        : `${res.volunteerName} checked out at ${timeLabel} (${res.hours} hrs credited)`;

    playSuccessBeep();
    flashScannerStage();
    recentScans.unshift({ ok: true, label: summaryText, time: timeLabel });
    renderRecentScans();

    if (resultBox) {
      resultBox.className = 'banner-success';
      resultBox.style.display = 'block';
      resultBox.style.marginBottom = '0.65rem';
      resultBox.textContent = `✔ ${summaryText}`;
    }
    showToast(summaryText, 'success');
    if (overrideCode === null) document.getElementById('org-qr-code-input').value = '';
    await loadOrgDashboard();
    renderQrNameSearchResults();
  } catch (err) {
    if (!navigator.onLine || err instanceof TypeError) {
      queueScanOffline();
      return;
    }
    const timeLabel = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    recentScans.unshift({ ok: false, label: err.message, time: timeLabel });
    renderRecentScans();
    if (resultBox) {
      resultBox.className = 'banner-error';
      resultBox.style.display = 'block';
      resultBox.style.marginBottom = '0.65rem';
      resultBox.textContent = `✖ ${err.message}`;
    }
    showToast(err.message, 'error');
  }
}

function openEvidenceReviewModal(app) {
  reviewingApp = app;
  const meta = document.getElementById('evidence-applicant-meta');
  clearNode(meta);
  meta.appendChild(el('strong', { text: `${app.first_name} ${app.last_name}` }));
  meta.appendChild(el('span', { text: `· ${app.evidence_id_label || app.evidence_doc_type}` }));
  if (app.evidence_masked_ref) {
    meta.appendChild(el('span', { text: `· Last 4: ${app.evidence_masked_ref}` }));
  }

  const stage = document.getElementById('evidence-stage');
  clearNode(stage);
  stage.appendChild(el('img', { src: `/api/evidence/${app.evidence_doc_id}/view`, alt: `ID evidence for ${app.first_name}` }));
  stage.appendChild(el('div', { class: 'evidence-watermark', text: 'For Volunteer Hub verification only' }));

  document.getElementById('review-note').value = '';
  openModal(document.getElementById('evidence-modal'));
}
