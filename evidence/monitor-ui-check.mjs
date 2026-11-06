import { chromium } from 'file:///C:/Users/sunni/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildDashboard, DEFAULT_FILTERS } from '../shared/analytics.js';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const checks = [], errors = [], requests = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('request', r => { if (r.url().endsWith('/api/ask')) requests.push(r.postDataJSON()); });
const check = (name, condition = true) => { assert.ok(condition, name); checks.push(name); };
const card = name => page.getByRole('button', { name: `查看${name}明细`, exact: true });
const topic = name => page.getByRole('navigation', { name: '监控主题' }).getByRole('button', { name, exact: true }).click();
const rows = () => page.locator('.monitor-detail-table tbody tr');
const close = () => page.getByRole('button', { name: '关闭明细', exact: true }).click();
const custom = async (start, end) => {
  await page.getByLabel('时间范围', { exact: true }).selectOption('custom');
  await page.getByLabel('开始日期', { exact: true }).fill(start); await page.getByLabel('结束日期', { exact: true }).fill(end);
  await page.getByRole('button', { name: '应用', exact: true }).click();
};
try {
  await page.goto('http://127.0.0.1:5173/');
  await page.getByRole('button', { name: '运营监控', exact: true }).click();
  await page.getByRole('heading', { name: '优先处理', exact: true }).waitFor();
  check('总览只有三个主题', await page.locator('.monitor-topic-card').count() === 3);
  check('异常优先列表首项为履约异常', (await page.locator('.monitor-priorities>button').first().innerText()).includes('履约率'));
  for (const [name, metrics] of [['经营情况', ['不含税净销售收入', '毛利额', '毛利率']], ['订单履约', ['履约率', '平均履约周期', '逾期待发订单']], ['库存与供应', ['供给缺口商品', '库存周转天数', '过半效期库存', '呆滞风险库存']]]) {
    await topic(name);
    for (const m of metrics) {
      await card(m).click();
      check(`${m}卡片切换趋势和明细`, await page.getByRole('heading', { name: `${m}趋势`, exact: true }).isVisible() && await card(m).getAttribute('aria-pressed') === 'true');
      if (await rows().count()) {
        await rows().first().locator('button').first().click();
        check(`${m}可打开记录依据`, await page.locator('dialog[open]').isVisible()); await close();
      } else check(`${m}空记录有说明`, await page.locator('.monitor-detail-table .monitor-empty').isVisible());
    }
  }
  await card('过半效期库存').click(); const before = await card('过半效期库存').innerText();
  await page.getByLabel('时间范围', { exact: true }).selectOption('lastmonth');
  check('期间改变不伪造当前库存变化', await card('过半效期库存').innerText() === before);
  await page.getByLabel('区域', { exact: true }).selectOption('华南');
  check('区域改变当前库存与明细', await rows().count() === 0);
  await topic('经营情况');
  check('主题切换保留全局日期与区域', await page.getByLabel('区域', { exact: true }).inputValue() === '华南' && await page.getByLabel('时间范围', { exact: true }).inputValue() === 'lastmonth');
  const expected = buildDashboard({ start: '2026-09-01', end: '2026-09-30', region: '华南' });
  check('区域销售额符合共同计算', (await card('不含税净销售收入').innerText()).includes(new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(expected.finance.current.net_revenue)));
  await page.getByLabel('区域', { exact: true }).selectOption('全部区域');
  await custom('2026-10-18', '2026-10-24'); await topic('订单履约'); await card('逾期待发订单').click();
  check('历史期末积压可查看订单', await rows().count() > 0);
  await rows().first().locator('button').click(); check('订单出库与分配原因可核对', (await page.locator('dialog').innerText()).includes('合格库存不足')); await close();
  await card('履约率').click(); const first = await rows().first().innerText();
  const dot = await page.locator('.monitor-chart .recharts-line-dots circle').first().boundingBox();
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
  check('点击真实趋势点可下钻', await page.getByLabel('查看趋势区间明细').inputValue() === '2026-10-18');
  await page.getByRole('button', { name: '恢复全部明细', exact: true }).click();
  await page.getByRole('button', { name: '下一页明细', exact: true }).click(); check('订单明细分页工作', await rows().first().innerText() !== first);
  await page.getByRole('button', { name: '上一页明细', exact: true }).click();
  await page.getByLabel('仅异常记录').check(); check('异常记录筛选工作', !(await rows().allTextContents()).some(t => t.includes('按约完成'))); await page.getByLabel('仅异常记录').uncheck();
  await page.getByRole('button', { name: '计算口径', exact: true }).click();
  check('口径先公式后取值，没有工程公式', (await page.locator('dialog').innerText()).includes('履约率 =') && !(await page.locator('dialog').innerText()).includes('SUM('));
  await page.getByLabel('选择指标').selectOption('gross_margin'); check('毛利口径使用不含税净收入', (await page.locator('.monitor-formula').innerText()).includes('不含税净销售收入'));
  await page.getByText('演示预警与 ABC 规则', { exact: true }).click(); check('规则说明可展开', await page.getByText('临期：已消耗超过一半保质期即提示。', { exact: false }).isVisible());
  await page.keyboard.press('Escape'); check('弹窗支持 Escape', await page.locator('dialog[open]').count() === 0);
  await topic('库存与供应'); await card('过半效期库存').click();
  await page.getByLabel('查看趋势区间明细').selectOption('2026-10-24');
  check('趋势选择沿用实际快照', (await page.locator('.monitor-detail-table .monitor-section-heading').innerText()).includes('2026-10-24'));
  const responsePromise = page.waitForResponse(r => r.url().endsWith('/api/ask') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '问这组数据', exact: true }).click();
  const response = await responsePromise;
  await page.locator('.ask-answer-footer').last().waitFor();
  await page.waitForFunction(() => { const s = JSON.parse(localStorage.getItem('zhiying.conversations.v1')); const a = s.sessions.find(ses => ses.id === s.activeId); return !a.busy && a.messages.at(-1)?.answer?.kind === 'analysis'; });
  check('追问实际通过 API 返回回答并完成流', response.status() === 200);
  check('追问保留库存快照和区域', requests.at(-1).context.snapshotDate === '2026-10-24' && requests.at(-1).context.filters.region === '全部区域');
  check('追问表格不是静态回复', await page.locator('.ask-answer .ask-table tbody tr').count() > 0);
  await page.getByRole('button', { name: /查看批次与消化依据/ }).last().click();
  check('回答返回看板保留历史明细', (await page.locator('.monitor-detail-table .monitor-section-heading').innerText()).includes('2026-10-24'));
  check('返回后的日期控件和实际范围一致', await page.getByLabel('时间范围', { exact: true }).inputValue() === 'custom');
  await page.getByRole('button', { name: '恢复全部明细', exact: true }).click();
  check('恢复明细返回最新快照', (await page.locator('.monitor-detail-table .monitor-section-heading').innerText()).includes('最新快照'));
  await page.getByLabel('时间范围', { exact: true }).selectOption('7');
  await topic('经营情况'); await page.screenshot({ path: 'evidence/monitor-finance.png', fullPage: true });
  await page.locator('.monitor-insight-row').first().click(); check('毛利异常打开归因依据', (await page.locator('dialog').innerText()).includes('成交价及折让影响'));
  await page.screenshot({ path: 'evidence/monitor-margin-detail.png', fullPage: true }); await close();
  await topic('库存与供应'); await page.screenshot({ path: 'evidence/monitor-inventory.png', fullPage: true });
  await page.locator('.monitor-insight-row').first().click(); check('A 类缺口打开供需和来货', (await page.locator('dialog').innerText()).includes('确认来货'));
  await page.screenshot({ path: 'evidence/monitor-supply-detail.png', fullPage: true }); await close();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  const cozeRequests = []; page.on('request', r => { if (r.url().endsWith('/api/chat')) cozeRequests.push(r); });
  await page.locator('.question-button').filter({ hasText: '订单履约查询' }).click();
  check('订单快捷入口保留本地索号且未发起 Coze', (await page.locator('.message.assistant').last().innerText()).includes('请提供订单号') && cozeRequests.length === 0);
  await page.locator('.question-button').filter({ hasText: '商品与库存查询' }).click();
  check('商品快捷入口保留本地索编码', (await page.locator('.message.assistant').last().innerText()).includes('请提供商品编码'));
  await page.reload(); check('刷新恢复对话记录', (await page.locator('.message.assistant').last().innerText()).includes('请提供商品编码'));
  await page.getByRole('button', { name: '运营监控', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 }); await topic('库存与供应');
  check('窄屏没有页面横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('窄屏筛选与主题入口可见', await page.getByLabel('区域', { exact: true }).isVisible());
  await page.screenshot({ path: 'evidence/monitor-mobile.png', fullPage: true });
  check('无浏览器运行错误', errors.length === 0);
  console.log(JSON.stringify({ checks: checks.length, errors }, null, 2));
} catch (error) {
  await page.screenshot({ path: 'evidence/monitor-ui-failure.png', fullPage: true });
  console.error(error); process.exitCode = 1;
} finally {
  writeFileSync('evidence/monitor-ui-checks.json', JSON.stringify({ checks, errors, requestScopes: requests.map(r => r.context) }, null, 2));
  await browser.close();
}
