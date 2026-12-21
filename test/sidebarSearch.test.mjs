import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { searchChats } from '../src/engine/chat/search.mjs';

const projects = [
  { id: 'p1', title: 'Sidebar Work', updated: 1 },
  { id: 'p2', title: 'Voice Notes', updated: 1 },
];
const records = [
  {
    id: 'c1',
    projectId: 'p1',
    title: 'Fix header spacing',
    created: 10,
    updated: 30,
    turns: [
      {
        id: 't1',
        text: 'Please add a search bar to the sidebar',
        items: [
          {
            kind: 'text',
            text: 'The search bar is now above the chat list. '.repeat(8),
          },
          { kind: 'reasoning', text: 'reasoningonly should stay hidden' },
          { kind: 'tool', text: 'toolonly should stay hidden' },
          { kind: 'steer', text: 'Also search steer followups' },
        ],
      },
    ],
  },
  {
    id: 'c2',
    projectId: 'p2',
    title: 'Wire microphone',
    created: 15,
    updated: 50,
    turns: [{ id: 't2', text: 'voice capture notes', items: [{ kind: 'text', text: 'Done' }] }],
  },
  {
    id: 'c3',
    projectId: 'p1',
    title: 'Search bar cleanup',
    created: 20,
    updated: 20,
    turns: [],
  },
  {
    id: 'c4',
    projectId: 'p1',
    title: 'Search bar research',
    created: 25,
    updated: 40,
    turns: [],
  },
];

test('searchChats ranks title matches before project and content matches', () => {
  const results = searchChats({ records, projects }, { query: 'search bar' });
  assert.deepEqual(
    results.map((entry) => entry.chatId),
    ['c4', 'c3', 'c1'],
  );
  assert.deepEqual(
    results.map((entry) => entry.matchType),
    ['title', 'title', 'content'],
  );
  assert.match(results[2].snippet, /search bar/i);
});

test('searchChats matches project names and returns plain metadata', () => {
  const results = searchChats({ records, projects }, { query: 'sidebar' });
  const match = results.find((entry) => entry.chatId === 'c1');
  assert.ok(match);
  assert.equal(match.matchType, 'project');
  assert.equal(match.projectId, 'p1');
  assert.equal(match.projectTitle, 'Sidebar Work');
  assert.equal(match.title, 'Fix header spacing');
  assert.equal(match.created, 10);
  assert.equal(match.updated, 30);
  assert.equal(match.snippet, null);
});

test('searchChats searches content bodies with collapsed bounded snippets', () => {
  const steer = searchChats({ records, projects }, { query: 'steer followups' });
  assert.equal(steer.length, 1);
  assert.equal(steer[0].chatId, 'c1');
  assert.equal(steer[0].matchType, 'content');

  const results = searchChats({ records, projects }, { query: 'search bar' });
  const content = results.find((entry) => entry.chatId === 'c1');
  assert.ok(content.snippet.length <= 122);
  assert.ok(!content.snippet.includes('\n'));
  assert.ok(!content.snippet.includes('  '));
  assert.ok(content.snippet.endsWith('…'));
});

test('searchChats ignores excluded item kinds, blank queries, and missing projects', () => {
  assert.deepEqual(searchChats({ records, projects }, { query: 'reasoningonly' }), []);
  assert.deepEqual(searchChats({ records, projects }, { query: 'toolonly' }), []);
  assert.deepEqual(searchChats({ records, projects }, { query: '   ' }), []);
  assert.deepEqual(searchChats({ records, projects }, { query: null }), []);
  const orphaned = searchChats(
    { records: [{ id: 'c9', projectId: 'missing', title: 'Orphan', turns: [] }], projects },
    { query: 'orphan' },
  );
  assert.deepEqual(orphaned, []);
});

test('searchChats applies project scope', () => {
  assert.deepEqual(searchChats({ records, projects }, { query: 'search bar', projectIds: ['p2'] }), []);
  const scoped = searchChats({ records, projects }, { query: 'search bar', projectIds: ['p1'] });
  assert.deepEqual(
    scoped.map((entry) => entry.chatId),
    ['c4', 'c3', 'c1'],
  );
  assert.deepEqual(searchChats({ records, projects }, { query: 'search bar', projectIds: ['missing'] }), []);
});

test('searchChats caps results and sorts ties by updated then title', () => {
  const many = Array.from({ length: 60 }, (_, index) => ({
    id: `chat-${String(index).padStart(2, '0')}`,
    projectId: 'p1',
    title: `Alpha ${index}`,
    created: index,
    updated: index,
    turns: [],
  }));
  const results = searchChats({ records: many, projects }, { query: 'alpha' });
  assert.equal(results.length, 50);
  assert.equal(results[0].chatId, 'chat-59');
  for (let index = 1; index < results.length; index += 1) {
    assert.ok(results[index - 1].updated >= results[index].updated);
  }
});

test('Chat searchChats delegates with loaded records and projects', () => {
  const chat = Object.create(Chat.prototype);
  chat.records = records;
  chat.projects = projects;
  assert.deepEqual(
    chat.searchChats({ query: 'search bar' }).map((entry) => entry.chatId),
    ['c4', 'c3', 'c1'],
  );
});

import {
  parseSearchHistory,
  rememberSearchQuery,
  resolveSearchResults,
  moveSearchHighlight,
} from '../src/renderer/lib/sidebarSearch.js';

test('parseSearchHistory validates, trims, dedupes, and caps history', () => {
  assert.deepEqual(parseSearchHistory('["  foo  ","foo","","bar",null,"baz"]'), ['foo', 'bar', 'baz']);
  assert.deepEqual(parseSearchHistory([' a ', 'b', 'a']), ['a', 'b']);
  assert.deepEqual(parseSearchHistory('bad json'), []);
  assert.deepEqual(parseSearchHistory('{"a":1}'), []);
  assert.equal(parseSearchHistory(JSON.stringify(Array.from({ length: 10 }, (_, i) => `q${i}`))).length, 8);
});

test('rememberSearchQuery moves a query to the front and ignores blanks', () => {
  assert.deepEqual(rememberSearchQuery(['a', 'b'], '  b  '), ['b', 'a']);
  assert.deepEqual(rememberSearchQuery(['a', 'b'], '   '), ['a', 'b']);
  assert.deepEqual(rememberSearchQuery(null, 'x'), ['x']);
  assert.equal(
    rememberSearchQuery(
      Array.from({ length: 8 }, (_, i) => `q${i}`),
      'new',
    ).length,
    8,
  );
});

test('resolveSearchResults joins live chats and projects and drops missing chats', () => {
  const sidebarProjects = [
    {
      project: { id: 'p1', title: 'Sidebar Work' },
      chats: [
        { id: 'c1', title: 'Fix header', isCurrent: true },
        { id: 'c2', title: 'Other' },
      ],
    },
  ];
  const rows = resolveSearchResults(
    [
      { chatId: 'c1', projectId: 'p1', matchType: 'content', snippet: 'search bar' },
      { chatId: 'gone', projectId: 'p1', matchType: 'title', snippet: null },
    ],
    sidebarProjects,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chat, sidebarProjects[0].chats[0]);
  assert.equal(rows[0].project, sidebarProjects[0].project);
  assert.equal(rows[0].matchType, 'content');
  assert.equal(rows[0].snippet, 'search bar');
});

test('moveSearchHighlight wraps and starts from the end on ArrowUp when unset', () => {
  assert.equal(moveSearchHighlight(0, 1, 0), -1);
  assert.equal(moveSearchHighlight(-1, 1, 3), 0);
  assert.equal(moveSearchHighlight(-1, -1, 3), 2);
  assert.equal(moveSearchHighlight(0, -1, 3), 2);
  assert.equal(moveSearchHighlight(2, 1, 3), 0);
  assert.equal(moveSearchHighlight(0, 1, 3), 1);
});
