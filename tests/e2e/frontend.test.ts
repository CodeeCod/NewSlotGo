import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import Database from 'better-sqlite3';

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
      SUPERADMIN_LOGIN: '',
      SUPERADMIN_PASSWORD: '',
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

test('owner can register, enter the workspace, open the calendar and log out', async () => {
  const { context, page: current } = await openPage();
  try {
    await current.getByRole('heading', { name: /онлайн-запись/i }).waitFor();
    await current.getByRole('button', { name: /начать бесплатно/i }).click();
    await current.getByLabel('Ваше имя').fill('Frontend Test Owner');
    await current.getByLabel('Название организации').fill('Frontend Test Studio');
    await current.getByLabel('Электронная почта').fill('frontend.owner@example.test');
    await current.getByLabel('Пароль').fill('Frontend-test-password-2026');
    await current.getByRole('button', { name: 'Создать кабинет' }).click();
    await current.getByRole('alert').filter({ hasText: /проверьте почту/i }).waitFor();
    await current.getByRole('button', { name: 'Отправить письмо повторно' }).waitFor();

    // API integration tests cover the real one-time link. Here, mark the fixture
    // confirmed in SQLite so this browser test can continue through the workspace.
    const fixtureDb = new Database(join(directory, 'frontend.sqlite'));
    fixtureDb.prepare('UPDATE owners SET email_verified=1 WHERE email=?').run('frontend.owner@example.test');
    fixtureDb.prepare('DELETE FROM owner_email_verifications WHERE account=(SELECT id FROM owners WHERE email=?)').run('frontend.owner@example.test');
    fixtureDb.close();
    await current.getByRole('button', { name: 'Вход', exact: true }).click();
    await current.getByLabel('Электронная почта').fill('frontend.owner@example.test');
    await current.getByLabel('Пароль').fill('Frontend-test-password-2026');
    await current.getByRole('button', { name: 'Войти', exact: true }).last().click();

    await current.getByRole('heading', { name: 'Сотрудники' }).waitFor({ timeout: 15_000 });
    await current.getByText('Frontend Test Studio').first().waitFor();
    await current.getByRole('button', { name: 'Сменить тариф' }).click();
    await current.getByRole('heading', { name: 'Смена тарифа' }).waitFor();
    await current.getByText('Текущий тариф').waitFor();
    await current.getByRole('button', { name: 'Закрыть' }).last().click();
    await current.getByRole('button', { name: /календарь/i }).click();
    await current.getByRole('heading', { name: 'В команде пока нет сотрудников' }).waitFor();
    await current.getByRole('button', { name: 'Управление командой' }).waitFor();
    await current.getByRole('button', { name: 'Моя команда' }).click();
    await current.getByRole('button', { name: /выйти/i }).click();
    await current.getByRole('heading', { name: /онлайн-запись/i }).waitFor();
    const storage = await current.evaluate(() => ({
      token: localStorage.getItem('slotgo_token'),
      account: localStorage.getItem('slotgo_account'),
    }));
    assert.equal(storage.token, null);
    assert.equal(storage.account, null);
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
    assert.equal(dimensions.pageDisplay, 'block', 'help must use a normal vertical document flow, not the dashboard flex layout');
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
