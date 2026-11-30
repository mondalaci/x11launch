'use strict';

// Default config, used only when ~/.config/x11launch/config.js (or the file in
// X11LAUNCH_CONFIG) does not exist. Copy it there to customize.
//
// Accelerators use Electron's format: Control+Return, Alt+G, Control+Space.
// The third argument to shortcut()/submit() is a short destination label shown
// in the screen-bottom hint bar while Alt or Ctrl is held; omit it to derive
// the host from the command's first URL. The fourth argument is the default
// opencode project directory %p expands to when no project tag is selected.

const { homedir } = require('node:os');

module.exports = ({ shortcut, submit, historyPrev, historyNext }) => {
  // Open a URL in the user's default browser via xdg-open. Use %s in url for
  // the launcher query (URL-encoded). xdg-open does not accept `--`; rely on
  // URLs starting with http(s):// so they are never mistaken for an option.
  const open = (url) => `xdg-open "${url}"`;

  // The chat is an opencode project. Naming the project explicitly makes the
  // shortcut land where it says, instead of wherever the chat app last
  // remembered; `?project=` scopes one visit without moving that memory.
  // %p is the tagged project, or the fourth argument's directory when the
  // input carries no project tag.
  const PROJECTS = `${homedir()}/.local/share/opencode-projects`;
  const CHATS = `${PROJECTS}/chats`;
  const CHAT = open(`http://chat.localhost?project=%p&query=%s&submit=1`);

  // %w = X11 window that had focus before the launcher opened.
  // Ctrl+Enter: send to the chat, then restore focus to the pre-launcher window
  // (so the new browser tab opens in the background instead of stealing focus).
  shortcut(
    'Control+Return',
    'WID=%w; ' + CHAT + ' & sleep 0.2; xdotool windowactivate "$WID"',
    'chat',
    CHATS,
  );
  shortcut('Alt+A', open('https://www.aliexpress.com/wholesale?SearchText=%s'), 'aliexpress');
  shortcut('Alt+G', open('https://www.google.com/search?q=%s'), 'google');
  shortcut('Alt+I', open('https://www.google.com/search?tbm=isch&q=%s'), 'images');
  shortcut('Alt+R', open('https://www.reddit.com/search/?q=%s'), 'reddit');
  shortcut('Alt+W', open('https://en.wikipedia.org/wiki/Special:Search?search=%s'), 'wikipedia');
  shortcut('Alt+Y', open('https://www.youtube.com/results?search_query=%s'), 'youtube');

  // Plain Enter: send to the chat (the chat app auto-submits the query on load),
  // or to the project tagged with Tab.
  submit(CHAT, 'chat', CHATS);

  // Ctrl+P / Ctrl+N step backward / forward through the launcher's query
  // history, replacing the input field with the remembered query (use a
  // different accelerator string here to rebind, e.g. historyPrev('Alt+K')).
  historyPrev('Control+P');
  historyNext('Control+N');
};
