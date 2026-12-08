'use strict';

async function initLoginPage() {
  // Show any social login error/pending message from query params
  const params = new URLSearchParams(window.location.search);
  const errEl  = document.getElementById('loginError');
  if (params.get('social_error') && errEl) {
    errEl.textContent = decodeURIComponent(params.get('social_error'));
  }
  if (params.get('social_pending') && errEl) {
    errEl.textContent = 'Your account request has been submitted. You will be notified once an administrator approves your access.';
    errEl.classList.add('login-info');
  }

  // Load social login buttons based on server config
  try {
    const res = await fetch('/api/public/config');
    if (res.ok) {
      const data = await res.json();
      renderSocialButtons(data.social_providers || []);
    } else {
      renderSocialButtons([]);
    }
  } catch (_) {
    // Offline / not configured — show disabled button
    renderSocialButtons([]);
  }

  var form = document.getElementById('loginForm');
  if (form) {
    form.addEventListener('submit', handleSubmit);
  }
}

function renderSocialButtons(providers) {
  var section = document.getElementById('socialLoginSection');
  var container = document.getElementById('socialButtons');
  if (!section || !container) return;

  var html = '';

  // Google button — always rendered; disabled if not configured on server
  var googleConfigured = providers.includes('google');
  html += '<a ' + (googleConfigured ? 'href="/auth/google"' : 'href="#" aria-disabled="true" tabindex="-1"') +
    ' class="btn-social btn-social-google' + (googleConfigured ? '' : ' btn-social-disabled') + '">' +
    '<svg class="social-icon" viewBox="0 0 24 24" aria-hidden="true">' +
      '<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>' +
      '<path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>' +
      '<path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>' +
      '<path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>' +
    '</svg>' +
    'Continue with Google' +
    (!googleConfigured ? ' <span class="social-soon-badge">Coming Soon</span>' : '') +
    '</a>';

  container.innerHTML = html;
  section.classList.remove('u-hidden');

  // Prevent click on disabled button
  if (!googleConfigured) {
    var btn = container.querySelector('.btn-social-disabled');
    if (btn) btn.addEventListener('click', function (e) { e.preventDefault(); });
  }
}

async function handleSubmit(e) {
  e.preventDefault();

  var errEl    = document.getElementById('loginError');
  var username = document.getElementById('username').value.trim();
  var password = document.getElementById('password').value;

  if (errEl) { errEl.textContent = ''; errEl.classList.remove('login-info'); }

  if (!username || !password) {
    if (errEl) errEl.textContent = 'Please enter your username and password.';
    return;
  }

  try {
    var res = await api.post('/api/auth/login', {
      username: username,
      password: password,
    });

    var data = await res.json();

    if (!res.ok) {
      if (errEl) errEl.textContent = data.error || 'Invalid username or password.';
      return;
    }

    window.location.href = data.redirect || '/dashboard-admin.html';
  } catch (err) {
    if (errEl) {
      errEl.textContent = 'An error occurred. Please try again.';
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initLoginPage);
} else {
  initLoginPage();
}
