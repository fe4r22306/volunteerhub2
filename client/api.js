// client/api.js — Shared API fetch, CSRF handling, multipart progress, and client-side image compression

let cachedCsrfToken = '';

export function setCsrfToken(token) {
  if (token) cachedCsrfToken = token;
}

export async function ensureCsrfToken(endpoint = '/api/csrf', forceRefresh = false) {
  if (cachedCsrfToken && !forceRefresh) return cachedCsrfToken;
  const res = await fetch(endpoint, {
    credentials: 'include',
    cache: 'no-store',
    headers: { 'X-Requested-With': 'VolunteerHub' }
  });
  const data = await res.json();
  if (data.csrfToken) cachedCsrfToken = data.csrfToken;
  return cachedCsrfToken;
}

export async function apiFetch(url, options = {}, retried = false) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'VolunteerHub');

  if (method !== 'GET' && method !== 'HEAD') {
    const token = await ensureCsrfToken();
    headers.set('X-CSRF-Token', token);
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
  }

  const res = await fetch(url, {
    ...options,
    method,
    headers,
    credentials: 'include'
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (data && typeof data === 'object' && data.csrfToken) {
    setCsrfToken(data.csrfToken);
  }
  if (!res.ok) {
    if (
      res.status === 403 &&
      method !== 'GET' &&
      !retried &&
      (url.startsWith('/api/auth/') || url === '/api/staff/login' || url === '/api/staff/setup' || url === '/api/staff/accept-invite')
    ) {
      await ensureCsrfToken('/api/csrf', true);
      return apiFetch(url, options, true);
    }
    const fallbackMsg =
      res.status === 403
        ? 'Security verification failed (403). Please refresh the page and ensure cookies are allowed.'
        : `Request failed (${res.status})`;
    const msg = (data && typeof data === 'object' && data.error) || fallbackMsg;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function compressImageIfNeeded(file) {
  if (!file || !file.type.startsWith('image/')) return file;
  if (file.size <= 700 * 1024) return file;

  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1400;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        blob => {
          if (!blob || blob.size >= file.size) {
            resolve(file);
            return;
          }
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.84
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

export async function uploadWithProgress(url, formData, onProgress, retried = false) {
  const token = await ensureCsrfToken();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-CSRF-Token', token);
    xhr.setRequestHeader('X-Requested-With', 'VolunteerHub');

    xhr.upload.onprogress = evt => {
      if (evt.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };
    xhr.onload = async () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }
      if (data.csrfToken) setCsrfToken(data.csrfToken);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else if (xhr.status === 403 && !retried) {
        try {
          await ensureCsrfToken('/api/csrf', true);
          const retryResult = await uploadWithProgress(url, formData, onProgress, true);
          resolve(retryResult);
        } catch (retryErr) {
          reject(retryErr);
        }
      } else {
        const fallbackMsg =
          xhr.status === 403
            ? 'Security verification failed (403). Please refresh the page and ensure cookies are allowed.'
            : `Upload failed (${xhr.status})`;
        const err = new Error(data.error || fallbackMsg);
        err.status = xhr.status;
        err.data = data;
        reject(err);
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload.'));
    xhr.send(formData);
  });
}

function triggerBlobDownload(blob, filename) {
  const objUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
}

export async function downloadAuthenticatedFile(url, expectedTypePrefix, filename) {
  const res = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'X-Requested-With': 'VolunteerHub' }
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    if (contentType.includes('application/json')) {
      const errData = await res.json().catch(() => null);
      if (errData?.error) message = errData.error;
    }
    throw new Error(message);
  }
  if (expectedTypePrefix && !contentType.includes(expectedTypePrefix.toLowerCase())) {
    throw new Error('Unexpected file type returned by server. Please refresh and try again.');
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, filename);
}

export async function downloadDataUrlAsBlob(dataUrl, filename) {
  const res = await fetch(dataUrl);
  if (!res.ok) throw new Error('Could not prepare QR image for download.');
  const blob = await res.blob();
  triggerBlobDownload(blob, filename);
}

