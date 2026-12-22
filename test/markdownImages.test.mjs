import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localMarkdownImagePath, prepareMarkdown } from '../src/renderer/lib/markdownImages.js';

test('localMarkdownImagePath classifies local filesystem paths and skips URLs', () => {
  assert.equal(localMarkdownImagePath('/work/shot.png'), '/work/shot.png');
  assert.equal(localMarkdownImagePath('shots/a%20b.png?raw=1#top'), 'shots/a b.png');
  assert.equal(localMarkdownImagePath('</work/my shot.png>'), '/work/my shot.png');
  assert.equal(localMarkdownImagePath('C:/work/shot.png'), 'C:/work/shot.png');
  assert.equal(localMarkdownImagePath('C:\\work\\shot.png'), 'C:\\work\\shot.png');
  assert.equal(localMarkdownImagePath('./chart.webp'), './chart.webp');

  for (const url of [
    'https://example.com/a.png',
    'http://example.com/a.png',
    '//cdn.example/a.png',
    'data:image/png;base64,AAAA',
    'file:///work/a.png',
    'mailto:a@b.com',
    '#frag',
    'javascript:alert(1)',
    '',
    '   ',
    null,
  ]) {
    assert.equal(localMarkdownImagePath(url), null);
  }
});

test('prepareMarkdown replaces local Markdown images with indexed placeholders', () => {
  const { html, images } = prepareMarkdown('![Chart](/work/chart.png)');
  assert.deepEqual(images, [{ index: 0, path: '/work/chart.png', alt: 'Chart' }]);
  assert.match(html, /<img[^>]*data-local-image="0"/);
  const tag = html.match(/<img[^>]*data-local-image="0"[^>]*>/)?.[0] ?? '';
  assert.doesNotMatch(tag, /\ssrc=/);
});

test('prepareMarkdown collects paths in order and leaves remote and data images direct', () => {
  const markdown = [
    '![Shot](</work/my shot.png>)',
    '![Rel](shots/a%20b.png)',
    '![Remote](https://example.com/a.png)',
    '![Data](data:image/png;base64,AAAA)',
  ].join('\n\n');
  const { html, images } = prepareMarkdown(markdown);
  assert.deepEqual(images, [
    { index: 0, path: '/work/my shot.png', alt: 'Shot' },
    { index: 1, path: 'shots/a b.png', alt: 'Rel' },
  ]);
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="Remote">/);
  assert.match(html, /<img src="data:image\/png;base64,AAAA" alt="Data">/);
});

test('prepareMarkdown escapes local image alt text', () => {
  const { html, images } = prepareMarkdown('![<b>"x"&](/work/a.png)');
  assert.deepEqual(images, [{ index: 0, path: '/work/a.png', alt: '<b>"x"&' }]);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /alt="&lt;b&gt;&quot;x&quot;&amp;"/);
});

test('prepareMarkdown does not collect raw HTML image tags', () => {
  const { html, images } = prepareMarkdown('<img src="/etc/passwd">\n\n![Local](/work/a.png)');
  assert.deepEqual(images, [{ index: 0, path: '/work/a.png', alt: 'Local' }]);
  assert.match(html, /<img src="\/etc\/passwd">/);
});
