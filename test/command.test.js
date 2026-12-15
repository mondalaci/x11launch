'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { expandCommand, urlEncode } = require('../src/command');

test('URL-encodes %s like Python quote(safe="")', () => {
  assert.equal(urlEncode('hello world'), 'hello%20world');
  assert.equal(urlEncode("a&b=c/d?e!f'g(h)i*j"), 'a%26b%3Dc%2Fd%3Fe%21f%27g%28h%29i%2Aj');
  assert.equal(urlEncode('https://example.com'), 'https%3A%2F%2Fexample.com');
  assert.equal(urlEncode('-_.~'), '-_.~');
});

test('substitutes every %s occurrence', () => {
  assert.equal(
    expandCommand('xdg-open "https://x/?q=%s&r=%s"', { query: 'a b' }),
    'xdg-open "https://x/?q=a%20b&r=a%20b"',
  );
});

test('substitutes %w with the pre-launcher window id', () => {
  assert.equal(
    expandCommand('WID=%w; xdotool windowactivate "$WID"', { preLauncherWid: '1234' }),
    'WID=1234; xdotool windowactivate "$WID"',
  );
  assert.equal(expandCommand('WID=%w', {}), 'WID=');
});

test('substitutes every %p with the URL-encoded project directory', () => {
  assert.equal(
    expandCommand('a?dir=%p&b=%p', { project: '/home/laci/projects/uhk' }),
    'a?dir=%2Fhome%2Flaci%2Fprojects%2Fuhk&b=%2Fhome%2Flaci%2Fprojects%2Fuhk',
  );
  assert.equal(expandCommand('a?dir=%p', {}), 'a?dir=');
});

test('substitutes every %m with the URL-encoded model identity', () => {
  assert.equal(
    expandCommand('a?model=%m&b=%m', { model: 'openrouter/deepseek/deepseek-v4.1-flash' }),
    'a?model=openrouter%2Fdeepseek%2Fdeepseek-v4.1-flash&b=openrouter%2Fdeepseek%2Fdeepseek-v4.1-flash',
  );
  // No model tag: the placeholder expands to nothing, as %p does.
  assert.equal(expandCommand('a?model=%m', {}), 'a?model=');
});

test('substitutes %i with the handoff payload path', () => {
  assert.equal(
    expandCommand('curl --data-binary "@%i" http://x/handoff', {
      handoffFile: '/run/user/1000/x11launch-handoff/handoff-1.json',
    }),
    'curl --data-binary "@/run/user/1000/x11launch-handoff/handoff-1.json" http://x/handoff',
  );
  assert.equal(expandCommand('curl @%i', {}), 'curl @');
});

test('leaves commands without placeholders untouched', () => {
  assert.equal(expandCommand('xdotool key ctrl+l', { query: 'ignored' }), 'xdotool key ctrl+l');
});
