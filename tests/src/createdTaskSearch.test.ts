import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesCreatedTaskArticleSearch, visibleCreatedTaskIds } from '../../src/utils/createdTaskSearch.ts';

const websiteNames = new Map([
  ['sh-list', '上海列表网'],
  ['bj-list', '北京列表网'],
  ['other', '上海资讯站'],
]);
const emptySearch = { websiteName: '', city: '', note: '' };

test('网站名称支持部分匹配，并保留同名片段的多个网站', () => {
  const task = { city: '上海' };
  assert.equal(matchesCreatedTaskArticleSearch(task, { website: 'sh-list' }, websiteNames, { ...emptySearch, websiteName: '列表网' }), true);
  assert.equal(matchesCreatedTaskArticleSearch(task, { website: 'bj-list' }, websiteNames, { ...emptySearch, websiteName: '列表网' }), true);
  assert.equal(matchesCreatedTaskArticleSearch(task, { website: 'other' }, websiteNames, { ...emptySearch, websiteName: '列表网' }), false);
});

test('城市和备注支持模糊搜索，三个条件必须在同一篇文章上成立', () => {
  const task = { city: '上海浦东', writing_suggestions: '介绍签证流程' };
  const search = { websiteName: '列表网', city: '浦东', note: '申请材料' };
  const matching = { website: 'sh-list', notes: '说明申请材料清单' };
  const otherWebsite = { website: 'other', notes: '说明申请材料清单' };
  const otherNote = { website: 'sh-list', notes: '说明服务价格' };
  assert.equal(matchesCreatedTaskArticleSearch(task, matching, websiteNames, search), true);
  assert.equal(matchesCreatedTaskArticleSearch(task, otherWebsite, websiteNames, search), false);
  assert.equal(matchesCreatedTaskArticleSearch(task, otherNote, websiteNames, search), false);
  assert.equal(matchesCreatedTaskArticleSearch(task, matching, websiteNames, { ...search, city: '北京' }), false);
});

test('备注为空时可搜索任务写作建议；查询两端空格和字母大小写不影响匹配', () => {
  const task = { city: 'Sydney', writing_suggestions: 'Focus on Visa Steps' };
  assert.equal(matchesCreatedTaskArticleSearch(task, { website: 'sh-list', notes: null }, websiteNames, {
    websiteName: ' 列表网 ', city: ' sydney ', note: ' visa ',
  }), true);
  assert.equal(matchesCreatedTaskArticleSearch(task, { website: 'sh-list', notes: '另一条备注' }, websiteNames, {
    ...emptySearch, note: 'Visa',
  }), false);
});

test('批量操作只取得筛选后可见文章的所属任务，重复文章不重复处理', () => {
  assert.deepEqual(visibleCreatedTaskIds({ articles: [
    { task_id: 'task-a' }, { task_id: 'task-a' }, { task_id: null }, { task_id: 'task-b' },
  ] }), ['task-a', 'task-b']);
  assert.deepEqual(visibleCreatedTaskIds({ articles: [] }), []);
});
