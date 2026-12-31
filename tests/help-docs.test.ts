import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');

test('public help route and navigation are wired into both workspaces and landing', async () => {
  const [main, landing, ownerShell, workspace, help, staticServer, site, helpCss, publicLayout] = await Promise.all([
    read('../client/src/main.tsx'),
    read('../client/src/Landing.tsx'),
    read('../client/src/OwnerShell.tsx'),
    read('../client/src/Workspace.tsx'),
    read('../client/src/Help.tsx'),
    read('../server/static.ts'),
    read('../client/src/Site.tsx'),
    read('../client/src/help.css'),
    read('../client/src/PublicLayout.tsx'),
  ]);
  assert.match(main, /path===['"]\/help['"]/);
  assert.match(landing, /href:\s*['"]\/help['"]/);
  assert.match(ownerShell, /<a href="\/help" title="Справка">/);
  assert.match(workspace, /staffHelpLink/);
  assert.match(help, /Кабинет владельца/);
  assert.match(help, /Кабинет сотрудника/);
  assert.ok(staticServer.includes("requestPath!=='/help'"));
  assert.match(help, /import \{PublicLayout,PublicHeader,PublicFooter,PublicPageIntro\} from '\.\/PublicLayout'/);
  assert.match(help, /<PublicLayout\b/);
  assert.match(publicLayout, /import \{Brand\} from '\.\/Site'/);
  assert.match(publicLayout, /<Brand\/>/);
  assert.match(site, /src=\"\/favicon\.svg\"/);
  assert.match(helpCss, /@media\(max-width:650px\)/);
  assert.match(helpCss, /grid-template-columns:1fr/);
});

test('both role guides and published illustration assets are present', async () => {
  const [owner, employee, ownerImage, employeeImage, serverWorkspace] = await Promise.all([
    read('../docs/USER-GUIDE-OWNER.md'),
    read('../docs/USER-GUIDE-EMPLOYEE.md'),
    read('../client/public/docs/images/owner-workspace.svg'),
    read('../client/public/docs/images/employee-workspace.svg'),
    read('../server/workspace.ts'),
  ]);
  for (const heading of ['Календарь и записи','Услуги и прайс','Сотрудники и графики','Филиалы','Онлайн-запись','QR-коды','Отчёты','Настройки']) {
    assert.ok(owner.includes(heading), 'owner guide should include ' + heading);
  }
  for (const heading of ['первый вход','Авторизация','расписания','Конфиденциальность','Telegram']) {
    assert.ok(employee.toLowerCase().includes(heading.toLowerCase()), 'employee guide should include ' + heading);
  }
  assert.match(ownerImage, /<svg/);
  assert.match(employeeImage, /<svg/);
  assert.doesNotMatch(serverWorkspace, /id:v.id,start:v.start,name:v.name,phone:v.phone/);
});

test('employee portal does not expose a clickable customer phone number', async () => {
  const workspace = await read('../client/src/Workspace.tsx');
  assert.doesNotMatch(workspace, /href=\{['"]tel:/);
  assert.match(workspace, /Контакты клиента доступны владельцу/);
});
