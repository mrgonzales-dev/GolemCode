import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SIDEBAR_WIDTH,
  clampSidebarWidth,
  parseChatOrder,
  parseSidebarOpen,
  parseSidebarWidth,
  parseStringArray,
  removeProjectFromList,
  revealProjectInScope,
  toggleCollapsedProject,
  toggleScopeProject,
} from '../src/renderer/lib/sidebarPreferences.js';
import { buildProjectSidebar, draftPreviewText, normalizeScopeProjectIds } from '../src/renderer/lib/projectSidebar.js';
import { formatCreatedAge, formatWorkingDuration } from '../src/renderer/lib/format.js';

test('sidebar width clamps and defaults safely', () => {
  assert.equal(clampSidebarWidth(150), 200);
  assert.equal(clampSidebarWidth('280'), 280);
  assert.equal(clampSidebarWidth(999), 320);
  assert.equal(clampSidebarWidth('nope'), 236);
  assert.equal(clampSidebarWidth(undefined), DEFAULT_SIDEBAR_WIDTH);
  assert.equal(parseSidebarWidth(null), 236);
  assert.equal(parseSidebarWidth('250.4'), 250);
  assert.equal(parseSidebarOpen(null), true);
  assert.equal(parseSidebarOpen('true'), true);
  assert.equal(parseSidebarOpen('false'), false);
  assert.deepEqual(parseStringArray('["a","a",2,"b"]'), ['a', 'b']);
  assert.deepEqual(parseStringArray('bad'), []);
  assert.deepEqual(parseStringArray('{"a":1}'), []);
});

test('scope and collapse helpers toggle and reveal predictably', () => {
  assert.deepEqual(toggleScopeProject([], 'a'), ['a']);
  assert.deepEqual(toggleScopeProject(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(toggleScopeProject(['a'], 'a'), []);
  assert.deepEqual(revealProjectInScope(['a'], 'b'), []);
  assert.deepEqual(revealProjectInScope(['a', 'b'], 'b'), ['a', 'b']);
  assert.deepEqual(revealProjectInScope([], 'b'), []);
  assert.deepEqual(toggleCollapsedProject(['a'], 'a'), []);
  assert.deepEqual(toggleCollapsedProject([], 'a'), ['a']);
  assert.deepEqual(removeProjectFromList(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(removeProjectFromList(null, 'a'), []);
});

test('normalizeScopeProjectIds keeps valid active ids and treats all-invalid as all projects', () => {
  const projects = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(normalizeScopeProjectIds(projects, []), []);
  assert.deepEqual(normalizeScopeProjectIds(projects, ['b', 'missing', 'b', 'a']), ['b', 'a']);
  assert.deepEqual(normalizeScopeProjectIds(projects, ['missing']), []);
  assert.deepEqual(normalizeScopeProjectIds(projects, null), []);
});

test('buildProjectSidebar groups chats and drafts, sorts by creation, filters scope, and marks current', () => {
  const projects = [
    { id: 'p1', title: 'Alpha', created: 100, updated: 100 },
    { id: 'p2', title: 'Beta', created: 200, updated: 200 },
  ];
  const history = [
    { id: 'c1', projectId: 'p1', title: 'One', created: 300, updated: 300 },
    { id: 'c2', projectId: 'p2', title: 'Two', created: 150, updated: 150 },
    { id: 'c3', projectId: 'p1', title: 'Three', created: 50, updated: 50 },
  ];
  const drafts = [{ id: 'd2', projectId: 'p2', updated: 400 }];
  const model = buildProjectSidebar({
    projects,
    history,
    drafts,
    scopeProjectIds: [],
    collapsedProjectIds: [],
    currentId: 'c1',
  });
  assert.equal(model.totalProjects, 2);
  assert.deepEqual(model.scopeProjectIds, []);
  assert.deepEqual(
    model.projects.map((entry) => entry.project.id),
    ['p2', 'p1'],
  );
  const alpha = model.projects[1];
  assert.equal(alpha.expanded, true);
  assert.equal(alpha.draft, null);
  assert.deepEqual(
    alpha.chats.map((entry) => [entry.id, entry.isCurrent]),
    [
      ['c1', true],
      ['c3', false],
    ],
  );
  const beta = model.projects[0];
  assert.equal(beta.draft, null);
  assert.deepEqual(
    beta.chats.map((entry) => entry.id),
    ['c2'],
  );

  const scoped = buildProjectSidebar({
    projects,
    history,
    drafts,
    scopeProjectIds: ['p1'],
    collapsedProjectIds: ['p1'],
    currentId: 'c1',
  });
  assert.deepEqual(scoped.scopeProjectIds, ['p1']);
  assert.deepEqual(
    scoped.projects.map((entry) => entry.project.id),
    ['p1'],
  );
  assert.equal(scoped.projects[0].expanded, false);

  const invalidScope = buildProjectSidebar({
    projects,
    history,
    drafts,
    scopeProjectIds: ['missing'],
    collapsedProjectIds: [],
    currentId: null,
  });
  assert.deepEqual(invalidScope.scopeProjectIds, []);
  assert.equal(invalidScope.projects.length, 2);
});

test('buildProjectSidebar hides drafts for projects with idle or working sessions and keeps them for empty projects', () => {
  const model = buildProjectSidebar({
    projects: [
      { id: 'idle', title: 'Idle', created: 100, updated: 100 },
      { id: 'working', title: 'Working', created: 200, updated: 100 },
      { id: 'empty', title: 'Empty', created: 300, updated: 100 },
    ],
    history: [
      { id: 'c1', projectId: 'idle', title: 'Idle chat', updated: 200, busy: false },
      { id: 'c2', projectId: 'working', title: 'Working chat', updated: 300, busy: true, workingSince: 250 },
    ],
    drafts: [
      { id: 'd-idle', projectId: 'idle', updated: 400 },
      { id: 'd-working', projectId: 'working', updated: 500 },
      { id: 'd-empty', projectId: 'empty', updated: 600 },
    ],
    currentId: 'd-empty',
  });
  const byId = new Map(model.projects.map((entry) => [entry.project.id, entry]));
  assert.equal(byId.get('idle').draft, null);
  assert.equal(byId.get('working').draft, null);
  assert.equal(byId.get('empty').draft.id, 'd-empty');
  assert.deepEqual(
    model.projects.map((entry) => entry.project.id),
    ['empty', 'working', 'idle'],
  );
});

test('buildProjectSidebar breaks creation ties by id', () => {
  const model = buildProjectSidebar({
    projects: [
      { id: 'b', title: 'Beta', created: 100, updated: 100 },
      { id: 'a', title: 'Alpha', created: 100, updated: 100 },
    ],
    history: [],
    drafts: [],
  });
  assert.deepEqual(
    model.projects.map((entry) => entry.project.id),
    ['a', 'b'],
  );
});

test('buildProjectSidebar keeps chats and projects in stable creation order when activity changes', () => {
  const projects = [
    { id: 'p-old', title: 'Old', created: 100, updated: 100 },
    { id: 'p-new', title: 'New', created: 200, updated: 200 },
  ];
  const history = [
    { id: 'c-old', projectId: 'p-old', title: 'Old chat', created: 100, updated: 100, busy: true, workingSince: 120 },
    { id: 'c-new', projectId: 'p-old', title: 'New chat', created: 200, updated: 200, busy: false },
  ];
  const before = buildProjectSidebar({ projects, history });
  assert.deepEqual(
    before.projects.map((entry) => entry.project.id),
    ['p-new', 'p-old'],
  );
  assert.deepEqual(
    before.projects.find((entry) => entry.project.id === 'p-old').chats.map((chat) => chat.id),
    ['c-new', 'c-old'],
  );
  assert.equal(Object.hasOwn(before.projects[0], 'activityAt'), false);

  const after = buildProjectSidebar({
    projects: projects.map((project) => (project.id === 'p-old' ? { ...project, updated: 9999 } : project)),
    history: history.map((chat) =>
      chat.id === 'c-old'
        ? { ...chat, updated: 9999, busy: false, workingSince: null, title: 'Renamed' }
        : chat,
    ),
  });
  assert.deepEqual(
    after.projects.map((entry) => entry.project.id),
    ['p-new', 'p-old'],
  );
  assert.deepEqual(
    after.projects.find((entry) => entry.project.id === 'p-old').chats.map((chat) => chat.id),
    ['c-new', 'c-old'],
  );
});

test('parseChatOrder sanitizes saved per-project chat order maps', () => {
  assert.deepEqual(parseChatOrder('bad'), {});
  assert.deepEqual(parseChatOrder(null), {});
  assert.deepEqual(parseChatOrder('[]'), {});
  assert.deepEqual(parseChatOrder('{"p1":["a","a",2,"b"],"p2":"bad","p3":[]}'), {
    p1: ['a', 'b'],
  });
  assert.deepEqual(parseChatOrder({ p1: ['x', 'y'] }), { p1: ['x', 'y'] });
});

test('buildProjectSidebar applies saved project and chat order with new items first', () => {
  const projects = [
    { id: 'p1', title: 'One', created: 100, updated: 100 },
    { id: 'p2', title: 'Two', created: 200, updated: 200 },
    { id: 'p3', title: 'Three', created: 300, updated: 300 },
  ];
  const history = [
    { id: 'c1', projectId: 'p1', title: 'One', created: 300, updated: 300 },
    { id: 'c2', projectId: 'p1', title: 'Two', created: 200, updated: 200 },
    { id: 'c3', projectId: 'p1', title: 'Three', created: 100, updated: 100 },
    { id: 'new', projectId: 'p1', title: 'New', created: 400, updated: 400 },
    { id: 'other', projectId: 'p2', title: 'Other', created: 150, updated: 150 },
  ];
  const drafts = [{ id: 'd1', projectId: 'p1', updated: 50 }];
  const model = buildProjectSidebar({
    projects,
    history,
    drafts,
    projectOrder: ['p1', 'p3', 'missing'],
    chatOrder: { p1: ['c3', 'c1', 'c2', 'missing'] },
    currentId: 'c1',
  });
  assert.deepEqual(model.allProjectIds, ['p2', 'p1', 'p3']);
  assert.deepEqual(
    model.projects.map((entry) => entry.project.id),
    ['p2', 'p1', 'p3'],
  );
  const p1 = model.projects.find((entry) => entry.project.id === 'p1');
  assert.equal(p1.draft, null);
  assert.deepEqual(
    p1.chats.map((chat) => [chat.id, chat.isCurrent]),
    [
      ['new', false],
      ['c3', false],
      ['c1', true],
      ['c2', false],
    ],
  );
  const p2 = model.projects.find((entry) => entry.project.id === 'p2');
  assert.deepEqual(
    p2.chats.map((chat) => chat.id),
    ['other'],
  );

  const scoped = buildProjectSidebar({
    projects,
    history,
    drafts,
    projectOrder: ['p1', 'p3'],
    chatOrder: { p1: ['c3', 'c1', 'c2'] },
    scopeProjectIds: ['p3', 'p1'],
  });
  assert.deepEqual(scoped.allProjectIds, ['p2', 'p1', 'p3']);
  assert.deepEqual(
    scoped.projects.map((entry) => entry.project.id),
    ['p1', 'p3'],
  );
});

test('formatWorkingDuration formats compact working durations', () => {
  assert.equal(formatWorkingDuration(0), '0s');
  assert.equal(formatWorkingDuration(-5000), '0s');
  assert.equal(formatWorkingDuration(Number.NaN), '0s');
  assert.equal(formatWorkingDuration(42_000), '42s');
  assert.equal(formatWorkingDuration(5 * 60_000), '5m');
  assert.equal(formatWorkingDuration(90 * 60_000), '1h 30m');
});

test('formatCreatedAge shows relative age and date for old chats', () => {
  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  assert.equal(formatCreatedAge(now - 10_000, now), 'just now');
  assert.equal(formatCreatedAge(now - 5 * 60_000, now), '5m ago');
  assert.equal(formatCreatedAge(now - 2 * 3600_000, now), '2h ago');
  assert.equal(formatCreatedAge(now - 3 * 86400_000, now), '3d ago');
  assert.equal(formatCreatedAge('not-a-date', now), '');
  assert.notEqual(formatCreatedAge(now - 30 * 86400_000, now), formatCreatedAge(now - 3 * 86400_000, now));
});

test('buildProjectSidebar preserves working and created metadata for thread rows', () => {
  const model = buildProjectSidebar({
    projects: [{ id: 'p1', title: 'Alpha', updated: 100 }],
    history: [
      {
        id: 'c1',
        projectId: 'p1',
        title: 'Working chat',
        created: 50,
        updated: 400,
        busy: true,
        workingSince: 300,
      },
    ],
  });
  const [chat] = model.projects[0].chats;
  assert.equal(chat.created, 50);
  assert.equal(chat.busy, true);
  assert.equal(chat.workingSince, 300);
});

test('draftPreviewText prefers live current draft, then cached draft, then attachment/New chat fallback', () => {
  const draft = { id: 'd1', projectId: 'p1' };
  assert.equal(
    draftPreviewText(draft, {
      currentId: 'd1',
      currentDraft: { text: '  line one\nline two ', attachments: [] },
      cachedDrafts: new Map([['d1', { text: 'cached', attachments: [] }]]),
    }),
    'line one',
  );
  assert.equal(
    draftPreviewText(draft, {
      currentId: 'other',
      currentDraft: { text: 'live', attachments: [] },
      cachedDrafts: new Map([['d1', { text: 'cached line', attachments: [] }]]),
    }),
    'cached line',
  );
  assert.equal(
    draftPreviewText(draft, {
      currentId: 'other',
      cachedDrafts: new Map([['d1', { text: '', attachments: [{ name: 'a.txt' }] }]]),
    }),
    '1 attachment',
  );
  assert.equal(
    draftPreviewText(draft, {
      currentId: 'other',
      cachedDrafts: new Map([['d1', { text: ' ', attachments: [{ name: 'a' }, { name: 'b' }] }]]),
    }),
    '2 attachments',
  );
  assert.equal(draftPreviewText(draft, { currentId: 'other', cachedDrafts: new Map() }), 'New chat');
  assert.equal(draftPreviewText(null), 'New chat');
});
