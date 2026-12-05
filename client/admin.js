// client/admin.js — Moderator & Super Admin Portal Controller
import { apiFetch, setCsrfToken } from './api.js';
import { el, clearNode, showToast, openModal, closeModal, statusBadge, formatShortDate } from './ui.js';

let staffState = null;
let activeReport = null;

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('staff-brand-link')?.addEventListener('click', e => {
    e.preventDefault();
    const consoleEl = document.getElementById('staff-console');
    if (consoleEl && consoleEl.style.display !== 'none') {
      const firstTab = document.querySelector('.tab[data-tab]');
      if (firstTab) firstTab.click();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    window.location.href = 'index.html';
  });

  // Tab Switching (keyboard accessible)
  document.querySelectorAll('.tab[data-tab]').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => {
      const targetId = tabBtn.getAttribute('data-tab');
      document.querySelectorAll('.tab[data-tab]').forEach(t => {
        const active = t === tabBtn;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      document.querySelectorAll('.tab-panel').forEach(p => {
        p.classList.toggle('active', p.id === targetId);
      });
    });
  });

  document.getElementById('staff-logout-btn')?.addEventListener('click', async () => {
    await apiFetch('/api/staff/logout', { method: 'POST', body: JSON.stringify({}) });
    window.location.reload();
  });

  // First-Run Setup Form
  document.getElementById('staff-setup-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const alertBox = document.getElementById('setup-alert');
    alertBox.style.display = 'none';
    try {
      await apiFetch('/api/staff/setup', {
        method: 'POST',
        body: JSON.stringify({
          setup_token: document.getElementById('setup-token').value.trim(),
          name: document.getElementById('setup-name').value.trim(),
          email: document.getElementById('setup-email').value.trim(),
          password: document.getElementById('setup-password').value
        })
      });
      showToast('Super Admin account created!', 'success');
      await initPortal();
    } catch (err) {
      alertBox.textContent = err.message;
      alertBox.style.display = 'block';
    }
  });

  // Accept Invite Form
  document.getElementById('staff-invite-accept-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const alertBox = document.getElementById('invite-alert');
    alertBox.style.display = 'none';
    const token = new URLSearchParams(window.location.search).get('invite') || '';
    try {
      await apiFetch('/api/staff/accept-invite', {
        method: 'POST',
        body: JSON.stringify({
          invite_token: token,
          password: document.getElementById('invite-password').value
        })
      });
      window.history.replaceState({}, '', 'admin_dashboard.html');
      showToast('Staff account activated!', 'success');
      await initPortal();
    } catch (err) {
      alertBox.textContent = err.message;
      alertBox.style.display = 'block';
    }
  });

  // Staff Login Form
  document.getElementById('staff-login-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const alertBox = document.getElementById('staff-login-alert');
    alertBox.style.display = 'none';
    try {
      const res = await apiFetch('/api/staff/login', {
        method: 'POST',
        body: JSON.stringify({
          email: document.getElementById('staff-email').value.trim(),
          password: document.getElementById('staff-password').value,
          totp_code: document.getElementById('staff-totp-code').value.trim()
        })
      });
      if (res.requireTotp) {
        document.getElementById('staff-totp-group').style.display = 'block';
        document.getElementById('staff-totp-code').focus();
        showToast('Enter your 6-digit authenticator code.', 'info');
        return;
      }
      await initPortal();
    } catch (err) {
      alertBox.textContent = err.message;
      alertBox.style.display = 'block';
    }
  });

  // Report filters
  ['report-filter-status', 'report-sort', 'report-search'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', renderReports);
    document.getElementById(id)?.addEventListener('change', renderReports);
  });

  document.getElementById('select-all-reports')?.addEventListener('change', e => {
    document.querySelectorAll('.report-select-cb').forEach(cb => {
      cb.checked = e.target.checked;
    });
  });

  document.getElementById('bulk-resolve-btn')?.addEventListener('click', () => handleBulkAction('resolve'));
  document.getElementById('bulk-dismiss-btn')?.addEventListener('click', () => handleBulkAction('dismiss'));

  // Staff Invite Generation (Super Admin)
  document.getElementById('staff-invite-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/staff/invites', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('inv-name').value.trim(),
          email: document.getElementById('inv-email').value.trim(),
          role: document.getElementById('inv-role').value
        })
      });
      const box = document.getElementById('invite-link-result');
      box.style.display = 'block';
      box.textContent = `Single-use 48h invite link: ${window.location.origin}${res.invitePath}`;
      document.getElementById('staff-invite-form').reset();
      showToast('Invite link generated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // System Settings (Super Admin)
  document.getElementById('staff-settings-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiFetch('/api/staff/settings', {
        method: 'POST',
        body: JSON.stringify({
          require_staff_totp: document.getElementById('setting-require-totp').checked,
          id_retention_days: Number(document.getElementById('setting-retention-days').value)
        })
      });
      showToast('System settings updated.', 'success');
      await loadConsole();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // TOTP Setup Modal
  const totpModal = document.getElementById('totp-modal');
  const openTotpFlow = async () => {
    try {
      const res = await apiFetch('/api/staff/totp/setup', { method: 'POST', body: JSON.stringify({}) });
      const qrWrap = document.getElementById('totp-qr-wrap');
      clearNode(qrWrap);
      qrWrap.appendChild(el('img', { src: res.qrDataUrl, alt: 'TOTP QR Code', width: 180, height: 180 }));
      document.getElementById('totp-secret-text').textContent = `Manual Key: ${res.secret}`;
      openModal(totpModal);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  document.getElementById('open-totp-btn')?.addEventListener('click', openTotpFlow);
  document.getElementById('banner-totp-btn')?.addEventListener('click', openTotpFlow);
  document.getElementById('close-totp-btn')?.addEventListener('click', () => closeModal(totpModal));
  document.getElementById('totp-verify-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiFetch('/api/staff/totp/verify', {
        method: 'POST',
        body: JSON.stringify({ code: document.getElementById('totp-verify-code').value.trim() })
      });
      closeModal(totpModal);
      showToast('Two-factor authentication enabled!', 'success');
      await loadConsole();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('close-se-btn')?.addEventListener('click', () => {
    closeModal(document.getElementById('staff-evidence-modal'));
  });

  await initPortal();
});

async function initPortal() {
  const invite = new URLSearchParams(window.location.search).get('invite') || '';
  const statusUrl = invite ? `/api/staff/status?invite=${encodeURIComponent(invite)}` : '/api/staff/status';
  const status = await apiFetch(statusUrl);
  if (status.csrfToken) setCsrfToken(status.csrfToken);

  const banner = document.getElementById('staff-session-banner');
  if (status.sessionExpired) {
    banner.style.display = 'block';
    banner.textContent = 'Your staff session expired after 30 minutes of inactivity. Please sign in again.';
  } else {
    banner.style.display = 'none';
  }

  document.getElementById('staff-setup-card').style.display = 'none';
  document.getElementById('staff-invite-card').style.display = 'none';
  document.getElementById('staff-login-card').style.display = 'none';
  document.getElementById('staff-console').style.display = 'none';
  document.getElementById('staff-logout-btn').style.display = 'none';
  document.getElementById('open-totp-btn').style.display = 'none';
  document.getElementById('admin-xampp-btn').style.display = 'none';

  if (status.staff) {
    document.getElementById('staff-console').style.display = 'block';
    document.getElementById('staff-logout-btn').style.display = 'inline-flex';
    document.getElementById('open-totp-btn').style.display = 'inline-flex';
    await loadConsole();
    return;
  }

  if (status.needsSetup) {
    const tokenGroup = document.getElementById('setup-token-group');
    const tokenInput = document.getElementById('setup-token');
    if (tokenGroup) tokenGroup.style.display = status.setupTokenRequired ? 'block' : 'none';
    if (tokenInput) tokenInput.required = Boolean(status.setupTokenRequired);
    document.getElementById('staff-setup-card').style.display = 'block';
  } else if (status.inviteInfo) {
    document.getElementById('staff-invite-card').style.display = 'block';
    document.getElementById('invite-summary').textContent = `Invited: ${status.inviteInfo.name} (${status.inviteInfo.email}) as ${status.inviteInfo.role.replace('_', ' ')}.`;
  } else {
    document.getElementById('staff-login-card').style.display = 'block';
  }
}

async function loadConsole() {
  try {
    staffState = await apiFetch('/api/staff/dashboard');
  } catch (err) {
    if (err.status === 401) {
      await initPortal();
      return;
    }
    showToast(err.message, 'error');
    return;
  }

  const s = staffState.staff;
  document.getElementById('must-totp-banner').style.display = s.mustSetupTotp ? 'block' : 'none';
  document.getElementById('admin-xampp-btn').style.display = s.role === 'super_admin' ? 'inline-flex' : 'none';
  document.getElementById('tab-btn-staff').style.display = s.role === 'super_admin' ? 'inline-block' : 'none';

  const idLine = document.getElementById('staff-identity-line');
  clearNode(idLine);
  idLine.appendChild(el('span', { text: `Signed in as ${s.name}` }));
  idLine.appendChild(el('span', { text: '·' }));
  idLine.appendChild(el('span', { text: s.role === 'super_admin' ? 'Super Admin' : 'Moderator' }));
  idLine.appendChild(el('span', { text: '·' }));
  idLine.appendChild(el('span', { text: s.totp_enabled ? '2FA Enabled' : '2FA Off' }));

  document.getElementById('summary-open-reports').textContent = staffState.summary.openCount;
  document.getElementById('summary-oldest-report').textContent = staffState.summary.oldestOpenAt
    ? formatShortDate(staffState.summary.oldestOpenAt)
    : 'None';
  document.getElementById('summary-avg-time').textContent = `${staffState.summary.avgResolutionHours} hrs`;

  if (s.role === 'super_admin') {
    document.getElementById('setting-require-totp').checked = staffState.settings.require_staff_totp;
    document.getElementById('setting-retention-days').value = String(staffState.settings.id_retention_days);
    renderStaffMembers();
  }

  renderReports();
  renderAppeals();
  renderVerificationsAndEvents();
  renderAuditLog();
}

function renderReports() {
  const tbody = document.getElementById('reports-tbody');
  clearNode(tbody);
  const statusFilter = document.getElementById('report-filter-status').value;
  const sortMode = document.getElementById('report-sort').value;
  const q = document.getElementById('report-search').value.trim().toLowerCase();

  let list = [...(staffState.reports || [])].filter(r => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (
      q &&
      !r.target_label.toLowerCase().includes(q) &&
      !r.reporter_name.toLowerCase().includes(q) &&
      !r.category.toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  if (sortMode === 'oldest') {
    list.sort((a, b) => a.id - b.id);
  } else if (sortMode === 'most_reported') {
    list.sort((a, b) => b.target_active_reports - a.target_active_reports || b.id - a.id);
  } else {
    list.sort((a, b) => b.id - a.id);
  }

  if (list.length === 0) {
    tbody.appendChild(el('tr', {}, [el('td', { colspan: '8', class: 'empty-state', text: 'No reports match your filters.' })]));
    return;
  }

  for (const r of list) {
    tbody.appendChild(
      el('tr', {}, [
        el('td', {}, [el('input', { type: 'checkbox', class: 'report-select-cb', value: String(r.id), 'aria-label': `Select report ${r.id}` })]),
        el('td', { class: 'tabular-nums', text: `#${r.id}` }),
        el('td', {}, [
          el('strong', { text: r.target_label }),
          el('div', { class: 'meta-line' }, [
            el('span', { text: r.target_type }),
            el('span', { text: '·' }),
            el('span', { class: 'tabular-nums', text: `${r.target_active_reports} active reports` })
          ])
        ]),
        el('td', { text: r.category }),
        el('td', {}, [
          el('span', { text: r.reporter_name }),
          el('div', { style: 'font-size: 0.78rem; color: var(--text-muted);', text: r.reporter_role })
        ]),
        el('td', {}, [statusBadge(r.status)]),
        el('td', { class: 'tabular-nums', text: formatShortDate(r.created_at) }),
        el('td', {}, [
          el('button', {
            type: 'button',
            class: 'btn btn-blue btn-sm',
            text: 'Inspect',
            onClick: () => openReportDetailModal(r)
          })
        ])
      ])
    );
  }
}

async function handleBulkAction(action) {
  const ids = Array.from(document.querySelectorAll('.report-select-cb:checked')).map(cb => Number(cb.value));
  if (ids.length === 0) return showToast('Select at least one report.', 'error');
  try {
    await apiFetch('/api/staff/reports/bulk', {
      method: 'POST',
      body: JSON.stringify({ ids, action })
    });
    showToast(`Updated ${ids.length} reports.`, 'success');
    await loadConsole();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openReportDetailModal(r) {
  activeReport = r;
  const meta = document.getElementById('rd-meta');
  clearNode(meta);
  meta.appendChild(el('span', { text: `Report #${r.id}` }));
  meta.appendChild(el('span', { text: '·' }));
  meta.appendChild(el('span', { text: `${r.target_type}: ${r.target_label}` }));
  meta.appendChild(el('span', { text: '·' }));
  meta.appendChild(el('span', { text: r.category }));

  document.getElementById('rd-credibility').textContent =
    `Reporter: ${r.reporter_name} (${r.reporter_role}) · History: ${r.reporter_total_reports} total reports, ${r.reporter_dismissed_reports} dismissed · Active reports on target: ${r.target_active_reports}`;
  document.getElementById('rd-description').textContent = r.description;
  document.getElementById('rd-notes').value = r.moderator_notes || '';

  const evWrap = document.getElementById('rd-evidence-btn-wrap');
  clearNode(evWrap);
  if (r.evidence_doc_id) {
    evWrap.appendChild(
      el('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm',
        text: 'Inspect Target Evidence Document',
        onClick: () => openStaffEvidenceModal(r.evidence_doc_id)
      })
    );
  }

  const actions = document.getElementById('rd-actions');
  clearNode(actions);
  const runAction = async action => {
    try {
      await apiFetch(`/api/staff/reports/${r.id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action, notes: document.getElementById('rd-notes').value.trim() })
      });
      closeModal(document.getElementById('report-detail-modal'));
      showToast('Moderation action applied.', 'success');
      await loadConsole();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  actions.appendChild(el('button', { type: 'button', class: 'btn btn-outline-muted btn-sm', text: 'Close', onClick: () => closeModal(document.getElementById('report-detail-modal')) }));
  actions.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-sm', text: 'Assign to Me', onClick: () => runAction('assign_self') }));
  actions.appendChild(el('button', { type: 'button', class: 'btn btn-outline-muted btn-sm', text: 'Dismiss', onClick: () => runAction('dismiss') }));
  actions.appendChild(el('button', { type: 'button', class: 'btn btn-green btn-sm', text: 'Resolve', onClick: () => runAction('resolve') }));
  if (r.target_type === 'event') {
    actions.appendChild(el('button', { type: 'button', class: 'btn btn-danger btn-sm', text: 'Hide Event', onClick: () => runAction('hide_event') }));
    actions.appendChild(el('button', { type: 'button', class: 'btn btn-blue btn-sm', text: 'Restore Event', onClick: () => runAction('restore_event') }));
  } else {
    actions.appendChild(el('button', { type: 'button', class: 'btn btn-danger btn-sm', text: 'Suspend Account', onClick: () => runAction('suspend_target') }));
    actions.appendChild(el('button', { type: 'button', class: 'btn btn-blue btn-sm', text: 'Reinstate Account', onClick: () => runAction('reinstate_target') }));
  }

  openModal(document.getElementById('report-detail-modal'));
}

function openStaffEvidenceModal(docId) {
  const stage = document.getElementById('se-stage');
  clearNode(stage);
  stage.appendChild(el('img', { src: `/api/evidence/${docId}/view`, alt: 'Evidence document preview' }));
  stage.appendChild(el('div', { class: 'evidence-watermark', text: 'For Volunteer Hub verification only' }));
  openModal(document.getElementById('staff-evidence-modal'));
}

function renderAppeals() {
  const tbody = document.getElementById('appeals-tbody');
  clearNode(tbody);
  const appeals = staffState.appeals || [];
  if (appeals.length === 0) {
    tbody.appendChild(el('tr', {}, [el('td', { colspan: '6', class: 'empty-state', text: 'No suspension appeals submitted.' })]));
    return;
  }
  for (const a of appeals) {
    const label = a.role === 'organization' ? a.org_name || a.email : `${a.first_name || ''} ${a.last_name || ''}`.trim() || a.email;
    const decideWrap = el('td', {});
    if (a.status === 'pending') {
      decideWrap.appendChild(
        el('div', { style: 'display: flex; gap: 0.35rem; flex-wrap: wrap;' }, [
          el('button', {
            type: 'button',
            class: 'btn btn-green btn-sm',
            text: 'Approve & Reinstate',
            onClick: async () => {
              try {
                await apiFetch(`/api/staff/appeals/${a.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approve', note: 'Reinstated on appeal' }) });
                showToast('Appeal approved.', 'success');
                await loadConsole();
              } catch (err) {
                showToast(err.message, 'error');
              }
            }
          }),
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            text: 'Reject',
            onClick: async () => {
              try {
                await apiFetch(`/api/staff/appeals/${a.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'reject', note: 'Suspension upheld' }) });
                showToast('Appeal rejected.', 'info');
                await loadConsole();
              } catch (err) {
                showToast(err.message, 'error');
              }
            }
          })
        ])
      );
    } else {
      decideWrap.textContent = a.decided_by_name ? `By ${a.decided_by_name}` : 'Decided';
    }

    tbody.appendChild(
      el('tr', {}, [
        el('td', {}, [el('strong', { text: label }), el('div', { style: 'font-size: 0.78rem; color: var(--text-muted);', text: a.role })]),
        el('td', { text: a.suspension_reason || '—' }),
        el('td', { text: a.message }),
        el('td', { text: a.original_actor_name || '—' }),
        el('td', {}, [statusBadge(a.status)]),
        decideWrap
      ])
    );
  }
}

function renderVerificationsAndEvents() {
  const vList = document.getElementById('staff-verifications-list');
  clearNode(vList);
  const docs = staffState.verifications || [];
  if (docs.length === 0) {
    vList.appendChild(el('div', { class: 'empty-state', text: 'No verification documents submitted yet.' }));
  } else {
    for (const d of docs) {
      const ownerName = d.role === 'organization' ? d.org_name : `${d.first_name || ''} ${d.last_name || ''}`.trim();
      vList.appendChild(
        el('div', {}, [
          el('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;' }, [
            el('strong', { text: `${ownerName} (${d.doc_type})` }),
            statusBadge(d.review_status)
          ]),
          el('div', { class: 'meta-line', style: 'margin: 0.25rem 0 0.6rem;' }, [
            el('span', { text: d.id_label || d.doc_type }),
            d.masked_reference ? el('span', { text: `· Ref ${d.masked_reference}` }) : null,
            el('span', { class: 'tabular-nums', text: `· ${formatShortDate(d.uploaded_at)}` })
          ]),
          el('div', { style: 'display: flex; gap: 0.4rem; flex-wrap: wrap;' }, [
            !d.file_purged_at
              ? el('button', { type: 'button', class: 'btn btn-outline btn-sm', text: 'View Evidence', onClick: () => openStaffEvidenceModal(d.id) })
              : null,
            d.review_status === 'pending'
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-green btn-sm',
                  text: 'Approve',
                  onClick: async () => {
                    await apiFetch(`/api/staff/verifications/${d.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) });
                    showToast('Evidence approved.', 'success');
                    await loadConsole();
                  }
                })
              : null,
            d.review_status === 'pending'
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-danger btn-sm',
                  text: 'Reject',
                  onClick: async () => {
                    await apiFetch(`/api/staff/verifications/${d.id}/decide`, {
                      method: 'POST',
                      body: JSON.stringify({ decision: 'reject', rejection_preset: 'blurry_image', note: 'Please upload a clearer photo.' })
                    });
                    showToast('Evidence rejected.', 'info');
                    await loadConsole();
                  }
                })
              : null
          ])
        ])
      );
    }
  }

  const eList = document.getElementById('staff-events-list');
  clearNode(eList);
  const evs = staffState.pendingEvents || [];
  if (evs.length === 0) {
    eList.appendChild(el('div', { class: 'empty-state', text: 'No events currently held or hidden.' }));
  } else {
    for (const ev of evs) {
      eList.appendChild(
        el('div', {}, [
          el('div', { style: 'display: flex; justify-content: space-between; align-items: center;' }, [
            el('strong', { text: ev.title }),
            statusBadge(ev.visibility)
          ]),
          el('div', { class: 'meta-line', style: 'margin: 0.25rem 0 0.6rem;' }, [
            el('span', { text: ev.org_name }),
            el('span', { text: '·' }),
            el('span', { text: ev.location }),
            el('span', { text: '·' }),
            el('span', { class: 'tabular-nums', text: ev.event_date })
          ]),
          el('div', { style: 'display: flex; gap: 0.4rem;' }, [
            el('button', {
              type: 'button',
              class: 'btn btn-green btn-sm',
              text: 'Approve / Activate',
              onClick: async () => {
                await apiFetch(`/api/staff/events/${ev.id}/moderate`, { method: 'POST', body: JSON.stringify({ visibility: 'active' }) });
                showToast('Event activated.', 'success');
                await loadConsole();
              }
            }),
            ev.visibility !== 'hidden'
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-danger btn-sm',
                  text: 'Hide Event',
                  onClick: async () => {
                    await apiFetch(`/api/staff/events/${ev.id}/moderate`, { method: 'POST', body: JSON.stringify({ visibility: 'hidden' }) });
                    showToast('Event hidden.', 'info');
                    await loadConsole();
                  }
                })
              : null
          ])
        ])
      );
    }
  }
}

function renderStaffMembers() {
  const tbody = document.getElementById('staff-members-tbody');
  clearNode(tbody);
  for (const m of staffState.staffMembers || []) {
    const isSelf = m.id === staffState.staff.id;
    const actions = el('td', {}, [
      el('div', { style: 'display: flex; gap: 0.35rem; flex-wrap: wrap;' }, [
        !isSelf
          ? el('button', {
              type: 'button',
              class: 'btn btn-outline btn-sm',
              text: m.role === 'super_admin' ? 'Make Moderator' : 'Make Super Admin',
              onClick: async () => {
                try {
                  await apiFetch(`/api/staff/members/${m.id}/role`, {
                    method: 'POST',
                    body: JSON.stringify({ role: m.role === 'super_admin' ? 'moderator' : 'super_admin' })
                  });
                  showToast('Role updated.', 'success');
                  await loadConsole();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          : el('span', { style: 'font-size: 0.8rem; color: var(--text-muted);', text: '(You)' }),
        !isSelf
          ? el('button', {
              type: 'button',
              class: m.status === 'active' ? 'btn btn-danger btn-sm' : 'btn btn-green btn-sm',
              text: m.status === 'active' ? 'Suspend' : 'Reinstate',
              onClick: async () => {
                try {
                  await apiFetch(`/api/staff/members/${m.id}/status`, {
                    method: 'POST',
                    body: JSON.stringify({ status: m.status === 'active' ? 'suspended' : 'active' })
                  });
                  showToast('Staff status updated.', 'success');
                  await loadConsole();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
          : null
      ])
    ]);

    tbody.appendChild(
      el('tr', {}, [
        el('td', { text: m.name }),
        el('td', { text: m.email }),
        el('td', { text: m.role === 'super_admin' ? 'Super Admin' : 'Moderator' }),
        el('td', {}, [statusBadge(m.status)]),
        el('td', { text: m.totp_enabled ? 'Enabled' : 'Off' }),
        el('td', { class: 'tabular-nums', text: formatShortDate(m.last_login) }),
        actions
      ])
    );
  }
}

function renderAuditLog() {
  const tbody = document.getElementById('audit-tbody');
  clearNode(tbody);
  const entries = staffState.auditLog || [];
  if (entries.length === 0) {
    tbody.appendChild(el('tr', {}, [el('td', { colspan: '6', class: 'empty-state', text: 'No audit events recorded yet.' })]));
    return;
  }
  for (const row of entries) {
    tbody.appendChild(
      el('tr', {}, [
        el('td', { class: 'tabular-nums', text: new Date(row.created_at).toLocaleString() }),
        el('td', { text: row.actor_label }),
        el('td', { text: row.action }),
        el('td', { text: row.target }),
        el('td', { text: row.reason || '—' }),
        el('td', { class: 'tabular-nums', text: row.ip_address || '—' })
      ])
    );
  }
}
