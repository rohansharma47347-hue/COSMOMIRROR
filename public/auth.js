// Login and signup share this script and talk to /api/auth on the same server.
const mode = document.body.dataset.authMode;
const form = document.getElementById('authForm');
const statusElement = document.getElementById('authStatus');
const submitButton = document.getElementById('submitButton');
const passwordInput = document.getElementById('password');
const togglePassword = document.getElementById('togglePassword');

// Only allow internal return URLs. Avoid redirecting to arbitrary websites.
const requestedNext = new URLSearchParams(location.search).get('next') || '/';
const nextPage = requestedNext.startsWith('/') && !requestedNext.startsWith('//') && !requestedNext.includes('\\') ? requestedNext : '/';
for (const id of ['switchLink', 'bottomSwitch']) {
  const link = document.getElementById(id);
  if (nextPage !== '/') link.href += '?next=' + encodeURIComponent(nextPage);
}

togglePassword.addEventListener('click', () => {
  const show = passwordInput.type === 'password';
  passwordInput.type = show ? 'text' : 'password';
  togglePassword.textContent = show ? 'Hide' : 'Show';
  togglePassword.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const email = document.getElementById('email').value.trim();
  const password = passwordInput.value;
  const payload = { email, password };
  if (mode === 'signup') {
    payload.name = document.getElementById('name').value.trim();
    const confirm = document.getElementById('confirmPassword').value;
    if (password !== confirm) {
      statusElement.textContent = 'Passwords do not match.';
      statusElement.className = 'auth-status error';
      return;
    }
  }
  submitButton.disabled = true;
  statusElement.className = 'auth-status';
  statusElement.textContent = mode === 'signup' ? 'Creating your account…' : 'Logging you in…';
  try {
    const response = await fetch('/api/auth/' + mode, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Something went wrong.');
    statusElement.className = 'auth-status success';
    statusElement.textContent = 'Success! Opening CosmoMirror…';
    location.assign(nextPage);
  } catch (error) {
    statusElement.className = 'auth-status error';
    statusElement.textContent = error.message || 'Could not connect to the server.';
    submitButton.disabled = false;
  }
});
