// client/ui.js — Safe DOM construction (textContent only), accessible modals, and aria-live toasts

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined) continue;
    if (k === 'class') {
      node.className = v;
    } else if (k === 'text') {
      node.textContent = String(v);
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'disabled' || k === 'checked' || k === 'required') {
      if (v) node.setAttribute(k, '');
      node[k] = Boolean(v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

export function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

let toastRegion = null;
export function showToast(message, variant = 'info') {
  if (!toastRegion) {
    toastRegion = document.getElementById('toast-region');
    if (!toastRegion) {
      toastRegion = el('div', { id: 'toast-region', class: 'toast-region', 'aria-live': 'polite', role: 'status' });
      document.body.appendChild(toastRegion);
    }
  }
  const toast = el('div', {
    class: `toast ${variant === 'success' ? 'toast-success' : variant === 'error' ? 'toast-error' : ''}`,
    text: message
  });
  toastRegion.appendChild(toast);
  setTimeout(() => {
    if (toast.parentElement) toast.remove();
  }, 4200);
}

let activeModal = null;
let lastFocusedElement = null;

function handleModalKeydown(e) {
  if (!activeModal) return;
  if (e.key === 'Escape') {
    closeModal(activeModal);
    return;
  }
  if (e.key === 'Tab') {
    const focusables = activeModal.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

export function openModal(modalEl) {
  if (!modalEl) return;
  lastFocusedElement = document.activeElement;
  activeModal = modalEl;
  modalEl.classList.add('open');
  modalEl.setAttribute('aria-hidden', 'false');
  document.addEventListener('keydown', handleModalKeydown);
  const firstInput = modalEl.querySelector('input, select, textarea, button:not([disabled])');
  if (firstInput) firstInput.focus();
}

export function closeModal(modalEl) {
  if (!modalEl) return;
  modalEl.classList.remove('open');
  modalEl.setAttribute('aria-hidden', 'true');
  document.removeEventListener('keydown', handleModalKeydown);
  activeModal = null;
  modalEl.dispatchEvent(new CustomEvent('vh:modal-closed'));
  if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
    lastFocusedElement.focus();
  }
}

export function statusBadge(status) {
  const s = String(status || 'unverified').toLowerCase();
  const map = {
    verified: ['status-verified', 'Verified'],
    confirmed: ['status-verified', 'Confirmed'],
    completed: ['status-verified', 'Completed'],
    active: ['status-verified', 'Active'],
    approved: ['status-verified', 'Approved'],
    resolved: ['status-verified', 'Resolved'],
    pending: ['status-pending', 'Pending Review'],
    pending_approval: ['status-pending', 'Pending Approval'],
    resubmitted: ['status-pending', 'Resubmitted'],
    under_review: ['status-pending', 'Under Review'],
    open: ['status-pending', 'Open'],
    rejected: ['status-rejected', 'Needs Resubmission'],
    declined: ['status-rejected', 'Declined'],
    suspended: ['status-rejected', 'Suspended'],
    hidden: ['status-rejected', 'Hidden'],
    dismissed: ['status-neutral', 'Dismissed'],
    draft: ['status-neutral', 'Draft'],
    absent: ['status-rejected', 'Absent'],
    unverified: ['status-neutral', 'Not Submitted']
  };
  const [cls, label] = map[s] || ['status-neutral', s];
  return el('span', { class: `status-label ${cls}`, text: label });
}

export function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatEventDateDisplay(raw) {
  const text = String(raw || '').trim();
  if (!text) return '—';
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return text;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hasTime = m[4] !== undefined && m[5] !== undefined;
  const hour = hasTime ? Number(m[4]) : 8;
  const minute = hasTime ? Number(m[5]) : 0;
  const d = new Date(year, month, day, hour, minute);
  if (Number.isNaN(d.getTime())) return text;
  const datePart = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  if (!hasTime) return datePart;
  const timePart = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${datePart} · ${timePart}`;
}

export function initNavbarCommon() {
  const hamburger = document.getElementById('hamburger-menu');
  const navLinks = document.getElementById('nav-links');
  if (hamburger && navLinks) {
    hamburger.addEventListener('click', () => navLinks.classList.toggle('show'));
  }

  const profileCircle = document.getElementById('profile-circle');
  const profileDropdown = document.getElementById('profile-dropdown');
  if (profileCircle && profileDropdown) {
    profileCircle.addEventListener('click', e => {
      e.stopPropagation();
      profileDropdown.classList.toggle('show');
    });
    document.addEventListener('click', () => profileDropdown.classList.remove('show'));
  }
}
