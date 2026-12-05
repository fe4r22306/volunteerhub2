// script.js — Entry script for Home, Login, and Registration flows
import { apiFetch, compressImageIfNeeded, uploadWithProgress, ensureCsrfToken } from './client/api.js';
import { el, clearNode, initNavbarCommon, openModal, closeModal, showToast } from './client/ui.js';

document.addEventListener('DOMContentLoaded', async () => {
  initNavbarCommon();

  // Registration toggle (Volunteer vs Organization)
  const registerToggle = document.getElementById('register-toggle');
  if (registerToggle) {
    const regBtns = registerToggle.querySelectorAll('.toggle-btn');
    const volunteerForm = document.getElementById('volunteer-form');
    const orgForm = document.getElementById('organization-form');

    const activateTab = targetId => {
      regBtns.forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-target') === targetId);
      });
      if (volunteerForm && orgForm) {
        volunteerForm.style.display = targetId === 'volunteer-form' ? 'block' : 'none';
        orgForm.style.display = targetId === 'organization-form' ? 'block' : 'none';
      }
    };

    const params = new URLSearchParams(window.location.search);
    if (params.get('type') === 'organization') {
      activateTab('organization-form');
    }

    regBtns.forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        activateTab(btn.getAttribute('data-target'));
      });
    });
  }

  // Show/Hide Password Toggle
  document.querySelectorAll('.toggle-pwd').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const input = btn.previousElementSibling;
      if (input && input.type === 'password') {
        input.type = 'text';
        btn.textContent = 'Hide';
      } else if (input) {
        input.type = 'password';
        btn.textContent = 'Show';
      }
    });
  });

  // Pre-fetch CSRF token on login/register pages
  if (document.getElementById('login-form') || document.getElementById('volunteer-form')) {
    try {
      await ensureCsrfToken();
    } catch {
      // ignore if offline
    }
  }

  function isValidPhPhone(phone) {
    const compact = String(phone || '').replace(/[\s\-().]/g, '');
    return /^(?:\+?63|0)9\d{9}$/.test(compact);
  }

  function isValidBirthday(value) {
    const str = String(value || '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return false;
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    return str <= todayIso;
  }

  const birthdayInput = document.getElementById('v_birthday');
  if (birthdayInput) {
    birthdayInput.max = new Date().toISOString().slice(0, 10);
  }

  function findErrorElement(input) {
    return (
      input.closest('.form-group')?.querySelector('.error-msg') ||
      input.parentElement?.querySelector('.error-msg') ||
      null
    );
  }

  function clearError(input) {
    input.classList.remove('is-invalid');
    input.style.borderColor = '';
    const errEl = findErrorElement(input);
    if (errEl) {
      errEl.textContent = '';
      errEl.style.display = 'none';
    }
  }

  function showError(input, errorElement, message) {
    input.classList.add('is-invalid');
    input.style.borderColor = 'var(--error-red)';
    if (errorElement) {
      errorElement.textContent = message;
      errorElement.style.display = 'block';
    }
  }

  function validateFormInputs(form) {
    let isValid = true;
    form.querySelectorAll('input[required], select[required]').forEach(input => {
      const errorMsg = findErrorElement(input);
      clearError(input);

      if (input.type === 'checkbox') {
        if (!input.checked) {
          showError(input, errorMsg, 'Please agree to the Terms of Service and Privacy Policy.');
          isValid = false;
        }
        return;
      }

      const val = input.value.trim();
      if (!val) {
        showError(input, errorMsg, 'This field is required.');
        isValid = false;
      } else if (input.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
        showError(input, errorMsg, 'Enter a valid email address.');
        isValid = false;
      } else if (input.type === 'tel' && form.id !== 'login-form' && !isValidPhPhone(val)) {
        showError(input, errorMsg, 'Enter a valid Philippine mobile number (09XX XXX XXXX or +63).');
        isValid = false;
      } else if (input.type === 'date' && !isValidBirthday(val)) {
        showError(input, errorMsg, 'Enter a valid birthday (not in the future).');
        isValid = false;
      } else if (
        input.type === 'password' &&
        input.name === 'password' &&
        form.id !== 'login-form' &&
        (input.value.length < 8 || !/\d/.test(input.value))
      ) {
        showError(input, errorMsg, 'Use at least 8 characters including a number.');
        isValid = false;
      }
    });

    const pwd = form.querySelector('input[name="password"]');
    const confirmPwd = form.querySelector('input[name="confirm_password"]');
    if (pwd && confirmPwd && pwd.value !== confirmPwd.value) {
      const errorMsg = findErrorElement(confirmPwd);
      showError(confirmPwd, errorMsg, 'Passwords do not match.');
      isValid = false;
    }
    return isValid;
  }

  // Clear inline errors live when user edits fields
  document.querySelectorAll('.validate-form input, .validate-form select').forEach(input => {
    const evt = input.tagName === 'SELECT' || input.type === 'checkbox' || input.type === 'date' ? 'change' : 'input';
    input.addEventListener(evt, () => clearError(input));
  });

  function bindPasswordStrength(inputId, feedbackId, lenId, numId, labelId) {
    const pwdInput = document.getElementById(inputId);
    const feedback = document.getElementById(feedbackId);
    const ruleLen = document.getElementById(lenId);
    const ruleNum = document.getElementById(numId);
    const labelEl = document.getElementById(labelId);
    if (!pwdInput || !feedback || !ruleLen || !ruleNum || !labelEl) return;
    const bars = Array.from(feedback.querySelectorAll('.pwd-bar'));

    const update = () => {
      const val = pwdInput.value;
      const hasLen = val.length >= 8;
      const hasNum = /\d/.test(val);
      const hasUpperLower = /[a-z]/.test(val) && /[A-Z]/.test(val);
      const hasSpecial = /[^A-Za-z0-9]/.test(val);

      ruleLen.classList.toggle('met', hasLen);
      ruleNum.classList.toggle('met', hasNum);

      let score = 0;
      if (val.length > 0) score = 1;
      if (hasLen && hasNum) score = 2;
      if (hasLen && hasNum && (hasUpperLower || val.length >= 11)) score = 3;
      if (hasLen && hasNum && hasUpperLower && (hasSpecial || val.length >= 12)) score = 4;

      const levels = ['', 'weak', 'fair', 'good', 'strong'];
      const labels = ['Strength', 'Weak', 'Fair', 'Good', 'Strong'];
      bars.forEach((b, idx) => {
        b.className = `pwd-bar${idx < score ? ` ${levels[score]}` : ''}`;
      });
      labelEl.textContent = labels[score];
    };

    pwdInput.addEventListener('input', update);
    update();
  }

  bindPasswordStrength('v_password', 'v-pwd-feedback', 'v-rule-len', 'v-rule-num', 'v-pwd-strength-label');
  bindPasswordStrength('o_password', 'o-pwd-feedback', 'o-rule-len', 'o-rule-num', 'o-pwd-strength-label');

  function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function bindUploadDropzone(dropzoneId, inputId, nameId, sizeId, removeBtnId, onFileChange) {
    const dropzone = document.getElementById(dropzoneId);
    const fileInput = document.getElementById(inputId);
    const nameEl = document.getElementById(nameId);
    const sizeEl = document.getElementById(sizeId);
    const removeBtn = document.getElementById(removeBtnId);
    if (!dropzone || !fileInput) return;

    const acceptedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

    const syncFileDisplay = () => {
      const file = fileInput.files?.[0] || null;
      if (file) {
        dropzone.classList.add('has-file');
        if (nameEl) nameEl.textContent = file.name;
        if (sizeEl) sizeEl.textContent = formatFileSize(file.size);
      } else {
        dropzone.classList.remove('has-file');
        if (nameEl) nameEl.textContent = '';
        if (sizeEl) sizeEl.textContent = '';
      }
      if (typeof onFileChange === 'function') onFileChange(file);
    };

    const assignFile = file => {
      if (!file) return;
      if (file.type && !acceptedTypes.includes(file.type)) {
        showToast('Accepted formats: JPG, PNG, WEBP, or PDF.', 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        showToast('File must be 5 MB or smaller.', 'error');
        return;
      }
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      syncFileDisplay();
    };

    dropzone.addEventListener('click', e => {
      if (e.target === removeBtn) return;
      fileInput.click();
    });
    dropzone.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener('dragover', e => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('is-dragover');
    });
    dropzone.addEventListener('drop', e => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const dropped = e.dataTransfer?.files?.[0];
      if (dropped) assignFile(dropped);
    });
    fileInput.addEventListener('change', syncFileDisplay);
    removeBtn?.addEventListener('click', e => {
      e.stopPropagation();
      fileInput.value = '';
      syncFileDisplay();
    });
    syncFileDisplay();
  }

  function setButtonLoading(btn, loading, loadingLabel, defaultLabel) {
    if (!btn) return;
    clearNode(btn);
    if (loading) {
      btn.disabled = true;
      btn.appendChild(el('span', { class: 'btn-spinner', 'aria-hidden': 'true' }));
      btn.appendChild(document.createTextNode(loadingLabel));
    } else {
      btn.disabled = false;
      btn.textContent = defaultLabel;
    }
  }

  function showRegistrationSuccess(message, targetUrl) {
    const shell = document.getElementById('register-form-shell');
    const successCard = document.getElementById('register-success-card');
    const successMsg = document.getElementById('register-success-msg');
    if (shell) shell.style.display = 'none';
    if (successMsg) successMsg.textContent = message;
    if (successCard) successCard.style.display = 'block';
    setTimeout(() => {
      window.location.href = targetUrl;
    }, 1100);
  }

  // Legal Policy Modals (Privacy Policy & Terms of Service)
  const legalModal = document.getElementById('legal-modal');
  const legalTitle = document.getElementById('legal-modal-title');
  const legalBody = document.getElementById('legal-modal-body');
  if (legalModal && legalTitle && legalBody) {
    document.querySelectorAll('[data-legal-doc]').forEach(link => {
      link.addEventListener('click', e => {
        e.preventDefault();
        const docKey = link.getAttribute('data-legal-doc');
        clearNode(legalBody);
        if (docKey === 'terms') {
          legalTitle.textContent = 'Terms of Service';
          legalBody.appendChild(el('p', { style: 'margin-bottom: 0.75rem;', text: 'By registering on Volunteer Hub, you agree to provide accurate identity and contact details, attend confirmed volunteer shifts responsibly, and follow community safety guidelines.' }));
          legalBody.appendChild(el('p', { text: 'Organizations must post genuine community opportunities and respect volunteer personal information. Abuse, false events, or policy violations may result in account suspension.' }));
        } else {
          legalTitle.textContent = 'Privacy Policy (Data Privacy Act Compliance)';
          legalBody.appendChild(el('p', { style: 'margin-bottom: 0.75rem;', text: 'In accordance with the Philippine Data Privacy Act of 2012 (RA 10173), Volunteer Hub collects your contact information and submitted verification ID solely for identity confirmation and attendance tracking.' }));
          legalBody.appendChild(el('p', { text: 'Uploaded IDs are encrypted in isolated vault storage, stripped of EXIF/location metadata, accessible only to authorized reviewers, and automatically purged 30 days after verification.' }));
        }
        openModal(legalModal);
      });
    });
    document.getElementById('close-legal-modal')?.addEventListener('click', () => closeModal(legalModal));
  }

  // Login Form
  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    const alertBox = document.getElementById('login-alert');
    const suspendedBox = document.getElementById('suspended-box');
    const reasonText = document.getElementById('suspended-reason-text');
    const appealForm = document.getElementById('login-appeal-form');
    const appealNote = document.getElementById('appeal-status-note');
    const submitBtn = document.getElementById('login-submit-btn');

    loginForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (alertBox) alertBox.style.display = 'none';
      if (!validateFormInputs(loginForm)) return;

      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing in...';
      try {
        const res = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: document.getElementById('login-email').value.trim(),
            password: document.getElementById('login-password').value
          })
        });

        if (res.suspended) {
          suspendedBox.style.display = 'block';
          reasonText.textContent = `Reason: ${res.user.suspension_reason || 'Policy review'}`;
          if (res.appeal) {
            appealForm.style.display = 'none';
            appealNote.style.display = 'block';
            appealNote.textContent = `Existing appeal status: ${res.appeal.status}. ${res.appeal.decision_note || ''}`;
          }
          showToast('Account suspended. You may submit an appeal below.', 'error');
          return;
        }

        window.location.href = res.user.role === 'organization' ? 'org_dashboard.html' : 'dashboard.html';
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.style.display = 'block';
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Log In';
      }
    });

    if (appealForm) {
      appealForm.addEventListener('submit', async e => {
        e.preventDefault();
        const msg = document.getElementById('login-appeal-msg').value.trim();
        try {
          await apiFetch('/api/appeals', {
            method: 'POST',
            body: JSON.stringify({ message: msg })
          });
          appealForm.style.display = 'none';
          appealNote.style.display = 'block';
          appealNote.textContent = 'Appeal submitted and queued for staff review.';
          showToast('Appeal submitted.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  }

  // Volunteer Registration Form
  const volForm = document.getElementById('volunteer-form');
  if (volForm) {
    const alertBox = document.getElementById('register-alert');
    const submitBtn = document.getElementById('v-submit-btn');
    const consentBox = document.getElementById('v_consent');
    const consentHint = document.getElementById('v-consent-hint');
    const fileInput = document.getElementById('v_document');
    const progressTrack = document.getElementById('v-upload-progress');
    const progressFill = progressTrack?.querySelector('.progress-fill');

    const syncVolunteerSubmitState = () => {
      const hasFile = Boolean(fileInput?.files?.length);
      const needsConsent = hasFile && !consentBox?.checked;
      if (submitBtn) submitBtn.disabled = needsConsent;
      if (consentHint) consentHint.style.display = needsConsent ? 'block' : 'none';
    };

    bindUploadDropzone('v-dropzone', 'v_document', 'v-file-name', 'v-file-size', 'v-file-remove', syncVolunteerSubmitState);
    consentBox?.addEventListener('change', syncVolunteerSubmitState);
    syncVolunteerSubmitState();

    volForm.addEventListener('submit', async e => {
      e.preventDefault();
      alertBox.style.display = 'none';
      if (!validateFormInputs(volForm)) return;

      const rawFile = fileInput?.files?.[0] || null;
      if (rawFile && !consentBox.checked) {
        syncVolunteerSubmitState();
        alertBox.textContent = 'Please tick the ID privacy consent box before submitting with an uploaded ID.';
        alertBox.style.display = 'block';
        return;
      }

      setButtonLoading(submitBtn, true, 'Creating account...', 'Register as Volunteer');

      try {
        const docSelect = document.getElementById('v_doc_type');
        const selectedOption = docSelect?.options?.[docSelect.selectedIndex];
        const docType = selectedOption?.dataset?.docType || 'government_id';

        const fd = new FormData();
        fd.append('last_name', document.getElementById('last_name').value.trim());
        fd.append('first_name', document.getElementById('first_name').value.trim());
        fd.append('mi', document.getElementById('mi')?.value.trim() || '');
        fd.append('suffix', document.getElementById('suffix')?.value.trim() || '');
        fd.append('birthday', document.getElementById('v_birthday')?.value.trim() || '');
        fd.append('gender', document.getElementById('v_gender')?.value.trim() || '');
        fd.append('email', document.getElementById('v_email').value.trim());
        fd.append('phone', document.getElementById('v_phone').value.trim());
        fd.append('password', document.getElementById('v_password').value);
        fd.append('doc_type', docType);
        fd.append('id_label', docSelect?.value || 'PhilSys (National ID)');
        fd.append('id_reference', document.getElementById('v_id_ref')?.value.trim() || '');
        fd.append('consent', consentBox.checked ? '1' : '0');

        if (rawFile) {
          progressTrack.style.display = 'block';
          progressFill.style.width = '10%';
          const compressed = await compressImageIfNeeded(rawFile);
          fd.append('document', compressed);
        }

        await uploadWithProgress('/api/auth/register/volunteer', fd, pct => {
          if (progressFill) progressFill.style.width = `${pct}%`;
        });
        showRegistrationSuccess('Welcome to Volunteer Hub! Redirecting to your Volunteer Dashboard...', 'dashboard.html');
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.style.display = 'block';
        setButtonLoading(submitBtn, false, '', 'Register as Volunteer');
        syncVolunteerSubmitState();
      }
    });
  }

  // Organization Registration Form
  const orgForm = document.getElementById('organization-form');
  if (orgForm) {
    const alertBox = document.getElementById('register-alert');
    const submitBtn = document.getElementById('o-submit-btn');
    const progressTrack = document.getElementById('o-upload-progress');
    const progressFill = progressTrack?.querySelector('.progress-fill');

    bindUploadDropzone('o-dropzone', 'o_document', 'o-file-name', 'o-file-size', 'o-file-remove');

    orgForm.addEventListener('submit', async e => {
      e.preventDefault();
      alertBox.style.display = 'none';
      if (!validateFormInputs(orgForm)) return;

      const fileInput = document.getElementById('o_document');
      const rawFile = fileInput?.files?.[0] || null;
      setButtonLoading(submitBtn, true, 'Registering organization...', 'Register Organization');

      try {
        const fd = new FormData();
        fd.append('org_name', document.getElementById('org_name').value.trim());
        fd.append('contact_person', document.getElementById('contact_person').value.trim());
        fd.append('org_address', document.getElementById('org_address').value.trim());
        fd.append('email', document.getElementById('o_email').value.trim());
        fd.append('phone', document.getElementById('o_phone').value.trim());
        fd.append('password', document.getElementById('o_password').value);

        if (rawFile) {
          progressTrack.style.display = 'block';
          progressFill.style.width = '10%';
          const compressed = await compressImageIfNeeded(rawFile);
          fd.append('document', compressed);
        }

        await uploadWithProgress('/api/auth/register/organization', fd, pct => {
          if (progressFill) progressFill.style.width = `${pct}%`;
        });
        showRegistrationSuccess('Your organization account is ready! Redirecting to your Workspace...', 'org_dashboard.html');
      } catch (err) {
        alertBox.textContent = err.message;
        alertBox.style.display = 'block';
        setButtonLoading(submitBtn, false, '', 'Register Organization');
      }
    });
  }

  // Home Page Programs Carousel (< and > controls)
  const carousel = document.getElementById('programs-carousel');
  const track = document.getElementById('programs-track');
  const prevBtn = document.getElementById('programs-prev-btn');
  const nextBtn = document.getElementById('programs-next-btn');
  const indicatorsWrap = document.getElementById('programs-indicators');
  if (carousel && track && prevBtn && nextBtn) {
    const cards = Array.from(track.children);
    let currentIndex = 0;
    let touchStartX = null;

    const getVisibleCount = () => {
      if (window.innerWidth <= 640) return 1;
      if (window.innerWidth <= 960) return 2;
      return 3;
    };

    const getMaxIndex = () => Math.max(0, cards.length - getVisibleCount());

    const renderIndicators = maxIdx => {
      if (!indicatorsWrap) return;
      indicatorsWrap.replaceChildren();
      const totalSteps = maxIdx + 1;
      for (let i = 0; i < totalSteps; i++) {
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.className = `programs-indicator-bar${i === currentIndex ? ' active' : ''}`;
        bar.setAttribute('aria-label', `Show slide ${i + 1} of ${totalSteps}`);
        bar.addEventListener('click', () => {
          currentIndex = i;
          updateCarousel();
        });
        indicatorsWrap.appendChild(bar);
      }
    };

    const updateCarousel = () => {
      const maxIdx = getMaxIndex();
      if (currentIndex > maxIdx) currentIndex = maxIdx;
      if (currentIndex < 0) currentIndex = 0;

      const stepPx = cards.length > 1
        ? cards[1].offsetLeft - cards[0].offsetLeft
        : 0;
      track.style.transform = `translate3d(${-currentIndex * stepPx}px, 0, 0)`;

      if (indicatorsWrap) {
        if (indicatorsWrap.children.length !== maxIdx + 1) {
          renderIndicators(maxIdx);
        } else {
          Array.from(indicatorsWrap.children).forEach((bar, idx) => {
            bar.classList.toggle('active', idx === currentIndex);
          });
        }
      }
    };

    prevBtn.addEventListener('click', () => {
      const maxIdx = getMaxIndex();
      currentIndex = currentIndex <= 0 ? maxIdx : currentIndex - 1;
      updateCarousel();
    });

    nextBtn.addEventListener('click', () => {
      const maxIdx = getMaxIndex();
      currentIndex = currentIndex >= maxIdx ? 0 : currentIndex + 1;
      updateCarousel();
    });

    carousel.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prevBtn.click();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        nextBtn.click();
      }
    });

    carousel.addEventListener('touchstart', e => {
      touchStartX = e.touches?.[0]?.clientX ?? null;
    }, { passive: true });

    carousel.addEventListener('touchend', e => {
      if (touchStartX === null) return;
      const endX = e.changedTouches?.[0]?.clientX ?? touchStartX;
      const diff = touchStartX - endX;
      touchStartX = null;
      if (Math.abs(diff) > 40) {
        if (diff > 0) nextBtn.click();
        else prevBtn.click();
      }
    }, { passive: true });

    window.addEventListener('resize', updateCarousel);
    updateCarousel();
  }
});