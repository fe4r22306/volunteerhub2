// client/volunteer.js — JobStreet-Inspired Volunteer Discovery, Profile Customization & QR Attendance
import { apiFetch, compressImageIfNeeded, uploadWithProgress, setCsrfToken, downloadAuthenticatedFile, downloadDataUrlAsBlob } from './api.js';
import { el, clearNode, showToast, openModal, closeModal, statusBadge, formatShortDate, formatEventDateDisplay, initNavbarCommon } from './ui.js';

let currentUser = null;
let allEvents = [];
let dashboardData = null;
let selectedEventId = null;
let currentRightTab = 'saved';
let activeCameraStream = null;
let volScannerTimer = null;
let pendingCheckinCode = new URLSearchParams(window.location.search).get('checkin') || '';
if (pendingCheckinCode && window.history?.replaceState) {
  const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
  window.history.replaceState({}, '', cleanUrl);
}

function sanitizeIcsText(val) {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/[\x00-\x1F\x7F]/g, '');
}

function toIcsUtcStamp(dateObj) {
  const pad = n => String(n).padStart(2, '0');
  return (
    `${dateObj.getUTCFullYear()}${pad(dateObj.getUTCMonth() + 1)}${pad(dateObj.getUTCDate())}` +
    `T${pad(dateObj.getUTCHours())}${pad(dateObj.getUTCMinutes())}00Z`
  );
}

function downloadEventIcs(ev) {
  if (!ev) return;
  const m = String(ev.event_date || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  const start = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 8), Number(m[5] || 0), 0)
    : new Date();
  const durationHours = Math.max(1, Math.min(24, Number(ev.hours_credit) || 4));
  const end = new Date(start.getTime() + durationHours * 3600000);
  const uid = `vh-event-${ev.id}@volunteerhub.local`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Volunteer Hub//Opportunity Calendar//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtcStamp(new Date())}`,
    `DTSTART:${toIcsUtcStamp(start)}`,
    `DTEND:${toIcsUtcStamp(end)}`,
    `SUMMARY:${sanitizeIcsText(`${ev.title} (${ev.org_name})`)}`,
    `LOCATION:${sanitizeIcsText(ev.location)}`,
    `DESCRIPTION:${sanitizeIcsText(ev.description || `Volunteer opportunity with ${ev.org_name} (${durationHours} service hours)`)}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');

  const blob = new Blob([lines], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `volunteer-event-${ev.id}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createSvgIcon(paths, size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function formatRelativeAge(iso) {
  if (!iso) return 'Recently posted';
  const diffMs = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(diffMs / 3600000);
  if (hours < 1) return 'Just now';
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function splitSkills(raw) {
  return String(raw || '')
    .split(/[,;|]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function buildAvatarNode(userObj, cls = 'vh-avatar-circle') {
  const wrap = el('span', { class: cls });
  if (userObj?.avatar_url) {
    wrap.appendChild(
      el('img', {
        src: `${userObj.avatar_url}?v=${encodeURIComponent(userObj.updated_at || Date.now())}`,
        alt: userObj.org_name || userObj.first_name || 'Avatar',
        referrerPolicy: 'no-referrer'
      })
    );
  } else {
    const letter = (userObj?.org_name || userObj?.first_name || 'V')[0].toUpperCase();
    wrap.textContent = letter;
  }
  return wrap;
}

function switchMainView(viewId) {
  document.querySelectorAll('.vh-view').forEach(v => {
    v.style.display = v.id === viewId ? 'block' : 'none';
  });
  document.querySelectorAll('.vh-nav-btn[data-view]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === viewId);
  });
  const searchHero = document.getElementById('search-hero-band');
  if (searchHero) {
    searchHero.style.display = viewId === 'view-discover' ? 'block' : 'none';
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  initNavbarCommon();

  document.getElementById('vol-brand-link')?.addEventListener('click', e => {
    e.preventDefault();
    closeOpportunityDrawer();
    switchMainView('view-discover');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Top nav view switching
  document.querySelectorAll('.vh-nav-btn[data-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      switchMainView(btn.getAttribute('data-view'));
    });
  });

  // Search & filters
  const applyFilters = () => {
    updateClearFiltersBtn();
    renderDiscoveryWorkspace();
  };
  document.getElementById('discovery-search-form')?.addEventListener('submit', e => {
    e.preventDefault();
    applyFilters();
  });
  document.getElementById('event-search-input')?.addEventListener('input', applyFilters);
  document.getElementById('event-location-input')?.addEventListener('input', applyFilters);
  document.getElementById('filter-category')?.addEventListener('change', applyFilters);
  document.getElementById('filter-schedule')?.addEventListener('change', applyFilters);
  document.getElementById('clear-filters-btn')?.addEventListener('click', () => {
    document.getElementById('event-search-input').value = '';
    document.getElementById('event-location-input').value = '';
    document.getElementById('filter-category').value = 'all';
    document.getElementById('filter-schedule').value = 'all';
    applyFilters();
  });

  // Preferences shortcut opens Profile & Skills
  document.getElementById('open-preferences-btn')?.addEventListener('click', () => {
    switchMainView('view-profile');
  });

  // Right Column Segmented Tabs (Saved / Applied / Hidden)
  document.querySelectorAll('.vh-right-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      currentRightTab = tab.getAttribute('data-right-tab');
      document.querySelectorAll('.vh-right-tab').forEach(t => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      const titleMap = {
        saved: 'Saved opportunities',
        applied: 'Applied opportunities',
        hidden: 'Hidden opportunities'
      };
      document.getElementById('right-col-title').textContent = titleMap[currentRightTab] || 'Saved opportunities';
      renderRightPanel();
    });
  });

  // Notifications toggle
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
    try {
      await apiFetch('/api/notifications/read', { method: 'POST', body: JSON.stringify({}) });
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('dropdown-edit-profile')?.addEventListener('click', () => switchMainView('view-profile'));
  document.getElementById('dropdown-qr-pass')?.addEventListener('click', openQrModal);
  document.getElementById('show-qr-btn-apps')?.addEventListener('click', openQrModal);

  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
      window.location.href = 'login.html';
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Slide-over Drawer handlers
  const drawerOverlay = document.getElementById('opportunity-drawer-overlay');
  document.getElementById('drawer-close-btn')?.addEventListener('click', closeOpportunityDrawer);
  drawerOverlay?.addEventListener('click', e => {
    if (e.target === drawerOverlay) closeOpportunityDrawer();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drawerOverlay?.classList.contains('open')) {
      closeOpportunityDrawer();
    }
  });

  document.getElementById('drawer-apply-btn')?.addEventListener('click', async () => {
    if (!selectedEventId) return;
    if (!currentUser) {
      window.location.href = 'register.html';
      return;
    }
    const roleNote = document.getElementById('drawer-interest-role').value.trim();
    const btn = document.getElementById('drawer-apply-btn');
    btn.disabled = true;
    try {
      await apiFetch(`/api/events/${selectedEventId}/apply`, {
        method: 'POST',
        body: JSON.stringify({ interest_role: roleNote || 'General Volunteer' })
      });
      showToast('Application submitted!', 'success');
      await loadDashboard();
      const refreshed = allEvents.find(ev => ev.id === selectedEventId);
      if (refreshed) openOpportunityDrawer(refreshed);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('drawer-save-btn')?.addEventListener('click', async () => {
    if (!selectedEventId) return;
    const ev = allEvents.find(item => item.id === selectedEventId);
    if (ev) await toggleOpportunityPref(ev, ev.is_saved ? 'none' : 'saved');
  });

  document.getElementById('drawer-calendar-btn')?.addEventListener('click', () => {
    if (!selectedEventId) return;
    const ev = allEvents.find(item => item.id === selectedEventId);
    if (ev) {
      downloadEventIcs(ev);
      showToast('Calendar invite (.ics) downloaded.', 'success');
    }
  });

  document.getElementById('drawer-report-btn')?.addEventListener('click', () => {
    if (!currentUser) {
      window.location.href = 'login.html';
      return;
    }
    const ev = allEvents.find(item => item.id === selectedEventId);
    if (ev) openReportModal('event', ev.id, ev.title);
  });

  // Profile Customization Form & Avatar
  document.getElementById('avatar-file-input')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageIfNeeded(file);
      const fd = new FormData();
      fd.append('avatar', compressed);
      await uploadWithProgress('/api/profile/avatar', fd);
      showToast('Profile photo updated.', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('remove-avatar-btn')?.addEventListener('click', async () => {
    try {
      await apiFetch('/api/profile/avatar/remove', { method: 'POST', body: JSON.stringify({}) });
      showToast('Profile photo removed.', 'info');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('volunteer-profile-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = document.getElementById('save-profile-btn');
    btn.disabled = true;
    try {
      await apiFetch('/api/profile/update', {
        method: 'POST',
        body: JSON.stringify({
          first_name: document.getElementById('prof-first-name').value.trim(),
          last_name: document.getElementById('prof-last-name').value.trim(),
          middle_initial: document.getElementById('prof-mi').value.trim(),
          suffix: document.getElementById('prof-suffix').value.trim(),
          birthday: document.getElementById('prof-birthday').value.trim(),
          gender: document.getElementById('prof-gender').value.trim(),
          phone: document.getElementById('prof-phone').value.trim(),
          headline: document.getElementById('prof-headline').value.trim(),
          location_city: document.getElementById('prof-city').value.trim(),
          availability: document.getElementById('prof-availability').value.trim(),
          skills: document.getElementById('prof-skills').value.trim(),
          bio: document.getElementById('prof-bio').value.trim(),
          website_url: document.getElementById('prof-website').value.trim()
        })
      });
      showToast('Profile saved!', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // QR Modal & Download
  const qrModal = document.getElementById('qr-modal');
  document.getElementById('close-qr-btn')?.addEventListener('click', () => closeModal(qrModal));
  document.getElementById('download-qr-btn')?.addEventListener('click', downloadVolunteerQr);

  // Volunteer Event QR Self Check-In Modal
  const checkinModal = document.getElementById('event-checkin-modal');
  document.getElementById('open-event-checkin-btn')?.addEventListener('click', () => openModal(checkinModal));
  document.getElementById('close-event-checkin-btn')?.addEventListener('click', () => {
    stopCameraScanner();
    closeModal(checkinModal);
  });
  document.getElementById('vol-start-cam-btn')?.addEventListener('click', startVolunteerEventScanner);
  document.getElementById('vol-checkin-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const code = document.getElementById('vol-checkin-code').value.trim();
    if (!code) return showToast('Enter or scan an Event QR code first.', 'error');
    await submitVolunteerQrCheckin(code);
  });

  // Own ID Preview Modal
  const ownIdModal = document.getElementById('own-id-modal');
  document.getElementById('preview-own-id-btn')?.addEventListener('click', () => {
    const doc = dashboardData?.latestDocument;
    if (!doc || doc.file_purged_at) {
      showToast('No uploaded ID image available to preview.', 'error');
      return;
    }
    const stage = document.getElementById('own-id-stage');
    clearNode(stage);
    stage.appendChild(el('img', { src: `/api/evidence/${doc.id}/view`, alt: 'Uploaded ID evidence' }));
    stage.appendChild(el('div', { class: 'evidence-watermark', text: 'For Volunteer Hub verification only' }));
    openModal(ownIdModal);
  });
  document.getElementById('close-own-id-btn')?.addEventListener('click', () => closeModal(ownIdModal));

  // ID Upload Form
  const idForm = document.getElementById('volunteer-id-form');
  if (idForm) {
    idForm.addEventListener('submit', async e => {
      e.preventDefault();
      const fileInput = document.getElementById('dash_id_file');
      const consent = document.getElementById('dash_consent');
      const file = fileInput.files?.[0];
      if (!file) return showToast('Select an ID file first.', 'error');
      if (!consent.checked) return showToast('Please accept the privacy consent checkbox.', 'error');

      const submitBtn = document.getElementById('dash-id-submit');
      const progressTrack = document.getElementById('dash-upload-progress');
      const progressFill = progressTrack.querySelector('.progress-fill');
      submitBtn.disabled = true;
      progressTrack.style.display = 'block';
      progressFill.style.width = '10%';

      try {
        const compressed = await compressImageIfNeeded(file);
        const fd = new FormData();
        fd.append('doc_type', document.getElementById('dash_doc_type').value);
        fd.append('id_label', document.getElementById('dash_id_label').value.trim());
        fd.append('id_reference', document.getElementById('dash_id_ref').value.trim());
        fd.append('consent', '1');
        fd.append('document', compressed);

        await uploadWithProgress('/api/evidence/upload', fd, pct => {
          progressFill.style.width = `${pct}%`;
        });
        showToast('ID evidence uploaded and queued for review.', 'success');
        idForm.reset();
        await loadDashboard();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        submitBtn.disabled = false;
        setTimeout(() => { progressTrack.style.display = 'none'; }, 500);
      }
    });
  }

  // Report Modal
  const reportModal = document.getElementById('report-modal');
  document.getElementById('cancel-report-btn')?.addEventListener('click', () => closeModal(reportModal));
  document.getElementById('report-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          target_type: document.getElementById('report-target-type').value,
          target_id: Number(document.getElementById('report-target-id').value),
          category: document.getElementById('report-category').value,
          description: document.getElementById('report-description').value.trim()
        })
      });
      closeModal(reportModal);
      document.getElementById('report-form').reset();
      showToast('Report submitted to moderators.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Account Modal (Export + Delete)
  const acctModal = document.getElementById('account-modal');
  document.getElementById('open-account-btn')?.addEventListener('click', () => openModal(acctModal));
  document.getElementById('close-account-btn')?.addEventListener('click', () => closeModal(acctModal));
  document.getElementById('export-data-btn')?.addEventListener('click', () => {
    window.location.href = '/api/volunteer/export';
  });
  document.getElementById('delete-account-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiFetch('/api/volunteer/delete', {
        method: 'POST',
        body: JSON.stringify({ password: document.getElementById('delete-acct-password').value })
      });
      window.location.href = 'index.html';
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  await loadDashboard();
});

function updateClearFiltersBtn() {
  const q = document.getElementById('event-search-input').value.trim();
  const loc = document.getElementById('event-location-input').value.trim();
  const cat = document.getElementById('filter-category').value;
  const sch = document.getElementById('filter-schedule').value;
  const active = Boolean(q || loc || cat !== 'all' || sch !== 'all');
  document.getElementById('clear-filters-btn').style.display = active ? 'inline-block' : 'none';
}

function openQrModal() {
  if (!dashboardData?.qrCodeDataUrl) {
    showToast('Complete platform ID verification to unlock your Attendance QR Pass.', 'error');
    switchMainView('view-profile');
    return;
  }
  const box = document.getElementById('qr-display-box');
  clearNode(box);
  box.appendChild(el('img', { src: dashboardData.qrCodeDataUrl, alt: 'Attendance QR Code', width: 220, height: 220 }));
  document.getElementById('qr-pass-code').textContent = `Pass ID: ${dashboardData.passCode}`;
  openModal(document.getElementById('qr-modal'));
}

async function downloadVolunteerQr() {
  const filename = `${dashboardData?.passCode || 'volunteer-pass'}.png`;
  try {
    if (dashboardData?.qrCodeDataUrl) {
      await downloadDataUrlAsBlob(dashboardData.qrCodeDataUrl, filename);
      return;
    }
    await downloadAuthenticatedFile('/api/qr/pass.png?download=1', 'image/png', filename);
  } catch (err) {
    showToast(err.message || 'Failed to download QR pass.', 'error');
  }
}

async function submitVolunteerQrCheckin(rawCode) {
  const checkinModal = document.getElementById('event-checkin-modal');
  try {
    const res = await apiFetch('/api/volunteer/attendance/checkin', {
      method: 'POST',
      body: JSON.stringify({ code: String(rawCode || '').trim() })
    });
    stopCameraScanner();
    if (checkinModal) closeModal(checkinModal);
    document.getElementById('vol-checkin-form')?.reset();
    if (res.action === 'check_out') {
      showToast(`Checked out of "${res.eventTitle}"! ${res.hours} service hours credited.`, 'success');
    } else if (res.action === 'already_completed') {
      showToast(`Attendance already completed for "${res.eventTitle}" (${res.hours || 0} hrs).`, 'info');
    } else {
      showToast(`Checked in to "${res.eventTitle}"! Scan again at departure to check out.`, 'success');
    }
    await loadDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function startVolunteerEventScanner() {
  const stage = document.getElementById('vol-scanner-stage');
  const video = document.getElementById('vol-scanner-video');
  const hasNativeDetector = 'BarcodeDetector' in window;
  const hasJsQr = typeof window.jsQR === 'function';

  if (!navigator.mediaDevices?.getUserMedia || (!hasNativeDetector && !hasJsQr)) {
    showToast('Live camera QR scanning is not available in this browser. Paste the Event QR token manually.', 'info');
    return;
  }
  try {
    stopCameraScanner();
    activeCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = activeCameraStream;
    await video.play().catch(() => {});
    stage.style.display = 'flex';

    const detector = hasNativeDetector ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let busy = false;

    volScannerTimer = setInterval(async () => {
      if (busy || !activeCameraStream || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      busy = true;
      try {
        let detectedValue = '';
        if (detector) {
          try {
            const codes = await detector.detect(video);
            if (codes.length > 0 && codes[0].rawValue) {
              detectedValue = codes[0].rawValue;
            }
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
          if (decoded?.data) {
            detectedValue = decoded.data;
          }
        }
        if (detectedValue) {
          const input = document.getElementById('vol-checkin-code');
          if (input) input.value = detectedValue;
          stopCameraScanner();
          await submitVolunteerQrCheckin(detectedValue);
        }
      } finally {
        busy = false;
      }
    }, 300);
  } catch {
    stopCameraScanner();
    showToast('Camera access declined. Enter the Event QR token manually.', 'info');
  }
}

function stopCameraScanner() {
  if (volScannerTimer) {
    clearInterval(volScannerTimer);
    volScannerTimer = null;
  }
  if (activeCameraStream) {
    activeCameraStream.getTracks().forEach(t => t.stop());
    activeCameraStream = null;
  }
  const video = document.getElementById('vol-scanner-video');
  if (video) video.srcObject = null;
  const stage = document.getElementById('vol-scanner-stage');
  if (stage) stage.style.display = 'none';
}

async function loadDashboard() {
  const me = await apiFetch('/api/auth/me');
  if (me.csrfToken) setCsrfToken(me.csrfToken);
  currentUser = me.user;

  if (currentUser && currentUser.role === 'organization') {
    window.location.href = 'org_dashboard.html';
    return;
  }

  const evRes = await apiFetch('/api/events');
  allEvents = evRes.events || [];

  if (!currentUser) {
    document.getElementById('guest-banner').style.display = 'block';
    document.getElementById('guest-login-link').style.display = 'inline-flex';
    document.getElementById('notif-wrapper').style.display = 'none';
    document.getElementById('profile-wrapper').style.display = 'none';
    document.getElementById('profile-guest-prompt').style.display = 'block';
    document.getElementById('profile-auth-content').style.display = 'none';
    renderGuestApplications();
    renderDiscoveryWorkspace();
    if (pendingCheckinCode) {
      pendingCheckinCode = '';
      showToast('Log in with your Volunteer account to complete your automatic Event QR attendance.', 'info');
    }
    return;
  }

  // Signed-in Volunteer
  document.getElementById('guest-banner').style.display = 'none';
  document.getElementById('guest-login-link').style.display = 'none';
  document.getElementById('notif-wrapper').style.display = 'block';
  document.getElementById('profile-wrapper').style.display = 'block';
  document.getElementById('profile-guest-prompt').style.display = 'none';
  document.getElementById('profile-auth-content').style.display = 'block';
  document.getElementById('open-event-checkin-btn').style.display = 'inline-flex';
  document.getElementById('show-qr-btn-apps').style.display = 'inline-flex';

  dashboardData = await apiFetch('/api/volunteer/dashboard');
  currentUser = dashboardData.user;

  // Top bar avatar & name
  const topCircle = document.getElementById('top-avatar-circle');
  clearNode(topCircle);
  if (currentUser.avatar_url) {
    topCircle.appendChild(
      el('img', {
        src: `${currentUser.avatar_url}?t=${Date.now()}`,
        alt: currentUser.first_name || 'Profile',
        referrerPolicy: 'no-referrer'
      })
    );
  } else {
    topCircle.textContent = `${(currentUser.first_name || 'V')[0]}`.toUpperCase();
  }
  document.getElementById('top-user-name').textContent = currentUser.first_name || 'Volunteer';

  document.getElementById('stat-confirmed').textContent = dashboardData.stats.confirmed;
  document.getElementById('stat-pending').textContent = dashboardData.stats.pending;
  document.getElementById('stat-hours').textContent = `${dashboardData.stats.hours} hrs`;

  populateProfileForm();
  renderInlineQrPass();
  renderSuspensionBanner();
  renderVerificationCard();
  renderNotifications();
  renderApplications();
  renderDiscoveryWorkspace();

  if (pendingCheckinCode) {
    const codeToRun = pendingCheckinCode;
    pendingCheckinCode = '';
    switchMainView('view-applications');
    await submitVolunteerQrCheckin(codeToRun);
  }
}

function populateProfileForm() {
  if (!currentUser) return;
  document.getElementById('prof-first-name').value = currentUser.first_name || '';
  document.getElementById('prof-last-name').value = currentUser.last_name || '';
  document.getElementById('prof-mi').value = currentUser.middle_initial || '';
  document.getElementById('prof-suffix').value = currentUser.suffix || '';
  document.getElementById('prof-birthday').value = currentUser.birthday || '';
  document.getElementById('prof-gender').value = currentUser.gender || '';
  document.getElementById('prof-phone').value = currentUser.phone || '';
  document.getElementById('prof-headline').value = currentUser.headline || '';
  document.getElementById('prof-city').value = currentUser.location_city || '';
  document.getElementById('prof-availability').value = currentUser.availability || '';
  document.getElementById('prof-skills').value = currentUser.skills || '';
  document.getElementById('prof-bio').value = currentUser.bio || '';
  document.getElementById('prof-website').value = currentUser.website_url || '';

  const preview = document.getElementById('profile-avatar-preview');
  clearNode(preview);
  if (currentUser.avatar_url) {
    preview.appendChild(
      el('img', {
        src: `${currentUser.avatar_url}?t=${Date.now()}`,
        alt: 'Profile photo',
        referrerPolicy: 'no-referrer'
      })
    );
    document.getElementById('remove-avatar-btn').style.display = 'inline-flex';
  } else {
    preview.textContent = `${(currentUser.first_name || 'V')[0]}`.toUpperCase();
    document.getElementById('remove-avatar-btn').style.display = 'none';
  }
}

function renderInlineQrPass() {
  const box = document.getElementById('inline-qr-box');
  const codeText = document.getElementById('inline-qr-code-text');
  const actions = document.getElementById('inline-qr-actions');
  clearNode(box);
  clearNode(actions);

  if (dashboardData?.qrCodeDataUrl) {
    box.appendChild(el('img', { src: dashboardData.qrCodeDataUrl, alt: 'Attendance QR Pass', width: 170, height: 170 }));
    codeText.textContent = `${dashboardData.passCode} · Verified Pass`;
    actions.appendChild(
      el('button', { type: 'button', class: 'btn btn-blue btn-sm', text: 'Download PNG', onClick: downloadVolunteerQr })
    );
    actions.appendChild(
      el('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm',
        text: 'Download SVG',
        onClick: async () => {
          try {
            await downloadAuthenticatedFile(
              '/api/qr/pass.svg?download=1',
              'image/svg+xml',
              `${dashboardData.passCode || 'volunteer-pass'}.svg`
            );
          } catch (err) {
            showToast(err.message || 'Failed to download SVG QR pass.', 'error');
          }
        }
      })
    );
  } else {
    codeText.textContent = `${dashboardData?.passCode || 'VOL-PASS'} · Locked until ID is verified`;
    actions.appendChild(
      el('span', { style: 'font-size: 0.85rem; color: var(--text-muted);', text: 'Submit your ID below to activate your QR attendance pass.' })
    );
  }
}

function renderDiscoveryWorkspace() {
  const list = document.getElementById('events-list');
  clearNode(list);

  const q = document.getElementById('event-search-input')?.value.trim().toLowerCase() || '';
  const loc = document.getElementById('event-location-input')?.value.trim().toLowerCase() || '';
  const cat = document.getElementById('filter-category')?.value || 'all';
  const sch = document.getElementById('filter-schedule')?.value || 'all';

  const visible = allEvents.filter(ev => {
    if (ev.is_hidden) return false;
    if (cat !== 'all' && ev.category.toLowerCase() !== cat.toLowerCase()) return false;
    if (sch !== 'all' && (ev.schedule_type || '').toLowerCase() !== sch.toLowerCase()) return false;
    if (loc && !ev.location.toLowerCase().includes(loc)) return false;
    if (q) {
      const hay = `${ev.title} ${ev.org_name} ${ev.location} ${ev.category} ${ev.skills_needed || ''} ${ev.description || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  document.getElementById('recommended-count').textContent = `${visible.length} ${visible.length === 1 ? 'opportunity' : 'opportunities'}`;

  if (visible.length === 0) {
    if (allEvents.length > 0) {
      list.appendChild(
        el('div', { class: 'empty-state' }, [
          el('strong', { text: 'No opportunities match these filters' }),
          el('p', {
            style: 'margin: 0.45rem 0 0.85rem; font-size: 0.9rem;',
            text: 'Try clearing your search or location filter to browse all active opportunities.'
          }),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-sm',
            text: 'Reset filters',
            onClick: () => document.getElementById('clear-filters-btn').click()
          })
        ])
      );
    }
  } else {
    for (const ev of visible) {
      list.appendChild(buildOpportunityCard(ev));
    }
  }

  renderRightPanel();
}

function buildOpportunityCard(ev) {
  const isSelected = selectedEventId === ev.id;
  const spotsLeft = Math.max(0, (Number(ev.capacity) || 0) - (Number(ev.registered_count) || 0));
  const bullets = [];
  if (ev.skills_needed) bullets.push(`Skills: ${ev.skills_needed}`);
  if (ev.description) {
    const snippet = ev.description.length > 105 ? `${ev.description.slice(0, 102)}...` : ev.description;
    bullets.push(snippet);
  }
  bullets.push(`${ev.hours_credit || 4} service hours credit · ${spotsLeft} of ${ev.capacity} spots open`);

  const thumb = el('div', { class: 'vh-org-thumb' });
  if (ev.org_avatar_url) {
    thumb.appendChild(el('img', { src: ev.org_avatar_url, alt: ev.org_name, referrerPolicy: 'no-referrer' }));
  } else {
    thumb.textContent = (ev.org_name || 'O')[0].toUpperCase();
  }

  const eyeBtn = el('button', {
    type: 'button',
    class: 'vh-icon-btn',
    title: 'Hide opportunity',
    'aria-label': 'Hide opportunity',
    onClick: async e => {
      e.stopPropagation();
      await toggleOpportunityPref(ev, 'hidden');
    }
  });
  eyeBtn.appendChild(
    createSvgIcon([
      'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94',
      'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19',
      'm1 1 22 22'
    ])
  );

  const saveBtn = el('button', {
    type: 'button',
    class: `vh-icon-btn ${ev.is_saved ? 'is-active' : ''}`,
    title: ev.is_saved ? 'Remove from saved' : 'Save opportunity',
    'aria-label': ev.is_saved ? 'Remove from saved' : 'Save opportunity',
    onClick: async e => {
      e.stopPropagation();
      await toggleOpportunityPref(ev, ev.is_saved ? 'none' : 'saved');
    }
  });
  saveBtn.appendChild(createSvgIcon(['m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z']));

  const card = el(
    'article',
    {
      class: `vh-opp-card ${isSelected ? 'is-selected' : ''}`,
      tabindex: '0',
      onClick: () => openOpportunityDrawer(ev),
      onKeydown: e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openOpportunityDrawer(ev);
        }
      }
    },
    [
      ev.image_url
        ? el('img', {
            src: ev.image_url,
            alt: ev.title,
            class: 'vh-event-cover',
            referrerPolicy: 'no-referrer'
          })
        : null,
      el('div', { class: 'vh-opp-top' }, [
        el('div', {}, [
          el('h3', { class: 'vh-opp-title', text: ev.title }),
          el('div', { class: 'vh-opp-org', text: ev.org_verified === 'verified' ? `${ev.org_name} · Accredited Org` : ev.org_name })
        ]),
        thumb
      ]),
      el('div', {
        class: 'vh-opp-kicker',
        text: `${spotsLeft <= 5 && spotsLeft > 0 ? 'Few spots remaining' : spotsLeft === 0 ? 'Full capacity' : 'Accepting volunteers'}${typeof ev.match_score === 'number' ? ` · ${ev.match_score}% match` : ''}`
      }),
      el('div', { class: 'vh-opp-facts' }, [
        el('div', { text: `${ev.schedule_type || 'On-site Shift'} · ${ev.category}` }),
        el('div', { text: `${ev.location} · ${formatEventDateDisplay(ev.event_date)}` })
      ]),
      el(
        'ul',
        { class: 'vh-opp-bullets' },
        bullets.slice(0, 3).map(b => el('li', { text: b }))
      ),
      el('div', { class: 'vh-opp-footer' }, [
        el('span', { class: 'vh-opp-age', text: formatRelativeAge(ev.created_at) }),
        el('div', { class: 'vh-icon-actions' }, [eyeBtn, saveBtn])
      ])
    ]
  );
  return card;
}

function renderRightPanel() {
  const savedEvents = allEvents.filter(e => e.is_saved && !e.is_hidden);
  const hiddenEvents = allEvents.filter(e => e.is_hidden);
  const apps = dashboardData?.applications || [];

  document.getElementById('saved-tab-count').textContent = savedEvents.length;
  document.getElementById('applied-tab-count').textContent = apps.length;
  document.getElementById('hidden-tab-count').textContent = hiddenEvents.length;

  const container = document.getElementById('right-panel-list');
  clearNode(container);

  if (currentRightTab === 'saved') {
    if (savedEvents.length === 0) {
      container.appendChild(
        el('div', { class: 'empty-state' }, [
          el('strong', { text: 'No saved opportunities yet' }),
          el('p', {
            style: 'font-size: 0.86rem; margin-top: 0.35rem;',
            text: currentUser
              ? 'Click the bookmark icon on any opportunity card to save it for later.'
              : 'Sign in to save volunteer opportunities across sessions.'
          })
        ])
      );
      return;
    }
    for (const ev of savedEvents) {
      const thumb = el('div', { class: 'vh-org-thumb' });
      if (ev.org_avatar_url) thumb.appendChild(el('img', { src: ev.org_avatar_url, alt: ev.org_name, referrerPolicy: 'no-referrer' }));
      else thumb.textContent = (ev.org_name || 'O')[0].toUpperCase();

      container.appendChild(
        el('article', { class: `vh-opp-card ${selectedEventId === ev.id ? 'is-selected' : ''}`, onClick: () => openOpportunityDrawer(ev) }, [
          el('div', { class: 'vh-opp-top' }, [
            el('div', {}, [
              el('h3', { class: 'vh-opp-title', text: ev.title }),
              el('div', { class: 'vh-opp-org', text: ev.org_name })
            ]),
            thumb
          ]),
          el('div', { class: 'vh-opp-facts' }, [
            el('div', { text: `${ev.location} · ${ev.schedule_type || 'On-site Shift'}` }),
            el('div', { text: `${ev.hours_credit || 4} hrs credit · ${formatEventDateDisplay(ev.event_date)}` })
          ]),
          el('div', { class: 'vh-opp-footer' }, [
            el('span', { class: 'vh-opp-age', text: formatRelativeAge(ev.created_at) }),
            el('button', {
              type: 'button',
              class: 'btn btn-outline-muted btn-sm',
              text: 'Unsave',
              onClick: async e => {
                e.stopPropagation();
                await toggleOpportunityPref(ev, 'none');
              }
            })
          ])
        ])
      );
    }
    return;
  }

  if (currentRightTab === 'applied') {
    if (!currentUser) {
      container.appendChild(el('div', { class: 'empty-state', text: 'Sign in to view your submitted applications.' }));
      return;
    }
    if (apps.length === 0) {
      container.appendChild(el('div', { class: 'empty-state', text: 'You have not applied to any opportunities yet.' }));
      return;
    }
    for (const app of apps) {
      container.appendChild(
        el('div', { class: 'vh-opp-card' }, [
          el('div', { style: 'display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem;' }, [
            el('div', {}, [
              el('strong', { text: app.title }),
              el('div', { class: 'vh-opp-org', text: app.org_name })
            ]),
            statusBadge(app.status)
          ]),
          el('div', { class: 'meta-line', style: 'margin-top: 0.45rem;' }, [
            el('span', { text: app.location }),
            el('span', { text: '·' }),
            el('span', { class: 'tabular-nums', text: formatEventDateDisplay(app.event_date) }),
            app.logged_hours > 0 ? el('span', { class: 'tabular-nums', text: `· ${app.logged_hours} hrs` }) : null
          ])
        ])
      );
    }
    return;
  }

  // Hidden tab
  if (hiddenEvents.length === 0) {
    container.appendChild(el('div', { class: 'empty-state', text: 'No hidden opportunities.' }));
    return;
  }
  for (const ev of hiddenEvents) {
    container.appendChild(
      el('div', { class: 'vh-opp-card' }, [
        el('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;' }, [
          el('div', {}, [
            el('strong', { text: ev.title }),
            el('div', { class: 'vh-opp-org', text: ev.org_name })
          ]),
          el('button', {
            type: 'button',
            class: 'btn btn-outline btn-sm',
            text: 'Restore',
            onClick: () => toggleOpportunityPref(ev, 'none')
          })
        ])
      ])
    );
  }
}

async function toggleOpportunityPref(ev, prefType) {
  if (!currentUser) {
    showToast('Sign in as a Volunteer to save or hide opportunities.', 'info');
    return;
  }
  try {
    await apiFetch(`/api/events/${ev.id}/preference`, {
      method: 'POST',
      body: JSON.stringify({ type: prefType })
    });
    ev.is_saved = prefType === 'saved';
    ev.is_hidden = prefType === 'hidden';
    if (prefType === 'hidden' && selectedEventId === ev.id) {
      closeOpportunityDrawer();
    }
    renderDiscoveryWorkspace();
    if (selectedEventId === ev.id) {
      document.getElementById('drawer-save-btn').textContent = ev.is_saved ? 'Saved' : 'Save';
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openOpportunityDrawer(ev) {
  selectedEventId = ev.id;
  renderDiscoveryWorkspace();

  const overlay = document.getElementById('opportunity-drawer-overlay');
  const coverImg = document.getElementById('drawer-event-cover');
  if (coverImg) {
    if (ev.image_url) {
      coverImg.src = ev.image_url;
      coverImg.alt = ev.title;
      coverImg.style.display = 'block';
    } else {
      coverImg.style.display = 'none';
      coverImg.removeAttribute('src');
    }
  }
  document.getElementById('drawer-kicker').textContent = ev.org_verified === 'verified' ? 'Accredited organization' : 'Community organization';
  document.getElementById('drawer-opp-title').textContent = ev.title;
  document.getElementById('drawer-org-name').textContent = ev.org_name;
  document.getElementById('drawer-org-verified').textContent = ev.org_verified === 'verified' ? '· Verified' : '';

  const metaList = document.getElementById('drawer-meta-list');
  clearNode(metaList);
  const addMetaRow = (paths, label) => {
    metaList.appendChild(
      el('div', { class: 'vh-drawer-meta-row' }, [createSvgIcon(paths), el('span', { text: label })])
    );
  };
  addMetaRow(['M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z', 'M12 10a3 3 0 1 0 0.001 0'], ev.location);
  addMetaRow(['M20 7h-9', 'M14 17H5', 'M17 17a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M7 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'], `${ev.category}`);
  addMetaRow(['M12 6v6l4 2', 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z'], `${ev.schedule_type || 'On-site Shift'} · ${formatEventDateDisplay(ev.event_date)}`);
  addMetaRow(['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8'], `${ev.hours_credit || 4} verified service hours · ${ev.registered_count}/${ev.capacity} spots filled`);

  document.getElementById('drawer-posted-line').textContent = `Posted ${formatRelativeAge(ev.created_at)} · ${ev.applicant_count || 0} applicants`;

  const appliedIds = new Set((dashboardData?.applications || []).map(a => a.event_id));
  const alreadyApplied = appliedIds.has(ev.id);
  const applyBtn = document.getElementById('drawer-apply-btn');
  applyBtn.textContent = !currentUser ? 'Sign up to apply' : alreadyApplied ? 'Already applied' : 'Quick apply';
  applyBtn.disabled = alreadyApplied;
  document.getElementById('drawer-role-note-wrap').style.display = currentUser && !alreadyApplied ? 'block' : 'none';

  document.getElementById('drawer-save-btn').textContent = ev.is_saved ? 'Saved' : 'Save';

  // How you match section
  const matchSub = document.getElementById('drawer-match-subtitle');
  const matchList = document.getElementById('drawer-match-list');
  clearNode(matchList);

  if (!currentUser) {
    matchSub.textContent = 'Sign in and add your skills in Profile & Bio to see how your profile matches this opportunity.';
  } else {
    const userSkills = splitSkills(currentUser.skills);
    const reqSkills = splitSkills(ev.skills_needed);
    const matches = [];

    matches.push({
      matched: currentUser.verification_status === 'verified',
      label: currentUser.verification_status === 'verified' ? 'Platform ID verified' : 'ID verification needed before confirmation'
    });

    if (currentUser.location_city) {
      const cityLower = currentUser.location_city.toLowerCase();
      const locMatch = ev.location.toLowerCase().includes(cityLower) || cityLower.split(',')[0].trim() && ev.location.toLowerCase().includes(cityLower.split(',')[0].trim());
      matches.push({
        matched: Boolean(locMatch),
        label: locMatch ? `Location match (${currentUser.location_city})` : `Location: ${ev.location}`
      });
    }

    for (const req of reqSkills) {
      const has = userSkills.some(us => us.toLowerCase() === req.toLowerCase() || us.toLowerCase().includes(req.toLowerCase()));
      matches.push({ matched: has, label: req });
    }

    const matchedCount = matches.filter(m => m.matched).length;
    matchSub.textContent =
      reqSkills.length > 0 || currentUser.location_city
        ? `${matchedCount} of ${matches.length} credentials or preferences match your profile`
        : 'Add your skills and city in Profile & Bio to see detailed skill matching.';

    for (const m of matches) {
      matchList.appendChild(
        el('span', {
          class: `vh-match-item ${m.matched ? 'is-matched' : 'is-missing'}`,
          text: `${m.matched ? '✓' : '○'} ${m.label}`
        })
      );
    }
  }

  document.getElementById('drawer-description').textContent =
    ev.description || 'No additional description provided by the organization.';

  // About Organization
  const orgThumb = document.getElementById('drawer-org-thumb');
  clearNode(orgThumb);
  if (ev.org_avatar_url) {
    orgThumb.appendChild(el('img', { src: ev.org_avatar_url, alt: ev.org_name, referrerPolicy: 'no-referrer' }));
  } else {
    orgThumb.textContent = (ev.org_name || 'O')[0].toUpperCase();
  }
  document.getElementById('drawer-about-org-name').textContent = ev.org_name;
  document.getElementById('drawer-about-org-headline').textContent = ev.org_headline || ev.org_address || 'Community Organization';
  document.getElementById('drawer-about-org-bio').textContent =
    ev.org_bio || 'Registered organization hosting community volunteer opportunities on Volunteer Hub.';

  const linksWrap = document.getElementById('drawer-about-org-links');
  clearNode(linksWrap);
  if (ev.org_address) linksWrap.appendChild(el('span', { text: ev.org_address }));
  if (ev.org_website_url && /^https?:\/\//i.test(ev.org_website_url)) {
    if (ev.org_address) linksWrap.appendChild(el('span', { text: '·' }));
    linksWrap.appendChild(
      el('a', { href: ev.org_website_url, target: '_blank', rel: 'noopener noreferrer', text: 'Visit organization site' })
    );
  }

  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
}

function closeOpportunityDrawer() {
  const overlay = document.getElementById('opportunity-drawer-overlay');
  if (!overlay) return;
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
}

function renderSuspensionBanner() {
  const banner = document.getElementById('suspended-banner');
  if (dashboardData.user.account_status !== 'suspended') {
    banner.style.display = 'none';
    return;
  }
  banner.style.display = 'block';
  document.getElementById('suspended-reason').textContent = dashboardData.user.suspension_reason || 'Policy violation';
  const area = document.getElementById('suspended-appeal-area');
  clearNode(area);
  if (dashboardData.appeal) {
    area.appendChild(
      el('span', {
        text: `Appeal status: ${dashboardData.appeal.status}. ${dashboardData.appeal.decision_note || ''}`
      })
    );
  } else {
    const input = el('input', { type: 'text', placeholder: 'Explain why your suspension should be lifted...', style: 'max-width: 420px; margin-right: 0.5rem;' });
    const btn = el('button', {
      type: 'button',
      class: 'btn btn-blue btn-sm',
      text: 'Submit Appeal',
      onClick: async () => {
        try {
          await apiFetch('/api/appeals', { method: 'POST', body: JSON.stringify({ message: input.value.trim() }) });
          showToast('Appeal submitted.', 'success');
          await loadDashboard();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
    area.appendChild(input);
    area.appendChild(btn);
  }
}

function renderVerificationCard() {
  const status = dashboardData.user.verification_status;
  const badgeWrap = document.getElementById('verification-status-badge');
  clearNode(badgeWrap);
  badgeWrap.appendChild(statusBadge(status));

  const feedback = document.getElementById('verification-feedback');
  if (status === 'rejected' && dashboardData.user.verification_note) {
    feedback.style.display = 'block';
    feedback.textContent = `Resubmission requested: ${dashboardData.user.verification_note}`;
  } else {
    feedback.style.display = 'none';
  }

  const meta = document.getElementById('verification-meta');
  clearNode(meta);
  const doc = dashboardData.latestDocument;
  if (doc) {
    meta.appendChild(el('span', { text: `${doc.id_label || doc.doc_type}` }));
    if (doc.masked_reference) meta.appendChild(el('span', { text: `· Ref ${doc.masked_reference}` }));
    meta.appendChild(el('span', { class: 'tabular-nums', text: `· Uploaded ${formatShortDate(doc.uploaded_at)}` }));
    if (doc.file_purged_at) {
      meta.appendChild(el('span', { text: '· Image purged per retention policy' }));
    } else if (doc.delete_after) {
      meta.appendChild(el('span', { class: 'tabular-nums', text: `· Scheduled purge ${formatShortDate(doc.delete_after)}` }));
    }
  } else {
    meta.textContent = 'No ID uploaded yet.';
  }

  const previewBtn = document.getElementById('preview-own-id-btn');
  previewBtn.style.display = doc && !doc.file_purged_at ? 'inline-flex' : 'none';
}

function renderNotifications() {
  const list = document.getElementById('notif-list');
  const countBadge = document.getElementById('notif-count');
  clearNode(list);
  const notifs = dashboardData.notifications || [];
  const unread = notifs.filter(n => !n.is_read).length;
  if (unread > 0) {
    countBadge.textContent = unread;
    countBadge.style.display = 'inline-block';
  } else {
    countBadge.style.display = 'none';
  }

  if (notifs.length === 0) {
    list.appendChild(el('p', { style: 'padding: 0.75rem 0; color: var(--text-muted); font-size: 0.88rem;', text: 'No notifications yet.' }));
    return;
  }

  for (const n of notifs) {
    list.appendChild(
      el('div', { style: `padding: 0.6rem 0; border-bottom: 1px solid var(--light-gray); font-size: 0.86rem; ${n.is_read ? 'opacity: 0.75;' : 'font-weight: 600;'}` }, [
        el('div', { text: n.message }),
        el('div', { class: 'tabular-nums', style: 'font-size: 0.76rem; color: var(--text-muted); margin-top: 0.2rem;', text: formatShortDate(n.created_at) })
      ])
    );
  }
}

function renderGuestApplications() {
  const list = document.getElementById('user-activities-list');
  clearNode(list);
  list.appendChild(
    el('div', { class: 'empty-state' }, [
      el('p', { text: 'Sign in or create a Volunteer account to apply for opportunities and track your verified hours.' }),
      el('a', { href: 'register.html', class: 'btn btn-green btn-sm', style: 'margin-top: 0.75rem;', text: 'Sign Up as Volunteer' })
    ])
  );
}

function renderApplications() {
  const list = document.getElementById('user-activities-list');
  clearNode(list);
  const apps = dashboardData.applications || [];
  if (apps.length === 0) {
    list.appendChild(
      el('div', { class: 'empty-state' }, [
        el('p', { text: 'You have not applied to any opportunities yet. Browse Find opportunities to get started.' })
      ])
    );
    return;
  }

  for (const app of apps) {
    const attendanceParts = [];
    if (app.checked_in_at) attendanceParts.push(`Checked in ${formatShortDate(app.checked_in_at)}`);
    if (app.checked_out_at) attendanceParts.push(`Checked out ${formatShortDate(app.checked_out_at)}`);

    list.appendChild(
      el('div', { style: 'display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem;' }, [
        el('div', {}, [
          el('strong', { text: app.title }),
          el('div', { class: 'meta-line', style: 'margin-top: 0.2rem;' }, [
            el('span', { text: app.org_name }),
            el('span', { text: '·' }),
            el('span', { text: app.location }),
            el('span', { text: '·' }),
            el('span', { class: 'tabular-nums', text: formatEventDateDisplay(app.event_date) }),
            app.logged_hours > 0 ? el('span', { class: 'tabular-nums', text: `· ${app.logged_hours} hrs` }) : null
          ]),
          attendanceParts.length > 0
            ? el('div', { class: 'tabular-nums', style: 'font-size: 0.8rem; color: #166534; margin-top: 0.25rem;', text: attendanceParts.join(' · ') })
            : null,
          app.decision_note ? el('div', { style: 'font-size: 0.82rem; color: var(--text-muted); margin-top: 0.25rem;', text: `Note: ${app.decision_note}` }) : null
        ]),
        el('div', { style: 'display: flex; flex-direction: column; align-items: flex-end; gap: 0.4rem;' }, [
          statusBadge(app.status),
          el('div', { style: 'display: flex; gap: 0.4rem; flex-wrap: wrap; justify-content: flex-end;' }, [
            app.status === 'confirmed' && dashboardData?.qrCodeDataUrl
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-blue btn-sm',
                  text: 'Show QR Pass',
                  onClick: () => openQrModal()
                })
              : null,
            el('button', {
              type: 'button',
              class: 'btn btn-outline-muted btn-sm',
              text: 'Report Org',
              onClick: () => openReportModal('organization', app.org_id, app.org_name)
            })
          ])
        ])
      ])
    );
  }
}

function openReportModal(targetType, targetId, label) {
  document.getElementById('report-target-type').value = targetType;
  document.getElementById('report-target-id').value = String(targetId);
  document.getElementById('report-target-label').textContent = `Reporting ${targetType}: ${label}`;
  openModal(document.getElementById('report-modal'));
}
