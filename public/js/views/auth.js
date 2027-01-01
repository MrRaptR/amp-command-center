import { api } from '../api.js';
import { icon } from '../icons.js';
import { esc, state, toast } from '../state.js';

export function renderAuth(container, { onLogin, onToggleTheme, theme, initialMode = 'login' }) {
  let mode = initialMode === 'register' ? 'register' : 'login';

  function draw() {
    const isRegister = mode === 'register';
    container.innerHTML = `
      <main class="auth-wrap">
        <section class="auth-hero">
          <div class="brand">
            <div class="brand-mark">${icon('server')}</div>
            <div class="brand-text">
              <strong>AMP Command Center</strong>
              <span>CubeCoders AMP Portal</span>
            </div>
          </div>
          <h1>Manage every AMP instance, file, and team role in one cockpit.</h1>
          <p>
            Connect directly to your live AMP webserver or explore the built-in sandbox.
            Delegate scoped editorial access to instances and config files with real-time usage analytics.
          </p>
          <div class="auth-features">
            <div class="auth-feature">
              <div class="feature-ico">${icon('plug')}</div>
              <div>
                <strong>Live AMP Proxy</strong>
                <span>Zero CORS issues; AMP credentials never leave your backend.</span>
              </div>
            </div>
            <div class="auth-feature">
              <div class="feature-ico">${icon('shield')}</div>
              <div>
                <strong>Editorial Accounts</strong>
                <span>Assign per-instance access &amp; granular read/write/power roles.</span>
              </div>
            </div>
            <div class="auth-feature">
              <div class="feature-ico">${icon('folder')}</div>
              <div>
                <strong>Integrated File Editor</strong>
                <span>Browse directories, upload, create, rename &amp; edit configs live.</span>
              </div>
            </div>
            <div class="auth-feature">
              <div class="feature-ico">${icon('chart')}</div>
              <div>
                <strong>Instance Analytics</strong>
                <span>Per-server CPU, RAM, players, network I/O &amp; uptime timelines.</span>
              </div>
            </div>
          </div>
        </section>

        <section class="auth-card" aria-label="${isRegister ? 'Create account' : 'Sign in'}">
          <div class="auth-card-head">
            <div>
              <h2>${isRegister ? 'Create account' : 'Sign in'}${/^testportal\./i.test(location.hostname) ? ` <span class="badge badge-starting" style="vertical-align:middle;margin-left:6px">TESTING</span>` : ''}</h2>
              <p class="subtitle">Access mode: <strong>${esc(state.mode.toUpperCase())}</strong></p>
            </div>
            <button class="btn btn-ghost btn-icon" id="auth-theme-btn" type="button" aria-label="Toggle color theme">
              ${icon(theme === 'dark' ? 'sun' : 'moon')}
            </button>
          </div>

          <div id="auth-error" class="form-error" style="display:none" role="alert"></div>

          ${
            isRegister
              ? `
                <div class="info-banner" style="margin-bottom:14px">
                  ${icon('shield', 'icon-sm')}
                  <span>New accounts start with <strong>Viewer-only</strong> access (status &amp; analytics). An admin can upgrade you to an <strong>Editor</strong> later.</span>
                </div>

                <form id="register-form">
                  <div class="field">
                    <label for="reg-name">Display Name</label>
                    <input class="input" id="reg-name" name="displayName" autocomplete="name" enterkeyhint="next" placeholder="Jordan Smith" maxlength="64" required />
                  </div>
                  <div class="field">
                    <label for="reg-user">Username</label>
                    <input class="input" id="reg-user" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="jordan.smith" pattern="[a-zA-Z0-9._-]{3,32}" title="3-32 characters: letters, numbers, dot, underscore, hyphen" required />
                  </div>
                  <div class="field">
                    <label for="reg-email">Email <span style="color:var(--text-muted);font-weight:400">(optional)</span></label>
                    <input class="input" id="reg-email" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="you@example.com" maxlength="120" />
                  </div>
                  <div class="field-row">
                    <div class="field">
                      <label for="reg-pass">Password</label>
                      <input class="input" id="reg-pass" name="password" type="password" autocomplete="new-password" enterkeyhint="next" placeholder="Min. 8 chars" minlength="8" required />
                    </div>
                    <div class="field">
                      <label for="reg-pass2">Confirm</label>
                      <input class="input" id="reg-pass2" name="confirmPassword" type="password" autocomplete="new-password" enterkeyhint="go" placeholder="Repeat password" minlength="8" required />
                    </div>
                  </div>
                  <button class="btn btn-primary" type="submit" id="reg-submit" style="width:100%;margin-top:6px;padding:10px 14px">
                    ${icon('plus', 'icon-sm')} Create Viewer Account
                  </button>
                </form>

                <div class="quick-creds">
                  <button type="button" class="btn" id="switch-to-login" style="width:100%;justify-content:center">
                    Already have an account? Sign in
                  </button>
                </div>
              `
              : `
                <form id="login-form">
                  <div class="field">
                    <label for="login-user">Username</label>
                    <input class="input" id="login-user" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="Enter your username" required />
                  </div>
                  <div class="field">
                    <label for="login-pass">Password</label>
                    <input class="input" id="login-pass" name="password" type="password" autocomplete="current-password" enterkeyhint="go" placeholder="••••••••" required />
                  </div>
                  <button class="btn btn-primary" type="submit" id="login-submit" style="width:100%;margin-top:6px;padding:10px 14px">
                    Sign in to Portal
                  </button>
                </form>

                <div class="quick-creds">
                  <p class="quick-creds-title">New to this portal?</p>
                  <button type="button" class="btn" id="switch-to-register" style="width:100%;justify-content:center">
                    ${icon('plus', 'icon-sm')} Create Account (Viewer Only)
                  </button>
                </div>
              `
          }
        </section>
      </main>
    `;

    container.querySelector('#auth-theme-btn').onclick = onToggleTheme;

    container.querySelector('#switch-to-register')?.addEventListener('click', () => {
      mode = 'register';
      draw();
      container.querySelector('#reg-name')?.focus();
    });

    container.querySelector('#switch-to-login')?.addEventListener('click', () => {
      mode = 'login';
      draw();
      container.querySelector('#login-user')?.focus();
    });

    container.querySelector('#login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = container.querySelector('#auth-error');
      const submitBtn = container.querySelector('#login-submit');
      errBox.style.display = 'none';
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing in...';
      try {
        const res = await api.login(
          container.querySelector('#login-user').value.trim(),
          container.querySelector('#login-pass').value
        );
        toast(`Welcome back, ${res.user.displayName}!`, 'ok');
        onLogin(res);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign in to Portal';
      }
    });

    container.querySelector('#register-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = container.querySelector('#auth-error');
      const submitBtn = container.querySelector('#reg-submit');
      errBox.style.display = 'none';

      const displayName = container.querySelector('#reg-name').value.trim();
      const username = container.querySelector('#reg-user').value.trim().toLowerCase();
      const email = container.querySelector('#reg-email').value.trim();
      const password = container.querySelector('#reg-pass').value;
      const confirmPassword = container.querySelector('#reg-pass2').value;

      if (password !== confirmPassword) {
        errBox.textContent = 'Passwords do not match.';
        errBox.style.display = 'block';
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating account...';
      try {
        const res = await api.register({ displayName, username, email, password });
        toast(`Account created! Signed in as ${res.user.displayName} (Viewer).`, 'ok');
        onLogin(res);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = `${icon('plus', 'icon-sm')} Create Viewer Account`;
      }
    });
  }

  draw();
}
