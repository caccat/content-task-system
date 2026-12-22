import assert from 'node:assert/strict';
import test from 'node:test';
import { findExistingWebsite, matchesWebsiteSearch, parseWebsiteImport, runWebsiteImport, type WebsiteImportGateway, type WebsiteImportPlanRow } from '../../src/utils/websiteImport.ts';

test('parses pasted spreadsheet columns, optional header, quoted cells and prices', () => {
  const rows = parseWebsiteImport('网站名称\t投稿平台\t发布单价（元）\r\n"网站\t甲"\t平台A\t￥1,200.50\r\n网站乙\t平台B\t0');
  assert.deepEqual(rows, [
    { line: 2, name: '网站\t甲', platform: '平台A', price: 1200.5, error: null },
    { line: 3, name: '网站乙', platform: '平台B', price: 0, error: null },
  ]);
});

test('reports malformed lines and duplicates in the pasted table', () => {
  const rows = parseWebsiteImport('网站甲\t平台A\t10\n网站甲\t平台B\t12\n网站乙\t平台B\t-1\n网站丙\t\t2\n网站丁\t平台D\t1.234\n网站戊\t平台E');
  assert.equal(rows[0].error, null);
  assert.match(rows[1].error || '', /第 1 行同名/);
  assert.match(rows[2].error || '', /单价/);
  assert.match(rows[3].error || '', /投稿平台/);
  assert.match(rows[4].error || '', /单价/);
  assert.match(rows[5].error || '', /恰好三列/);
  assert.match(parseWebsiteImport('"未闭合')[0].error || '', /引号未闭合/);
  assert.equal(parseWebsiteImport('网站\t平台\t1,2,3')[0].price, null);
});

test('search matches any part of a website name without case sensitivity', () => {
  assert.equal(matchesWebsiteSearch('  ABC 留学网  ', 'bc 留'), true);
  assert.equal(matchesWebsiteSearch('指南者留学', '南者'), true);
  assert.equal(matchesWebsiteSearch('指南者留学', '北京'), false);
  assert.deepEqual(findExistingWebsite(' 网站甲 ', [{ id: 'a', name: '网站甲' }, { id: 'b', name: '网站乙' }]), [{ id: 'a', name: '网站甲' }]);
});

test('imports new rows, skips selected duplicates, and overwrites while resetting timestamps', async () => {
  const calls: string[] = [];
  const dates: string[] = [];
  const gateway: WebsiteImportGateway = {
    listNames: async () => [{ id: 'old', name: '旧网站' }, { id: 'skip', name: '跳过网站' }],
    insert: async (row, status, now) => { calls.push(`insert:${row.name}:${status}`); dates.push(now); },
    overwrite: async (id, oldName, row, status, now) => {
      calls.push(`overwrite:${id}:${oldName}:${row.name}:${status}`);
      dates.push(now);
      return true;
    },
  };
  const rows: WebsiteImportPlanRow[] = [
    { line: 1, name: '新网站', platform: '平台A', price: 10, error: null, action: 'add', expectedExistingId: null },
    { line: 2, name: '旧网站', platform: '平台B', price: 20, error: null, action: 'overwrite', expectedExistingId: 'old' },
    { line: 3, name: '跳过网站', platform: '平台C', price: 30, error: null, action: 'skip', expectedExistingId: 'skip' },
  ];
  const result = await runWebsiteImport(rows, 'approved', gateway);
  assert.deepEqual(result, { createdLines: [1], overwrittenLines: [2], skippedLines: [3], failures: [] });
  assert.deepEqual(calls, ['insert:新网站:approved', 'overwrite:old:旧网站:旧网站:approved']);
  assert.equal(dates[0], dates[1]);
  assert.ok(Number.isFinite(Date.parse(dates[0])));
});

test('preflight and write failures are reported without hiding successful rows', async () => {
  const base: WebsiteImportPlanRow = { line: 1, name: '新网站', platform: '平台', price: 1, error: null, action: 'add', expectedExistingId: null };
  const written: string[] = [];
  const gateway: WebsiteImportGateway = {
    listNames: async () => [{ id: 'old', name: '旧网站' }, { id: 'newer', name: '新网站' }],
    insert: async row => { written.push(row.name); if (row.name === '失败网站') throw new Error('数据库不可用'); },
    overwrite: async () => false,
  };
  const result = await runWebsiteImport([
    base,
    { ...base, line: 2, name: '成功网站' },
    { ...base, line: 3, name: '失败网站' },
    { ...base, line: 4, name: '旧网站', action: 'overwrite', expectedExistingId: 'old' },
    { ...base, line: 5, name: '后续网站' },
  ], 'round1_test', gateway);
  assert.deepEqual(result.createdLines, [2, 5]);
  assert.deepEqual(result.failures.map(item => item.line), [1, 3, 4]);
  assert.match(result.failures[0].error, /已由其他人创建/);
  assert.match(result.failures[1].error, /数据库不可用/);
  assert.match(result.failures[2].error, /保存前发生变化/);
  assert.deepEqual(written, ['成功网站', '失败网站', '后续网站']);
  await assert.rejects(
    runWebsiteImport([base], 'round1_test', { ...gateway, listNames: async () => { throw new Error('连接超时'); } }),
    /连接超时/,
  );
});
