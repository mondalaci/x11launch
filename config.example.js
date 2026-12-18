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

  // The chats project is an opencode project under
  // ~/.local/share/opencode-projects. Naming the project explicitly makes the
  // shortcut land where it says, instead of wherever the app last remembered.
  // %p is the tagged project, or the fourth argument's directory when the
  // input carries no project tag.
  const PROJECTS = `${homedir()}/.local/share/opencode-projects`;
  const CHATS = `${PROJECTS}/chats`;

  // Studio is the desktop client, and it listens for handoffs on a fixed
  // loopback port. `%i` is a JSON file the launcher writes for this act: the
  // project, the prompt and every picture pasted into it, anchored between the
  // words they were placed between. A model tag rides along as `model`, with
  // its effort as `model.variant`; without a model tag Studio uses its own
  // default model (an effort tag then carries that default model's identity).
  // The text-only `?directory=&query=` form still works, but the body is what
  // carries images and the model.
  const handoff = (params = '') =>
    `curl -fsS -o /dev/null -m 5 -X POST -H "content-type: application/json" --data-binary "@%i" "http://127.0.0.1:45998/handoff${params}"`;

  // Ctrl+Enter: hand over the same prompt as Enter, but ask Studio to stay
  // where it is — the window that had focus keeps it, and so does the
  // conversation it is showing. The new chat starts in the background.
  shortcut('Control+Return', handoff('?background=1'), 'studio', CHATS);
  shortcut('Alt+A', open('https://www.aliexpress.com/wholesale?SearchText=%s'), 'aliexpress');
  shortcut('Alt+G', open('https://www.google.com/search?q=%s'), 'google');
  shortcut('Alt+I', open('https://www.google.com/search?tbm=isch&q=%s'), 'images');
  shortcut('Alt+R', open('https://www.reddit.com/search/?q=%s'), 'reddit');
  shortcut('Alt+W', open('https://en.wikipedia.org/wiki/Special:Search?search=%s'), 'wikipedia');
  shortcut('Alt+Y', open('https://www.youtube.com/results?search_query=%s'), 'youtube');

  // Plain Enter: start a conversation in the tagged project (or the chats
  // project when there is no tag) in the running Studio window, which comes
  // forward to show it.
  submit(handoff(), 'studio', CHATS);

  // Ctrl+P / Ctrl+N step backward / forward through the launcher's query
  // history, replacing the input field with the remembered query. The launcher
  // binds them itself, so these two calls only spell out the defaults; pass a
  // different accelerator to rebind, e.g. historyPrev('Alt+K').
  historyPrev('Control+P');
  historyNext('Control+N');
};
