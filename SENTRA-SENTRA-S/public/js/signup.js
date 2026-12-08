'use strict';
document.addEventListener('DOMContentLoaded', () => {
  const form      = document.querySelector('.signup-form');
  const errorEl   = document.getElementById('signup-error');
  const successEl = document.getElementById('signup-success');

  // Load social sign-up buttons
  fetch('/api/public/config').then(r => r.ok ? r.json() : null).then(data => {
    if (!data) return;
    const providers = data.social_providers || [];
    if (!providers.length) return;

    const section   = document.getElementById('socialLoginSection');
    const container = document.getElementById('socialButtons');
    if (!section || !container) return;

    let html = '';
    if (providers.includes('google')) {
      html += '<a href="/auth/google" class="btn-social btn-social-google">' +
        '<svg class="social-icon" viewBox="0 0 24 24" aria-hidden="true">' +
          '<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>' +
          '<path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>' +
          '<path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>' +
          '<path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>' +
        '</svg>Sign up with Google</a>';
    }
    if (providers.includes('facebook')) {
      html += '<a href="/auth/facebook" class="btn-social btn-social-facebook">' +
        '<svg class="social-icon" viewBox="0 0 24 24" aria-hidden="true">' +
          '<path fill="#1877F2" d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/>' +
        '</svg>Sign up with Facebook</a>';
    }
    container.innerHTML = html;
    section.classList.remove('u-hidden');
  }).catch(() => { /* silent — social buttons are optional */ });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent   = '';
    successEl.textContent = '';

    const full_name        = document.getElementById('fullname').value.trim();
    const id_number        = document.getElementById('idnumber').value.trim();
    const email            = document.getElementById('email').value.trim();
    const username         = document.getElementById('username').value.trim();
    const password         = document.getElementById('password').value;
    const confirm_password = document.getElementById('confirm_password').value;
    const agree            = document.querySelector('input[name="agree_terms"]').checked;

    if (!agree) {
      errorEl.textContent = 'You must agree to the Terms & Conditions.';
      return;
    }

    if (password !== confirm_password) {
      errorEl.textContent = 'Passwords do not match.';
      return;
    }

    try {
      // Signup is students only — role is always 'student', set server-side.
      const res = await api.post('/api/users/signup', {
        full_name,
        id_number,
        email,
        username,
        password,
        confirm_password,
      });
      const data = await res.json();

      if (!res.ok) {
        errorEl.textContent = data.error || 'Signup failed.';
        return;
      }

      successEl.textContent = data.message;
      form.reset();
    } catch (err) {
      errorEl.textContent = 'An error occurred. Please try again.';
    }
  });
});
