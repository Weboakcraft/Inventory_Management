/**
 * login.js — email + OTP sign-in.
 *
 * Step 1 asks for the email. The reply is the same whether or not the address
 * is registered, so this screen cannot be used to find out who has an account.
 * Step 2 takes the code. How many digits it has is decided by the backend and
 * returned by requestOtp, so changing OTP_DIGITS in the Settings tab changes
 * this screen too. The two can never drift apart.
 */

import { api, setToken } from '../api.js';
import { el, esc, toast, withBusy, initials, loadTheme, toggleTheme, currentTheme } from '../ui.js';
import { CONFIG } from '../config.js';

export function renderLogin(onSignedIn) {
  loadTheme();

  const screen = el(`
    <div class="login-screen">
      <div class="login-card">
        <div class="login-head">
          <div class="brand-mark">${esc(initials(CONFIG.COMPANY_NAME))}</div>
          <h2>${esc(CONFIG.COMPANY_NAME)}</h2>
          <div class="muted small">${esc(CONFIG.APP_NAME)}</div>
        </div>
        <div data-step></div>
        <div class="row" style="justify-content:center;margin-top:24px">
          <button class="btn btn-ghost btn-sm" data-theme-toggle></button>
        </div>
      </div>
    </div>
  `);

  const stepBox = screen.querySelector('[data-step]');
  const themeBtn = screen.querySelector('[data-theme-toggle]');

  const paintTheme = () => {
    themeBtn.textContent = currentTheme() === 'dark' ? '☀ Light mode' : '☾ Dark mode';
  };
  themeBtn.onclick = () => { toggleTheme(); paintTheme(); };
  paintTheme();

  /* ---------------- step 1: email ---------------- */

  function showEmailStep(prefill = '') {
    const form = el(`
      <form class="col" style="gap:16px" novalidate>
        <div class="field req">
          <label for="login-email">Work email</label>
          <input class="input" id="login-email" type="email" inputmode="email"
                 autocomplete="email" placeholder="name@oakcraft.in"
                 value="${esc(prefill)}" required />
          <div class="field-error hidden" data-error></div>
        </div>
        <button class="btn btn-primary btn-lg btn-block" type="submit">Send sign-in code</button>
        <p class="small muted" style="text-align:center;margin:0">
          We email a short numeric code. No password to remember.
        </p>
      </form>
    `);

    const input = form.querySelector('input');
    const errorBox = form.querySelector('[data-error]');
    const field = form.querySelector('.field');

    const showError = (msg) => {
      field.classList.add('invalid');
      errorBox.textContent = msg;
      errorBox.classList.remove('hidden');
    };
    input.addEventListener('input', () => {
      field.classList.remove('invalid');
      errorBox.classList.add('hidden');
    });

    form.onsubmit = async (e) => {
      e.preventDefault();
      const email = input.value.trim().toLowerCase();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showError('Please enter a valid email address.');
        input.focus();
        return;
      }

      await withBusy(form.querySelector('button[type=submit]'), async () => {
        try {
          const sent = await api.requestOtp(email);
          showOtpStep(email, sent?.digits);
        } catch (err) {
          showError(err.message);
        }
      });
    };

    stepBox.replaceChildren(form);
    input.focus();
  }

  /* ---------------- step 2: code ---------------- */

  function showOtpStep(email, digitCount) {
    // Fall back to 4 only if the backend said nothing. Clamped to what the
    // backend itself allows, so a bad value cannot draw 300 boxes.
    const n = Math.min(8, Math.max(4, Number(digitCount) || 4));
    const last = n - 1;

    const form = el(`
      <form class="col" style="gap:16px" novalidate>
        <div class="field">
          <label>Enter the code sent to</label>
          <div class="small" style="word-break:break-all">${esc(email)}</div>
        </div>

        <div class="otp-boxes" role="group" aria-label="${n} digit sign-in code">
          ${Array.from({ length: n }, (_, i) => `
            <input class="otp-box" type="text" inputmode="numeric" maxlength="1"
                   autocomplete="${i === 0 ? 'one-time-code' : 'off'}"
                   aria-label="Digit ${i + 1}" />`).join('')}
        </div>
        <div class="field-error hidden" data-error style="text-align:center"></div>

        <button class="btn btn-primary btn-lg btn-block" type="submit">Sign in</button>

        <div class="row" style="justify-content:space-between">
          <button class="btn btn-ghost btn-sm" type="button" data-back>← Change email</button>
          <button class="btn btn-ghost btn-sm" type="button" data-resend>Resend code</button>
        </div>
      </form>
    `);

    const boxes = Array.from(form.querySelectorAll('.otp-box'));
    const errorBox = form.querySelector('[data-error]');

    const showError = (msg) => {
      errorBox.textContent = msg;
      errorBox.classList.remove('hidden');
    };
    const clearError = () => errorBox.classList.add('hidden');
    const code = () => boxes.map((b) => b.value).join('');

    boxes.forEach((box, i) => {
      box.addEventListener('input', () => {
        clearError();
        box.value = box.value.replace(/\D/g, '').slice(0, 1);
        if (box.value && i < last) boxes[i + 1].focus();
        if (code().length === n) form.requestSubmit();
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && i > 0) boxes[i - 1].focus();
        if (e.key === 'ArrowLeft'  && i > 0) boxes[i - 1].focus();
        if (e.key === 'ArrowRight' && i < last) boxes[i + 1].focus();
      });
      // Pasting the whole code into any box fills them all.
      box.addEventListener('paste', (e) => {
        e.preventDefault();
        const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, n);
        digits.split('').forEach((d, k) => { if (boxes[k]) boxes[k].value = d; });
        boxes[Math.min(digits.length, last)].focus();
        if (digits.length === n) form.requestSubmit();
      });
    });

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (code().length !== n) { showError(`Please enter all ${n} digits.`); return; }

      await withBusy(form.querySelector('button[type=submit]'), async () => {
        try {
          const result = await api.verifyOtp(email, code());
          setToken(result.token);
          toast(`Welcome back, ${result.user.name.split(' ')[0]}`, 'good');
          onSignedIn(result.user);
        } catch (err) {
          showError(err.message);
          boxes.forEach((b) => { b.value = ''; });
          boxes[0].focus();
        }
      });
    };

    form.querySelector('[data-back]').onclick = () => showEmailStep(email);

    form.querySelector('[data-resend]').onclick = async (e) => {
      await withBusy(e.currentTarget, async () => {
        try {
          const sent = await api.requestOtp(email);
          toast('A new code is on its way.', 'info');
          // If the length changed in Settings between the two requests, draw
          // the screen again rather than leave the wrong number of boxes.
          const nowDigits = Math.min(8, Math.max(4, Number(sent?.digits) || n));
          if (nowDigits !== n) { showOtpStep(email, nowDigits); return; }
          boxes.forEach((b) => { b.value = ''; });
          boxes[0].focus();
        } catch (err) {
          showError(err.message);
        }
      });
    };

    stepBox.replaceChildren(form);
    boxes[0].focus();
  }

  showEmailStep();
  return screen;
}
