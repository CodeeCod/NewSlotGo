import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';

const port = 4179;
const baseUrl = `http://127.0.0.1:${port}`;
let directory = '';
let server: ChildProcess | undefined;
let browser: Browser;
let page: Page;

async function waitForServer(child: ChildProcess) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Frontend test server exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // The development server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('Frontend test server did not become ready within 60 seconds');
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'newslotgo-frontend-'));
  server = spawn(process.execPath, ['dist/index.cjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SLOTGO_DB: join(directory, 'frontend.sqlite'),
      ALLOW_REGISTRATION: 'true',
      SITE_NAME: 'SlotGo',
      SUPERADMIN_LOGIN: 'browser.admin@example.test',
      SUPERADMIN_PASSWORD: 'Browser-admin-password-2026',
      SUPERADMIN_URL: '/control.html',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOutput = '';
  server.stdout?.on('data', (chunk) => { serverOutput += chunk.toString(); });
  server.stderr?.on('data', (chunk) => { serverOutput += chunk.toString(); });
  try {
    await waitForServer(server);
  } catch (error) {
    throw new Error(`${String(error)}\n${serverOutput}`);
  }
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        server?.kill('SIGKILL');
        resolve();
      }, 5_000);
      server?.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function openPage() {
  const context = await browser.newContext();
  const current = await context.newPage();
  const diagnostics: string[] = [];
  current.on('pageerror', (error) => diagnostics.push('pageerror: ' + error.message));
  current.on('console', (message) => {
    if (message.type() === 'error') diagnostics.push('console: ' + message.text());
  });
  current.on('requestfailed', (request) => diagnostics.push(
    'request failed: ' + request.method() + ' ' + request.url() + ' ' + (request.failure()?.errorText || '')
  ));
  await current.goto(baseUrl, { waitUntil: 'networkidle' });
  return { context, page: current, diagnostics };
}

async function waitForLanding(current: Page, diagnostics: string[]) {
  const heading = current.getByRole('heading', { name: /онлайн-запись/i });
  const retry = current.getByRole('button', { name: /не удалось загрузить параметры сайта/i });
  await Promise.race([
    heading.waitFor({ timeout: 15_000 }).catch(() => undefined),
    retry.waitFor({ timeout: 15_000 }).catch(() => undefined),
  ]);
  if (await heading.isVisible().catch(() => false)) return;
  throw new Error('Landing did not render. Body: ' + (await current.locator('body').innerText()) +
    '\nBrowser diagnostics: ' + diagnostics.join('\n'));
}

test('user agreement is served directly at /terms and renders after a hard refresh', async () => {
  const context = await browser.newContext();
  const current = await context.newPage();
  try {
    const response = await current.goto(`${baseUrl}/terms`, { waitUntil: 'networkidle' });
    assert.equal(response?.status(), 200, 'the public terms route must return HTTP 200');
    await current.getByRole('heading', { name: 'Пользовательское соглашение' }).waitFor();
    await current.reload({ waitUntil: 'networkidle' });
    await current.getByRole('heading', { name: 'Пользовательское соглашение' }).waitFor();
    await current.getByText('Ниязов Ришат Ахатович').first().waitFor();
  } finally {
    await context.close();
  }
});

test('landing page opens the owner login and displays validation feedback', async () => {
  const { context, page: current, diagnostics } = await openPage();
  try {
    await waitForLanding(current, diagnostics);
    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByRole('heading', { name: 'Кабинет владельца' }).waitFor();
    await current.getByLabel('Электронная почта').fill('missing.owner@example.test');
    await current.getByLabel('Пароль').fill('Wrong-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('alert').waitFor();
    assert.match(await current.getByRole('alert').innerText(), /невер|пользователь|парол/i);
  } finally {
    await context.close();
  }
});

test('landing displays Professional and explains the automatic 30-day trial', async () => {
  const { context, page: current, diagnostics } = await openPage();
  try {
    await waitForLanding(current, diagnostics);
    const section = current.locator('#plans');
    await section.getByRole('heading', { name: 'Тарифы' }).waitFor();
    await section.getByRole('heading', { name: 'Профессиональный' }).waitFor();
    const copy = await section.innerText();
    assert.equal(await section.locator('.sg-plans > div').count(), 3);
    assert.match(copy, /автоматически назначается тариф «Профессиональный» на первые 30 дней/i);
    assert.match(copy, /автоматически выберет «Бизнес»/i);
    assert.match(copy, /бесплатный «Старт»/i);
    assert.deepEqual(diagnostics, []);
  } finally {
    await context.close();
  }
});

test('landing shows the configured branch limit in tariff features', async () => {
  const context = await browser.newContext();
  const current = await context.newPage();
  const diagnostics: string[] = [];
  current.on('pageerror', (error) => diagnostics.push('pageerror: ' + error.message));
  current.on('console', (message) => {
    if (message.type() === 'error') diagnostics.push('console: ' + message.text());
  });
  await current.route('**/api/plans', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        revision: 2,
        options: [
          { id: 'branches', name: 'Управление несколькими филиалами' },
          { id: 'calendar', name: 'Календарь' },
        ],
        plans: [
          { id: 'capped', name: 'С лимитом', price: 990, description: '', status: 'active', limit: 3, online: true, options: ['branches'], optionLimits: { branches: 4 } },
          { id: 'unlimited', name: 'Без лимита', price: 1990, description: '', status: 'active', limit: 0, online: true, options: ['branches'], optionLimits: { branches: 0 } },
          { id: 'legacy', name: 'Старый формат', price: 0, description: '', status: 'active', limit: 1, online: true, options: ['branches'] },
        ],
      }),
    });
  });
  try {
    await current.goto(baseUrl, { waitUntil: 'networkidle' });
    await waitForLanding(current, diagnostics);
    const section = current.locator('#plans');
    const capped = section.locator('.sg-plans > div').filter({ has: current.getByRole('heading', { name: 'С лимитом' }) });
    const unlimited = section.locator('.sg-plans > div').filter({ has: current.getByRole('heading', { name: 'Без лимита' }) });
    const legacy = section.locator('.sg-plans > div').filter({ has: current.getByRole('heading', { name: 'Старый формат' }) });
    await capped.getByText('Управление несколькими филиалами: до 4 филиалов', { exact: true }).waitFor();
    await unlimited.getByText('Управление несколькими филиалами: без ограничений', { exact: true }).waitFor();
    await legacy.getByText('Управление несколькими филиалами: без ограничений', { exact: true }).waitFor();
    await assert.doesNotReject(async () => capped.getByText('Активных сотрудников: до 3', { exact: true }).waitFor());
    assert.deepEqual(diagnostics, []);
  } finally {
    await context.close();
  }
});

test('owner registration requires email confirmation and offers a resend action', async () => {
  const { context, page: current } = await openPage();
  try {
    await current.getByRole('heading', { name: /онлайн-запись/i }).waitFor();
    await current.route('**/api/account/register', async route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ verificationRequired: true, email: 'frontend.owner@example.test', message: 'Организация создана. Проверьте почту и перейдите по ссылке подтверждения.' }) }));
    await current.route('**/api/account/email/resend', async route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, message: 'Если для этого адреса ожидается подтверждение, письмо будет отправлено.' }) }));
    await current.getByRole('button', { name: /начать бесплатно/i }).click();
    await current.getByLabel('Ваше имя').fill('Frontend Test Owner');
    await current.getByLabel('Название организации').fill('Frontend Test Studio');
    await current.getByLabel('Электронная почта').fill('frontend.owner@example.test');
    await current.getByLabel('Пароль').fill('Frontend-test-password-2026');
    const agreement = current.locator('input[name="acceptedUserAgreement"]');
    await agreement.waitFor({ state: 'visible' });
    assert.equal(await agreement.isChecked(), false, 'user agreement must not be accepted by default');
    assert.equal(await agreement.evaluate((input: HTMLInputElement) => input.required && !input.form?.checkValidity()), true,
      'registration must be blocked until the user accepts the agreement');
    await agreement.check();
    await current.getByRole('button', { name: 'Создать кабинет' }).click();
    await current.getByRole('alert').filter({ hasText: /организация создана/i }).waitFor();
    await current.getByRole('button', { name: 'Отправить письмо повторно' }).waitFor();

    await current.getByRole('button', { name: 'Отправить письмо повторно' }).click();
    await current.getByRole('alert').filter({ hasText: /если для этого адреса ожидается подтверждение/i }).waitFor({ timeout: 10_000 });
    assert.equal(await current.getByRole('heading', { name: 'Сотрудники' }).count(), 0);
  } finally {
    await context.close();
  }
});


test('owner balance refreshes when the browser window regains focus', async () => {
  const { context, page: current, diagnostics } = await openPage();
  let billingRequests = 0;
  const billingFailures: string[] = [];
  current.on('response', response => {
    if (response.url().includes('/api/private/billing') && response.status() >= 400) {
      billingFailures.push(`${response.status()} ${response.url()}`);
    }
  });
  try {
    await waitForLanding(current, diagnostics);
    await current.route('**/api/account/login', async route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        token: 'owner-billing-refresh-token', email: 'billing.owner@example.test',
        owner: 'Тестовый владелец', company: 'Тестовая организация', biz: 0,
        plan: { id: 'start', name: 'Старт', price: 0, limit: 0, online: true, options: [] },
        billing: { balanceKop: 10000, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
        team: [{ id: 1, name: 'Сотрудник после billing', role: 'Мастер', days: [0,1,2,3,4], from: 540, to: 1080, active: true, branch: 0 }], branches: [{ id: 0, name: 'Основной филиал', address: '', active: true }], catalog: [],
      }),
    }));
    await current.route('**/api/private/greensms', async route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ moduleEnabled: false }),
    }));
    await current.route('**/api/private/billing', async route => {
      billingRequests++;
      const balanceKop = billingRequests === 1 ? 10000 : 25000;
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          wallet: { balanceKop, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
          ledger: [],
        }),
      });
    });
    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill('billing.owner@example.test');
    await current.getByLabel('Пароль').fill('Owner-billing-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('heading', { name: 'Главная', exact: true }).waitFor();
    assert.equal(await current.getByRole('button', { name: 'Работа с клиентами', exact: true }).count(), 0);
    await current.getByRole('button', { name: 'Организация', exact: true }).click();
    const balance = current.locator('.osBalance');
    await balance.getByText('100 ₽').waitFor();
    await current.evaluate(() => window.dispatchEvent(new Event('focus')));
    await balance.getByText('250 ₽').waitFor({ timeout: 5000 });
    await current.getByText('Сотрудник после billing', { exact: true }).waitFor();
    const persistedAccount = await current.evaluate(() => JSON.parse(localStorage.getItem('slotgo_account') || 'null'));
    assert.equal(persistedAccount.team.length, 1, 'billing refresh must preserve the employee in localStorage');
    assert.equal(persistedAccount.team[0].name, 'Сотрудник после billing');
    assert.ok(billingRequests >= 2, 'owner billing endpoint should be requested again after focus');
    assert.deepEqual(billingFailures, [], 'owner billing endpoint must not return an authorization or server error');
    // The owner workspace can probe optional protected modules that are intentionally
    // absent from this focused login fixture; their expected 401 responses are not
    // evidence of a billing refresh failure.
    assert.deepEqual(
      diagnostics.filter(message => !message.includes('server responded with a status of 401 (Unauthorized)')),
      [],
    );
  } finally {
    await context.close();
  }
});

test('owner billing ignores out-of-order responses from overlapping refreshes', async () => {
  const { context, page: current } = await openPage();
  let billingRequests = 0;
  const pending = new Map<number, { release: () => void }>();
  const waitForRequests = async (count: number) => {
    const deadline = Date.now() + 5_000;
    while (billingRequests < count && Date.now() < deadline) await current.waitForTimeout(25);
    assert.equal(billingRequests, count, 'expected billing refresh request ' + count);
  };
  const finish = async (number: number) => {
    const request = pending.get(number);
    assert.ok(request, 'billing request ' + number + ' should be pending');
    request.release();
    await current.waitForTimeout(50);
  };
  try {
    await waitForLanding(current, []);
    await current.route('**/api/private/calendar', route => route.fulfill({ json: { rows: [], items: [] } }));
    await current.route('**/api/account/login', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        token: 'owner-billing-race-token', email: 'billing-race@example.test',
        owner: 'Тестовый владелец', company: 'Проверка гонки баланса', biz: 0,
        plan: { id: 'professional', name: 'Профессиональный', price: 1990, limit: 0, online: true, options: ['calendar', 'services'] },
        billing: { balanceKop: 5000, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
        team: Array.from({ length: 100 }, (_, index) => ({ id: index + 1, name: 'Мастер ' + String(index + 1).padStart(2, '0'), role: 'Мастер', days: [0,1,2,3,4], from: 540, to: 1080, active: true, branch: 0 })),
        branches: [{ id: 0, name: 'Основной филиал', address: '', active: true }], catalog: [],
      }),
    }));
    await current.route('**/api/private/greensms', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ moduleEnabled: false }),
    }));
    await current.route('**/api/private/billing', async route => {
      const number = ++billingRequests;
      await new Promise<void>(resolve => pending.set(number, { release: resolve }));
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          wallet: { balanceKop: number * 10000, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
          ledger: [{ id: number, createdAt: Date.now(), description: 'Ответ ' + number, amountKop: number * 10000 }],
          team: [{ id: 999, name: 'Устаревший сотрудник', role: 'Мастер', days: [], from: 540, to: 1080, active: false, branch: 0 }],
        }),
      });
    });
    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill('billing-race@example.test');
    await current.getByLabel('Пароль').fill('Owner-billing-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('button', { name: 'Организация', exact: true }).click();
    await waitForRequests(1);
    await current.evaluate(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus')); });
    await waitForRequests(3);

    await finish(3);
    await current.locator('.osBalance').getByText('300 ₽').waitFor();
    await finish(2);
    await finish(1);
    await current.waitForTimeout(100);
    assert.match(await current.locator('.osBalance').innerText(), /300 ₽/,
      'an older response must not overwrite the latest billing snapshot');
    const persisted = await current.evaluate(() => JSON.parse(localStorage.getItem('slotgo_account') || 'null'));
    assert.equal(persisted.billing.balanceKop, 30000,
      'localStorage must retain the newest billing response after reverse-order completion');
    assert.equal(await current.locator('.members .member').count(), 100,
      'billing refreshes must never replace or truncate the current employee directory');
    assert.equal(await current.getByText('Устаревший сотрудник', { exact: true }).count(), 0,
      'unexpected stale employee data in a billing response must be ignored');
  } finally {
    for (const request of pending.values()) request.release();
    await context.close();
  }
});

test('a pending billing response from a logged-out organization cannot affect the next account', async () => {
  const { context, page: current } = await openPage();
  let loginCount = 0;
  let releaseFirstBilling: (() => void) | undefined;
  let firstBillingStarted = false;
  try {
    await waitForLanding(current, []);
    await current.route('**/api/private/calendar', route => route.fulfill({ json: { rows: [], items: [] } }));
    await current.route('**/api/account/login', route => {
      loginCount++;
      const second = loginCount > 1;
      const account = {
        token: second ? 'owner-account-b-token' : 'owner-account-a-token',
        email: second ? 'account-b@example.test' : 'account-a@example.test',
        owner: second ? 'Владелец Б' : 'Владелец А',
        company: second ? 'Организация Б' : 'Организация А',
        biz: 0,
        plan: { id: 'professional', name: 'Профессиональный', price: 1990, limit: 0, online: true, options: ['calendar', 'services'] },
        billing: { balanceKop: 0, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
        team: [{ id: 1, name: second ? 'Мастер Б' : 'Мастер А', role: 'Мастер', days: [0,1,2,3,4], from: 540, to: 1080, active: true, branch: 0 }],
        branches: [{ id: 0, name: 'Основной филиал', address: '', active: true }], catalog: [],
      };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) });
    });
    await current.route('**/api/private/greensms', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ moduleEnabled: false }),
    }));
    await current.route('**/api/private/logout', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
    }));
    await current.route('**/api/private/billing', async route => {
      const token = route.request().headers()['x-slot'];
      if (token === 'owner-account-a-token') {
        firstBillingStarted = true;
        await new Promise<void>(resolve => { releaseFirstBilling = resolve; });
        await route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({
            wallet: { balanceKop: 11100, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
            ledger: [],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          wallet: { balanceKop: 22200, debtKop: 0, nextChargeAt: Date.now()+86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
          ledger: [],
        }),
      });
    });

    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill('account-a@example.test');
    await current.getByLabel('Пароль').fill('Owner-account-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('button', { name: 'Организация', exact: true }).click();
    const deadline = Date.now() + 5_000;
    while (!firstBillingStarted && Date.now() < deadline) await current.waitForTimeout(25);
    assert.equal(firstBillingStarted, true, 'the first organization billing request should be pending');

    await current.locator('button[title="Профиль владельца"]').click();
    await current.getByRole('button', { name: 'Выйти' }).click();
    await current.getByRole('heading', { name: /онлайн-запись/i }).waitFor();

    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill('account-b@example.test');
    await current.getByLabel('Пароль').fill('Owner-account-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('button', { name: 'Организация', exact: true }).click();
    await current.locator('.osBalance').getByText('222 ₽').waitFor();
    assert.ok(await current.getByText('Организация Б', { exact: true }).count() >= 1, 'the second organization must be visible after login');
    assert.equal(await current.getByText('Мастер Б', { exact: true }).count(), 1);

    releaseFirstBilling?.();
    await current.waitForTimeout(150);
    assert.match(await current.locator('.osBalance').innerText(), /222 ₽/,
      'the previous organization must not overwrite the current organization balance');
    const persisted = await current.evaluate(() => JSON.parse(localStorage.getItem('slotgo_account') || 'null'));
    assert.equal(persisted.email, 'account-b@example.test');
    assert.equal(persisted.billing.balanceKop, 22200);
  } finally {
    releaseFirstBilling?.();
    await context.close();
  }
});

test('late employee directory response cannot overwrite the currently edited card', async () => {
  const { context, page: current } = await openPage();
  let directoryRequests = 0;
  let releaseFirst: (() => void) | undefined;
  const employees = [1, 2].map(id => ({
    id, name: 'Мастер ' + id, role: 'Мастер', days: [0, 1, 2, 3, 4],
    from: 540, to: 1080, active: true, branch: 0,
  }));
  const account = {
    email: 'directory-race@example.test', owner: 'Тестовый владелец',
    company: 'Проверка карточек', biz: 0,
    plan: { id: 'start', name: 'Старт', price: 0, limit: 0, online: true, options: ['services'] },
    billing: { balanceKop: 0, debtKop: 0, nextChargeAt: Date.now() + 86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
    team: employees,
    branches: [{ id: 0, name: 'Основной филиал', address: '', active: true }],
    catalog: [],
  };
  try {
    await waitForLanding(current, []);
    await current.route('**/api/private/calendar', route => route.fulfill({ json: { rows: [], items: [] } }));
    await current.route('**/api/account/login', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ...account, token: 'directory-race-owner-token' }),
    }));
    await current.route('**/api/private/me', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(account),
    }));
    await current.route('**/api/private/greensms', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ moduleEnabled: false }),
    }));
    await current.route('**/api/private/directory', async route => {
      const number = ++directoryRequests;
      if (number === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
      const staff = number === 1 ? 1 : 2;
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify([{ staff, email: 'staff' + staff + '@example.test', ready: true, until: 0 }]),
      });
    });

    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill(account.email);
    await current.getByLabel('Пароль').fill('Directory-race-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('button', { name: 'Организация', exact: true }).click();

    const editButtons = current.getByRole('button', { name: 'Изменить', exact: true });
    await editButtons.nth(0).click();
    const dialog = current.getByRole('dialog');
    await dialog.waitFor();
    await current.waitForFunction(() => document.querySelectorAll('input[type="email"]').length > 0);
    const deadline = Date.now() + 5000;
    while (directoryRequests < 1 && Date.now() < deadline) await current.waitForTimeout(20);
    assert.equal(directoryRequests, 1, 'first employee directory request should be pending');

    await dialog.getByRole('button', { name: 'Закрыть' }).click();
    await editButtons.nth(1).click();
    await current.waitForFunction(() => document.querySelector('input[type="email"]')?.value === 'staff2@example.test', undefined, { timeout: 5000 });
    assert.equal(directoryRequests, 2, 'second employee directory request should complete independently');

    releaseFirst?.();
    await current.waitForTimeout(100);
    assert.equal(await dialog.locator('input[type="email"]').inputValue(), 'staff2@example.test',
      'late response for the first employee must not overwrite the second employee access details');
  } finally {
    releaseFirst?.();
    await context.close();
  }
});

test('owner team displays all 100 employees without truncation', async () => {
  const { context, page: current } = await openPage();
  const team = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    name: 'Мастер ' + String(index + 1).padStart(2, '0'),
    role: 'Мастер',
    days: [0, 1, 2, 3, 4],
    from: 540,
    to: 1080,
    active: true,
    branch: 0,
  }));
  const account = {
    email: 'large-team@example.test',
    owner: 'Тестовый владелец',
    company: 'Команда из 100 человек',
    biz: 0,
    plan: { id: 'professional', name: 'Профессиональный', price: 1990, limit: 0, online: true, options: ['calendar', 'services'] },
    billing: { balanceKop: 0, debtKop: 0, nextChargeAt: Date.now() + 86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
    team,
    branches: [{ id: 0, name: 'Основной филиал', address: '', active: true }],
    catalog: [],
  };
  try {
    await waitForLanding(current, []);
    await current.route('**/api/private/calendar', route => route.fulfill({ json: { rows: [], items: [] } }));
    await current.route('**/api/account/login', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ...account, token: 'large-team-owner-token' }),
    }));
    await current.route('**/api/private/me', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(account),
    }));
    await current.route('**/api/private/greensms', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ moduleEnabled: false }),
    }));

    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill(account.email);
    await current.getByLabel('Пароль').fill('Large-team-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    await current.getByRole('button', { name: 'Организация', exact: true }).click();

    const members = current.locator('.members .member');
    await current.waitForFunction(() => document.querySelectorAll('.members .member').length === 100, undefined, { timeout: 10_000 });
    assert.equal(await members.count(), 100, 'the owner interface must render all 100 active employees');
    await members.filter({ hasText: 'Мастер 01' }).waitFor();
    await members.filter({ hasText: 'Мастер 100' }).waitFor();
    assert.match(await current.locator('.tools').innerText(), /В команде · 100/);
  } finally {
    await context.close();
  }
});

test('calendar keeps historical appointments visible for archived employees without making them bookable', async () => {
  const { context, page: current } = await openPage();
  const day = await current.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date()));
  const activeEmployee = {
    id: 1, name: 'Действующий мастер', role: 'Мастер',
    days: [0, 1, 2, 3, 4, 5, 6], from: 540, to: 1080,
    active: true, branch: 0,
  };
  const archivedEmployee = {
    id: 2, name: 'Архивный мастер', role: 'Мастер',
    days: [0, 1, 2, 3, 4, 5, 6], from: 540, to: 1080,
    active: false, branch: 0,
  };
  const account = {
    email: 'archived-calendar@example.test',
    owner: 'Тестовый владелец',
    company: 'История команды',
    biz: 0,
    plan: { id: 'professional', name: 'Профессиональный', price: 1990, limit: 0, online: true, options: ['calendar', 'services'] },
    billing: { balanceKop: 0, debtKop: 0, nextChargeAt: Date.now() + 86400000, trialEndsAt: null, trialActive: false, overdue: false, currency: 'RUB' },
    team: [activeEmployee, archivedEmployee],
    branches: [{ id: 0, name: 'Основной филиал', address: '', active: true }],
    catalog: [{ id: 0, name: 'Стрижка', minutes: 60, price: 1000, active: true, staffIds: [1], branchIds: [0] }],
  };
  try {
    await waitForLanding(current, []);
    await current.route('**/api/account/login', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ...account, token: 'archived-calendar-owner-token' }),
    }));
    await current.route('**/api/private/me', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(account),
    }));
    await current.route('**/api/private/calendar', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        items: account.catalog,
        rows: [{
          id: 901, version: 7, biz: 0, branch: 0, staff: 2, service: 0, day, start: 600,
          name: 'Клиент из истории', phone: '+79991234567', detail: '',
        }],
      }),
    }));
    await current.route('**/api/private/greensms', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ moduleEnabled: false }),
    }));

    await current.getByRole('button', { name: 'Войти', exact: true }).first().click();
    await current.getByLabel('Электронная почта').fill(account.email);
    await current.getByLabel('Пароль').fill('Archived-calendar-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();
    // Ensure the existing appointment is in the dashboard query cache before entering the calendar.
    await current.getByRole('button', { name: /Записи сегодня/ }).getByText('1', { exact: true }).waitFor();
    await current.getByRole('button', { name: 'Работа с клиентами', exact: true }).click();
    await current.getByRole('button', { name: 'Новая запись', exact: true }).waitFor();

    await current.getByText('Архивный мастер', { exact: true }).first().waitFor({ timeout: 10_000 });
    await current.getByText('Клиент из истории', { exact: true }).waitFor();
    assert.equal(await current.locator('.head').count(), 2,
      'the calendar must include the archived employee column for a day with historical appointments');
    assert.equal(await current.locator('.column').count(), 2,
      'historical appointments must remain in their original employee column');
    let submittedVersion:number|undefined;
    await current.route('**/api/private/visits', async route => {
      submittedVersion=route.request().postDataJSON().version;
      await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:{code:'APPOINTMENT_VERSION_CONFLICT',message:'Запись была изменена.'}})});
    });
    await current.getByText('Клиент из истории',{exact:true}).click();
    await current.getByRole('button',{name:'Отменить запись',exact:true}).click();
    await current.getByRole('button',{name:'Да, отменить запись',exact:true}).click();
    await current.getByRole('dialog',{name:'Запись изменена'}).waitFor();
    assert.equal(submittedVersion,7);
    await current.getByRole('button',{name:'Вернуться в календарь'}).click();
    await current.getByRole('button', { name: 'Новая запись', exact: true }).first().click();
    const specialist = current.getByRole('dialog', { name: 'Новая запись' }).locator('form select').nth(1);
    await specialist.waitFor({ state: 'visible' });
    assert.equal(await specialist.locator('option').filter({ hasText: 'Архивный мастер' }).count(), 0,
      'archived employees must not be selectable for new appointments');
  } finally {
    await context.close();
  }
});

test('employee session survives a full page reload and restores the staff portal', async () => {
  const { context, page: current, diagnostics } = await openPage();
  try {
    await waitForLanding(current, diagnostics);
    await current.evaluate(() => localStorage.setItem('slotgo_staff_token', 'staff-session-persistence-test-token'));
    await current.route('**/api/staff/agenda?*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          company: 'Тестовая организация',
          person: {
            id: 1, name: 'Тестовый сотрудник', role: 'Мастер',
            days: [0, 1, 2, 3, 4], from: 540, to: 1020,
            active: true, branch: 0,
          },
          location: { id: 0, name: 'Основной филиал', address: 'Тестовый адрес', active: true },
          rows: [],
        }),
      });
    });
    await current.reload({ waitUntil: 'networkidle' });
    await current.getByRole('heading', { name: 'Мои записи' }).waitFor({ timeout: 10_000 });
    assert.equal(await current.getByRole('heading', { name: 'Тестовый сотрудник' }).count(), 1);
    assert.equal(await current.evaluate(() => localStorage.getItem('slotgo_staff_token')), 'staff-session-persistence-test-token');
    assert.equal(await current.getByRole('heading', { name: /онлайн-запись/i }).count(), 0);
  } finally {
    await context.close();
  }
});

test('public help is available without authentication and both guides load their illustrations', async () => {
  const { context, page: current, diagnostics } = await openPage();
  try {
    await current.goto(baseUrl + '/help', { waitUntil: 'networkidle' });
    await current.getByRole('heading', { name: 'Руководство пользователя' }).waitFor();
    await current.getByRole('tab', { name: 'Кабинет владельца' }).click();
    await current.getByRole('heading', { name: 'Руководство владельца' }).waitFor();
    const waitForGuideIllustration = async () => {
      const illustration = current.locator('img.helpShot');
      await illustration.waitFor();
      await current.waitForFunction(() => {
        const image = document.querySelector('img.helpShot') as HTMLImageElement | null;
        return Boolean(image && image.complete && image.naturalWidth > 0);
      }, undefined, { timeout: 10_000 });
    };
    await waitForGuideIllustration();
    await current.getByRole('tab', { name: 'Кабинет сотрудника' }).click();
    await current.getByRole('heading', { name: 'Руководство сотрудника' }).waitFor();
    await waitForGuideIllustration();
    await current.getByRole('link', { name: 'Версия для чтения и печати' }).click();
    await current.waitForURL('**/docs/USER-GUIDE.md');
    const response = await current.request.get(baseUrl + '/docs/USER-GUIDE.md');
    assert.equal(response.status(), 200);
    assert.match(await response.text(), /Руководство пользователя SlotGo/);
    assert.deepEqual(diagnostics, []);
  } finally {
    await context.close();
  }
});


test('public help is comfortable on a phone-sized viewport and uses the landing brand', async () => {
  const { context, page: current, diagnostics } = await openPage();
  try {
    await current.setViewportSize({ width: 360, height: 800 });
    await current.goto(baseUrl + '/help', { waitUntil: 'networkidle' });
    await current.getByRole('heading', { name: 'Руководство пользователя' }).waitFor();
    const brand = current.locator('.helpHeader .brand');
    await brand.waitFor();
    assert.equal(await brand.locator('img[src="/favicon.svg"]').count(), 1);
    assert.equal(await brand.innerText(), 'SlotGo');
    const dimensions = await current.evaluate(() => {
      const page = document.querySelector('.helpPage') as HTMLElement;
      const article = document.querySelector('.helpArticle') as HTMLElement;
      const toc = document.querySelector('.helpArticle > .helpToc') as HTMLElement;
      const docSection = document.querySelector('.helpArticle > .helpToc + section') as HTMLElement;
      const pageStyle = getComputedStyle(page);
      const articleStyle = getComputedStyle(article);
      const tocStyle = getComputedStyle(toc);
      return {
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
        pageDisplay: pageStyle.display,
        mainDisplay: getComputedStyle(document.querySelector('.helpPageMain') as HTMLElement).display,
        pageHeight: pageStyle.height,
        articleWidth: article.getBoundingClientRect().width,
        articleMaxHeight: articleStyle.maxHeight,
        articleOverflow: articleStyle.overflow,
        tocBottom: toc.getBoundingClientRect().bottom,
        tocHeight: toc.getBoundingClientRect().height,
        tocPosition: tocStyle.position,
        docSectionTop: docSection.getBoundingClientRect().top,
        docSectionVisible: docSection.getBoundingClientRect().width > 0,
        documentText: docSection.innerText,
      };
    });
    assert.ok(dimensions.content <= dimensions.viewport, 'mobile help must not scroll horizontally');
    assert.equal(dimensions.pageDisplay, 'flex', 'public page shell should use a flex column to keep the footer below the content');
    assert.equal(dimensions.mainDisplay, 'block', 'help content must use a normal vertical document flow');
    assert.ok(Number.parseFloat(dimensions.pageHeight) >= 800, 'help page height must grow beyond the phone viewport to fit documentation');
    assert.equal(dimensions.articleMaxHeight, 'none', 'documentation must not be clipped to viewport height');
    assert.equal(dimensions.articleOverflow, 'visible', 'documentation must flow below the viewport');
    assert.ok(dimensions.articleWidth >= 330, 'documentation must use the full phone width');
    assert.equal(dimensions.docSectionVisible, true);
    assert.equal(dimensions.tocPosition, 'static', 'contents navigation must stay in normal document flow');
    assert.ok(dimensions.tocHeight > 0, 'contents navigation must have its own layout height');
    assert.ok(dimensions.tocBottom <= dimensions.docSectionTop, 'contents navigation must not overlap the first documentation section');
    assert.match(dimensions.documentText, /Откройте сайт/);
    await current.setViewportSize({ width: 1280, height: 900 });
    const desktopFlow = await current.evaluate(() => {
      const toc = document.querySelector('.helpArticle > .helpToc')!.getBoundingClientRect();
      const firstSection = document.querySelector('.helpArticle > .helpToc + section')!.getBoundingClientRect();
      return { tocBottom: toc.bottom, sectionTop: firstSection.top };
    });
    assert.ok(desktopFlow.tocBottom <= desktopFlow.sectionTop, 'desktop contents navigation must not overlap the documentation text');
    await current.getByRole('tab', { name: 'Кабинет сотрудника' }).click();
    await current.getByRole('heading', { name: 'Руководство сотрудника' }).waitFor();
    assert.equal(await current.getByRole('tab', { name: 'Кабинет сотрудника' }).isVisible(), true);
    assert.deepEqual(diagnostics, []);
  } finally {
    await context.close();
  }
});


test('superadmin GreenSMS panel renders and safely exercises the Viber/WhatsApp test form', async () => {
  const context = await browser.newContext();
  const current = await context.newPage();
  const diagnostics: string[] = [];
  let submitted: Record<string, unknown> | undefined;
  let submittedHlr: Record<string, unknown> | undefined;
  let submittedCallPassword: Record<string, unknown> | undefined;
  let submittedIncomingCall: Record<string, unknown> | undefined;
  let callRows: any[] = [];
  let hlrRows: any[] = [];
  let importedCsv: string | undefined;
  let accountInfoRequests = 0;
  await current.route('**/api/admin/greensms/financial-analytics/export?days=*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      filename: 'greensms-financial-report-2026-12-27.csv', content: '\uFEFFРаздел;Период;Сервис;Валюта\r\nСервисы;За период;SMS;RUB',
    }) });
  });
  await current.route('**/api/admin/greensms/financial-analytics?days=*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      summary: { operations: 4, successful: 2, failed: 1, pendingOrOther: 1, unconfirmedCostOperations: 1,
        confirmedCosts: [{ currency: 'RUB', amountMinor: 600, pricedOperations: 2, averageMinor: 300 }] },
      byService: [
        { service: 'sms', label: 'SMS', operations: 2, successful: 1, failed: 1, pendingOrOther: 0, pricedOperations: 1, unconfirmedCostOperations: 0, costs: [{ currency: 'RUB', amountMinor: 200, pricedOperations: 1, averageMinor: 200 }] },
        { service: 'hlr', label: 'HLR', operations: 2, successful: 1, failed: 0, pendingOrOther: 1, pricedOperations: 1, unconfirmedCostOperations: 1, costs: [{ currency: 'RUB', amountMinor: 400, pricedOperations: 1, averageMinor: 400 }] },
      ],
      daily: [{ period: '2026-12-26', service: 'sms', currency: 'RUB', operations: 1, amountMinor: 200 }],
      monthly: [{ period: '2026-12', service: 'sms', currency: 'RUB', operations: 1, amountMinor: 200 }],
      providerStatement: { importedOperations: 1, groups: [{ source: 'SMS → Детализация', direction: 'debit', currency: 'RUB', operations: 1, amountMinor: 400, matched: 0 }], daily: [], monthly: [], note: 'Детализация показывается отдельно.' },
      notes: { averages: 'Средняя стоимость рассчитывается отдельно по валюте.' },
    }) });
  });
  current.on('pageerror', (error) => diagnostics.push('pageerror: ' + error.message));
  current.on('console', (message) => { if (message.type() === 'error') diagnostics.push('console: ' + message.text()); });
  await current.route('**/api/admin/greensms/account-info*', async (route) => {
    accountInfoRequests++;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      checkedAt: '2026-12-26T18:00:00.000Z',
      balance: { ok: true, data: { balance: '125.50', currency: 'RUB' } },
      tariff: { ok: true, data: { tariff: [
        { country_name: 'Belarus', country_code: 'BY', operator_name: 'MTS', mcc: 257, mnc: 2, price_sms: '25.00', price_sms_template: '5.00', price_call: '1.50', price_call_receive: '0.75', price_voice: '3.0', price_simpush: '2.5', price_telegram: '1.6' },
        { country_name: 'Belarus', country_code: 'BY', operator_name: 'A1', mcc: 257, mnc: 1, price_sms: '25.00', price_sms_template: '5.00', price_call: '1.50', price_call_receive: '0.75', price_voice: '3.0', price_simpush: '2.5', price_telegram: '1.6' },
        { country_name: 'Armenia', country_code: 'AM', operator_name: 'Ucom', mcc: 283, mnc: 10, price_sms: '25.00', price_sms_template: '25.00', price_call: '1.50', price_call_receive: '0.75', price_voice: '3.0', price_simpush: '2.5', price_telegram: '1.6' },
      ] } },
      serviceStatus: { ok: true, data: { status: 'ok' } },
    }) });
  });
  await current.route('**/api/admin/greensms/channels', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ viberEnabled: true, whatsappEnabled: true, hlrEnabled: true, callPasswordEnabled: true, incomingCallEnabled: true }) });
    } else {
      await route.continue();
    }
  });
  await current.route('**/api/admin/greensms/calls', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: callRows }) });
  });
  await current.route('**/api/admin/greensms/calls/password', async (route) => {
    submittedCallPassword = route.request().postDataJSON();
    callRows.unshift({
      id: 2, kind: 'call_password', phone_masked: '79••••••22',
      provider_request_id: '12345678-1234-4234-8234-123456789012',
      status: 'accepted', provider_cost_minor: null, provider_cost_currency: null, created_at: Date.now(),
    });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, id: 2, requestId: '12345678-1234-4234-8234-123456789012', phone: '79••••••22', status: 'accepted', cost: null,
    }) });
  });
  await current.route('**/api/admin/greensms/calls/incoming', async (route) => {
    submittedIncomingCall = route.request().postDataJSON();
    callRows.unshift({
      id: 3, kind: 'incoming', phone_masked: '79••••••22', provider_request_id: '12345678-1234-4234-8234-123456789013',
      provider_number: '74951234567', status: 'accepted', provider_cost_minor: 35, provider_cost_currency: 'RUB', created_at: Date.now(),
    });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, id: 3, requestId: '12345678-1234-4234-8234-123456789013', phone: '79••••••22', number: '74951234567', status: 'accepted', cost: { amountMinor: 35, currency: 'RUB' },
    }) });
  });
  await current.route('**/api/admin/greensms/hlr', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true, rows: hlrRows }) });
  });
  await current.route('**/api/admin/greensms/hlr/check', async (route) => {
    submittedHlr = route.request().postDataJSON();
    hlrRows = [{
      id: 1, phone_masked: '79••••••22', provider_request_id: '12345678-1234-4234-8234-123456789012',
      status: 'accepted', result: { request_id: '12345678-1234-4234-8234-123456789012' },
      provider_cost_minor: null, provider_cost_currency: null, created_at: Date.now(),
    }];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, id: 1, requestId: '12345678-1234-4234-8234-123456789012', phone: '79••••••22', status: 'accepted',
      result: { request_id: '12345678-1234-4234-8234-123456789012' }, cost: null,
    }) });
  });
  await current.route('**/api/admin/greensms/hlr/*/status', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, id: 1, status: 'completed', result: { status: 'active', country: 'RU', network: 'Test carrier', mcc: '250', mnc: '01' }, cost: null }) });
  });
  await current.route('**/api/admin/greensms/reconciliation', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      importedOperations: 1, unmatchedDebits: [{
        operation_id: 'greensms-browser-row', occurred_at: Date.parse('2026-12-26T13:12:57Z'),
        amount_minor: 1290, description: JSON.stringify({ source: 'greensms_sms_detail', fields: {
          'Телефон': '79990000001', 'Дата отправки': '2026-12-26 13:12:57', 'Статус': 'Доставлено',
          'Отправитель': 'GREENSMS', 'Текст': 'Полный текст', 'Страна': 'Россия', 'Оператор': 'Билайн',
          'Регион': 'Москва', 'Тэг': 'slotgo-test', 'SMS': '1', 'Цена': '12,9',
        } }),
      }],
    }) });
  });
  await current.route('**/api/admin/greensms/reconciliation/import', async (route) => {
    importedCsv = route.request().postDataJSON().csv;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: 1, inserted: 1, duplicates: 0 }) });
  });
  await current.route('**/api/admin/greensms/test-channel-send', async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 9876, recipient: '+79990001122', requestId: 'browser-mocked-provider-request' }),
    });
  });
  try {
    await current.goto(baseUrl + '/control.html', { waitUntil: 'networkidle' });
    await current.getByRole('heading', { name: 'Суперадминистратор' }).waitFor();
    await current.getByLabel('Логин или почта администратора').fill('browser.admin@example.test');
    await current.getByLabel('Пароль').fill('Browser-admin-password-2026');
    await current.getByRole('button', { name: 'Войти в панель' }).click();
    await current.getByRole('heading', { name: 'Организации' }).waitFor();
    await current.getByRole('button', { name: 'GreenSMS', exact: true }).click();

    const greenSmsHeading = current.locator('h1').filter({ hasText: 'GreenSMS' });
    await greenSmsHeading.waitFor();
    const greenSmsIntro = current.locator('.greenSmsAdminHeader');
    assert.equal((await greenSmsIntro.locator('h2').innerText()).trim(), 'GreenSMS');
    assert.equal((await greenSmsIntro.locator('p').innerText()).trim(), 'Управление SMS, Viber, WhatsApp, звонками и проверкой номеров.');
    assert.equal(await greenSmsIntro.getByText(/Центр управления общим аккаунтом SlotGo/).count(), 0, 'the GreenSMS intro must use plain, task-oriented wording');
    const accountInfo = current.getByTestId('greensms-admin-account-info');
    try {
      await accountInfo.getByText('Тариф и доступные услуги').waitFor();
    } catch (error) {
      throw new Error('GreenSMS account overview did not render. Body: ' + (await current.locator('body').innerText()) + '\\nBrowser diagnostics: ' + diagnostics.join('\\n'));
    }
    try {
      await accountInfo.getByTestId('greensms-account-balance').getByText('125.50 RUB').waitFor();
    } catch (error) {
      throw new Error('GreenSMS mocked balance did not render. Account overview count: ' + await accountInfo.count() + ', visible: ' + await accountInfo.isVisible().catch(() => false) + ', mock requests: ' + accountInfoRequests + '. Body: ' + (await current.locator('body').innerText()) + '\\nBrowser diagnostics: ' + diagnostics.join('\\n'));
    }
    const tariffTable = accountInfo.getByTestId('greensms-tariff-table');
    await tariffTable.getByText('MTS', { exact: true }).waitFor();
    await tariffTable.getByText('25.00', { exact: true }).first().waitFor();
    assert.equal(await tariffTable.locator('tbody tr').count(), 3);
    await accountInfo.getByRole('searchbox', { name: 'Поиск по стране, оператору или MCC/MNC' }).fill('MTS');
    assert.equal(await tariffTable.locator('tbody tr').count(), 1, 'tariff search must filter operator rows');
    await tariffTable.getByText('MTS', { exact: true }).waitFor();
    await accountInfo.getByTestId('greensms-account-api-status').getByText('ok', { exact: true }).waitFor();
    assert.equal(await accountInfo.locator('pre.greenSmsApiResponse').count(), 0, 'raw provider JSON must not be shown');
    const balanceSummary = current.locator('#greensms-overview');
    await balanceSummary.waitFor({ state: 'attached' });
    assert.equal(await balanceSummary.count(), 1, 'the balance summary must be directly below the GreenSMS heading');
    const sectionMenu = current.locator('.greenSmsSectionNav');
    const serviceMenu = current.getByTestId('greensms-service-navigation');
    assert.deepEqual((await serviceMenu.locator('button').allTextContents()).map(value => value.trim()), ['SMS', 'Viber', 'WhatsApp', 'Voice · скоро', 'Call Password', 'Входящие звонки', 'HLR']);
    assert.equal(await serviceMenu.getByRole('button', { name: /Voice: раздел будет доступен/i }).isDisabled(), true);
    const serviceMenuLayout = await serviceMenu.evaluate(element => {
      const style = getComputedStyle(element);
      return { display: style.display, flexWrap: style.flexWrap, overflowX: style.overflowX };
    });
    assert.equal(serviceMenuLayout.display, 'flex');
    assert.equal(serviceMenuLayout.flexWrap, 'nowrap');
    assert.equal(serviceMenuLayout.overflowX, 'auto');
    assert.deepEqual(await sectionMenu.locator('button').allTextContents(), ['Обзор', 'Сервисы', 'Расходы', 'Журнал', 'Настройки']);
    const assertCompactSectionMenu = async (label: string) => {
      const styles = await sectionMenu.evaluate((element) => {
        const menu = getComputedStyle(element);
        const firstButton = element.querySelector('button') as HTMLButtonElement;
        const button = getComputedStyle(firstButton);
        return { display: menu.display, flexWrap: menu.flexWrap, overflowX: menu.overflowX, buttonWidth: button.width, buttonFlexShrink: button.flexShrink, buttonWhiteSpace: button.whiteSpace };
      });
      assert.equal(styles.display, 'flex', label + ': GreenSMS section menu must use the compact horizontal layout');
      assert.equal(styles.flexWrap, 'nowrap', label + ': GreenSMS section menu must remain on one line');
      assert.equal(styles.overflowX, 'auto', label + ': GreenSMS section menu must scroll horizontally when needed');
      assert.equal(styles.buttonFlexShrink, '0', label + ': menu buttons must keep their compact intrinsic width');
      assert.equal(styles.buttonWhiteSpace, 'nowrap', label + ': menu labels must not wrap');
    };
    await current.setViewportSize({ width: 1440, height: 900 });
    await assertCompactSectionMenu('desktop');
    await current.setViewportSize({ width: 390, height: 844 });
    await assertCompactSectionMenu('mobile');
    await current.setViewportSize({ width: 1440, height: 900 });
    const adminPath = new URL(current.url()).pathname;
    for (const section of ['overview', 'send', 'analytics', 'history', 'settings']) {
      await sectionMenu.locator('button[data-section="' + section + '"]').click();
      assert.equal(new URL(current.url()).pathname, adminPath, 'GreenSMS section navigation must keep the superadmin route');
      assert.equal(new URL(current.url()).hash, '', 'GreenSMS section navigation must not modify the URL hash');
      assert.equal(await sectionMenu.locator('button[data-section="' + section + '"]').getAttribute('aria-pressed'), 'true');
      await greenSmsHeading.waitFor();
    }
    assert.equal(await current.locator('#greensms-analytics').count(), 1);
    await sectionMenu.locator('button[data-section="analytics"]').click();
    assert.equal(await current.getByRole('heading', { name: 'Динамика по дням' }).count(), 1, 'analytics must expose the daily trend section');
    await current.getByTestId('greensms-financial-analytics').getByRole('heading', { name: 'Финансовая аналитика GreenSMS' }).waitFor();
    await current.getByTestId('greensms-financial-analytics').getByText('6.00 RUB', { exact: true }).waitFor();
    const downloadPromise = current.waitForEvent('download');
    await current.getByTestId('greensms-financial-analytics').getByRole('button', { name: 'Экспорт CSV' }).click();
    const reportDownload = await downloadPromise;
    assert.equal(reportDownload.suggestedFilename(), 'greensms-financial-report-2026-12-27.csv');
    assert.equal(await current.locator('#greensms-history').count(), 1);
    const statementFile = current.getByTestId('greensms-statement-file');
    await statementFile.setInputFiles({
      name: 'greensms-detail.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Телефон;Дата отправки;Статус;Отправитель;Текст;Страна;Оператор;Регион;Тэг;SMS;Цена\\n79990000001;2026-12-26 13:12:57;Доставлено;GREENSMS;Полный текст;Россия;Билайн;Москва;slotgo-test;1;12,9', 'utf8'),
    });
    await current.getByText('Выбран файл:').waitFor();
    await current.getByTestId('greensms-statement-import').click();
    await current.getByRole('status').filter({ hasText: 'Обработано строк: 1' }).waitFor();
    assert.match(importedCsv || '', /79990000001/);
    for (const value of ['79990000001', 'Доставлено', 'GREENSMS', 'Полный текст', 'Россия', 'Билайн', 'Москва', 'slotgo-test', '12,9 RUB']) {
      await current.getByText(value, { exact: true }).first().waitFor();
    }

    await current.getByTestId('greensms-service-navigation').getByRole('button', { name: 'Viber' }).click();
    const serviceTabs = current.getByTestId('greensms-service-tabs');
    assert.deepEqual(await serviceTabs.locator('button').allTextContents(), ['Обзор', 'Операции', 'История', 'Настройки']);
    const assertHorizontalServiceTabs = async (width: number) => {
      await current.setViewportSize({ width, height: 900 });
      const layout = await serviceTabs.evaluate(element => {
        const style = getComputedStyle(element);
        const button = element.querySelector('button')!;
        const buttonStyle = getComputedStyle(button);
        return {
          display: style.display, flexWrap: style.flexWrap, overflowX: style.overflowX,
          buttonDisplay: buttonStyle.display, buttonFlex: buttonStyle.flex,
          buttonWidth: button.getBoundingClientRect().width, navWidth: element.getBoundingClientRect().width,
        };
      });
      assert.equal(layout.display, 'flex', 'service tabs must be a horizontal flex row');
      assert.equal(layout.flexWrap, 'nowrap', 'service tabs must never wrap into a vertical list');
      assert.equal(layout.overflowX, 'auto', 'narrow screens must scroll tabs horizontally');
      assert.ok(['flex', 'inline-flex'].includes(layout.buttonDisplay), 'tab buttons must preserve their horizontal flex layout');
      assert.match(layout.buttonFlex, /^0 0 auto/, 'tab buttons must keep their natural width');
      assert.ok(layout.buttonWidth < layout.navWidth, 'tab buttons must not expand to full-width vertical rows');
    };
    await assertHorizontalServiceTabs(1280);
    await assertHorizontalServiceTabs(390);
    await current.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await current.getByTestId('greensms-service-overview').isVisible(), true, 'each service opens its own overview first');
    await serviceTabs.getByRole('button', { name: 'Настройки' }).click();
    assert.equal(await current.getByTestId('greensms-service-settings').isVisible(), true, 'service settings must be an independent tab');
    await serviceTabs.getByRole('button', { name: 'Операции' }).click();
    const form = current.getByTestId('greensms-admin-channel-test');
    await form.getByRole('heading', { name: 'Отправка Viber' }).waitFor();
    assert.equal(await form.isVisible(), true, 'the selected Viber workspace must be visible');
    assert.equal(await current.getByTestId('greensms-hlr-panel').isVisible(), false, 'unselected HLR workspace must stay hidden');
    const recipient = form.getByTestId('greensms-admin-recipient');
    const sender = form.getByTestId('greensms-admin-sender');
    const message = form.getByTestId('greensms-admin-message');
    const consent = form.getByTestId('greensms-admin-consent');
    const send = form.getByTestId('greensms-admin-send');
    await recipient.waitFor();
    await sender.waitFor();
    await form.getByTestId('greensms-admin-cascade').waitFor();
    await message.waitFor();
    await consent.waitFor();
    assert.equal(await send.isDisabled(), true, 'sending must require explicit consent confirmation');

    await recipient.fill('+79990001122');
    await sender.fill('SlotGo Viber');
    await form.getByTestId('greensms-admin-cascade').selectOption('sms');
    await message.fill('Viber browser regression test');
    assert.equal(await send.isDisabled(), true, 'the Viber send button must remain disabled before consent');
    await consent.check();
    assert.equal(await send.isEnabled(), true);
    await send.click();
    await current.getByRole('status').filter({ hasText: /Тестовое VIBER принято GreenSMS/i }).waitFor();
    assert.deepEqual(submitted, {
      phone: '+79990001122',
      channel: 'viber',
      sender: 'SlotGo Viber',
      message: 'Viber browser regression test',
      cascade: 'sms',
      consentConfirmed: true,
    });

    await serviceTabs.getByRole('button', { name: 'История' }).click();
    assert.equal(await current.getByTestId('greensms-service-message-history').isVisible(), true, 'Viber history must be separated from its send form');
    await current.getByTestId('greensms-service-navigation').getByRole('button', { name: 'WhatsApp' }).click();
    const whatsappTabs = current.getByTestId('greensms-service-tabs');
    assert.equal(await current.getByTestId('greensms-service-overview').isVisible(), true, 'WhatsApp keeps its own tab selection');
    await whatsappTabs.getByRole('button', { name: 'Операции' }).click();
    await form.getByRole('heading', { name: 'Отправка WhatsApp' }).waitFor();
    await sender.fill('invalid-sender');
    await message.fill('@template: 123e4567-e89b-12d3-a456-426614174000 { }');
    assert.equal(await consent.isChecked(), false, 'consent confirmation must reset after a test send');
    await consent.check();
    assert.equal(await send.isDisabled(), true, 'WhatsApp must reject an invalid Business API sender in the UI');
    await sender.fill('79990001122');
    assert.equal(await send.isEnabled(), true, 'a valid WhatsApp sender and consent should enable the test action');

    await current.getByTestId('greensms-service-navigation').getByRole('button', { name: 'HLR' }).click();
    const hlrTabs = current.getByTestId('greensms-service-tabs');
    await hlrTabs.getByRole('button', { name: 'Операции' }).click();
    const hlrPanel = current.getByTestId('greensms-hlr-panel');
    await hlrPanel.getByRole('heading', { name: 'Проверка номеров HLR' }).waitFor();
    assert.equal(await hlrPanel.isVisible(), true, 'the selected HLR workspace must be visible');
    assert.equal(await form.isVisible(), false, 'the previous Viber workspace must be hidden');
    const hlrPhone = hlrPanel.getByTestId('greensms-hlr-phone');
    const hlrCheck = hlrPanel.getByTestId('greensms-hlr-check');
    await hlrPhone.fill('+79990001122');
    assert.equal(await hlrCheck.isEnabled(), true, 'HLR request is enabled only when the superadmin has enabled the service');
    await hlrCheck.click();
    await hlrPanel.getByRole('status').filter({ hasText: /HLR-запрос принят GreenSMS/i }).waitFor();
    assert.deepEqual(submittedHlr, { phone: '+79990001122' });
    await hlrTabs.getByRole('button', { name: 'История' }).click();
    assert.equal(await hlrPanel.isVisible(), true, 'HLR history is a dedicated tab');
    await hlrPanel.getByText('79••••••22', { exact: true }).waitFor();
    await hlrPanel.getByText('Принят, ожидает результата', { exact: true }).waitFor();
    await hlrTabs.getByRole('button', { name: 'Настройки' }).click();
    assert.equal(await current.getByTestId('greensms-service-settings').isVisible(), true);

    await current.getByTestId('greensms-service-navigation').getByRole('button', { name: 'Call Password' }).click();
    await current.getByTestId('greensms-service-tabs').getByRole('button', { name: 'Операции' }).click();
    const callPanel = current.locator('[data-testid="greensms-call-panel"]:visible');
    await callPanel.locator('h3').filter({ hasText: /^Call Password$/ }).waitFor();
    await callPanel.getByTestId('greensms-call-phone').fill('+79990001122');
    const callPassword = callPanel.getByTestId('greensms-call-password');
    assert.equal(await callPassword.isEnabled(), true, 'Call Password requires its platform service toggle');
    await callPassword.click();
    await callPanel.getByRole('status').filter({ hasText: /Call Password принят GreenSMS/i }).waitFor();
    assert.deepEqual(submittedCallPassword, { phone: '+79990001122', language: 'ru' });
    await current.getByTestId('greensms-service-navigation').getByRole('button', { name: 'Входящие звонки' }).click();
    await current.getByTestId('greensms-service-tabs').getByRole('button', { name: 'Операции' }).click();
    const incomingPanel = current.locator('[data-testid="greensms-call-panel"]:visible');
    await incomingPanel.getByRole('heading', { name: 'Входящие звонки' }).waitFor();
    await incomingPanel.getByTestId('greensms-call-phone').fill('+79990001122');
    await incomingPanel.getByTestId('greensms-call-incoming').click();
    await incomingPanel.getByRole('status').filter({ hasText: /позвонить на номер 74951234567/i }).waitFor();
    assert.deepEqual(submittedIncomingCall, { phone: '+79990001122', tollFree: false });
    await current.getByTestId('greensms-service-tabs').getByRole('button', { name: 'История' }).click();
    await incomingPanel.getByText('74951234567', { exact: true }).waitFor();
    assert.deepEqual(diagnostics, []);
  } finally {
    await context.close();
  }
});


test('public pages remain horizontally contained across desktop, tablet and mobile viewports', async () => {
  const context = await browser.newContext();
  const current = await context.newPage();
  try {
    for (const width of [320, 375, 768, 1024]) {
      await current.setViewportSize({ width, height: 900 });
      for (const route of [
        { path: '/', heading: /онлайн-запись/i, status: 200 },
        { path: '/terms', heading: 'Пользовательское соглашение', status: 200 },
        { path: '/help', heading: 'Руководство пользователя', status: 200 },
        { path: '/__public-design-system-not-found__', heading: 'Страница не найдена', status: 404 },
      ]) {
        const response = await current.goto(baseUrl + route.path, { waitUntil: 'networkidle' });
        assert.equal(response?.status(), route.status, route.path + ' HTTP status at ' + width + 'px');
        await current.getByRole('heading', { name: route.heading }).waitFor();
        const dimensions = await current.evaluate(() => ({
          viewport: document.documentElement.clientWidth,
          document: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
        }));
        assert.ok(dimensions.document <= dimensions.viewport + 1,
          route.path + ' overflows horizontally at ' + width + 'px: ' + JSON.stringify(dimensions));
        assert.ok(dimensions.body <= dimensions.viewport + 1,
          route.path + ' body overflows horizontally at ' + width + 'px: ' + JSON.stringify(dimensions));
      }
    }
  } finally {
    await context.close();
  }
});

test('public header navigation collapses into an accessible mobile menu', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const current = await context.newPage();
  try {
    await current.goto(baseUrl, { waitUntil: 'networkidle' });
    await current.getByRole('heading', { name: /онлайн-запись/i }).waitFor();
    const toggle = current.locator('.sg-publicMenuToggle');
    await toggle.waitFor({ state: 'visible' });
    assert.equal(await toggle.getAttribute('aria-label'), 'Открыть меню');
    await toggle.click();
    const nav = current.locator('.sg-publicNav');
    assert.equal(await nav.isVisible(), true, 'mobile navigation should open');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle.getAttribute('aria-label'), 'Закрыть меню');
    await nav.getByRole('button', { name: 'Возможности' }).click();
    assert.equal(await nav.isVisible(), false, 'mobile navigation should close after selecting an item');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await toggle.getAttribute('aria-label'), 'Открыть меню');
  } finally {
    await context.close();
  }
});
