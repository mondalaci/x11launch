# x11launch

Minimal Electron launcher: a small query window, an optional tray entry, and a global **Ctrl+Space** hotkey to raise it. Geared toward an **X11** stack; on Wayland the global hotkey may be unavailable.

## Requirements

- **Node.js** 20+
- **Electron** (installed as a dependency; `npm install` fetches it)
- An **X11** session for the global hotkey
- **`xdotool`** for `%w` (the pre-launcher window id) and focus restoration in the default config
- **`xdg-open`** for the default config's shortcuts

## Install

Repository: [github.com/mondalaci/x11launch](https://github.com/mondalaci/x11launch).

From the repository root:

```bash
npm install
npm start
```

To get an `x11launch` command, link the package:

```bash
npm link
```

or install it globally with `npm install -g .`.

The login session starts it (`~/bin/init-session`), because the hotkey only
lives as long as the process:

```bash
~/projects/x11launch/bin/x11launch.js &
```

It comes up in the tray with no window — `--show` is the flag that opens the
launcher at startup, and nothing passes it there. The session's log for it is
`~/.local/state/x11launch.log`.

## Usage

- **Ctrl+Space** (global): show the launcher and focus the query field (X11). It comes up above an always-on-top overlay (vocab and the like) instead of under it. While the launcher is focused it hides it again.
- **Tab**: open the tag picker. Type to filter opencode projects, use **Up/Down** to choose one, **Enter** or **Tab** to tag it, and **Escape** to close the picker. Type **`model:`** in the picker's search field to search the models starred in the Studio instead — the prefix is the switch, and **`project:`** names the project list explicitly. Type **`effort:`** for the model's effort levels (the Studio's variants): effort is model-specific, so it offers the tagged model's levels, or the Studio's default/pinned model's levels when no model is tagged. A project tag, a model tag and an effort tag compose: they all can sit at the left of the input, so Enter targets that project on that model at that effort. Each tag has its own **×**, and the keys beside it do the same: **Backspace** removes the tag on the caret's left, **Delete** the tag on its right, so the tags come off one at a time from either end. They stay at the front of the input — words typed ahead of them are kept behind them.
- **Escape**: hide the launcher (when the tag picker is open, it closes the picker instead).
- **Enter**: if the loaded config defines **`submit(…)`** (or **`shortcut("Return", …)`**), that command runs; with no user config, the bundled default supplies **`submit`**. A project tag replaces **`%p`**, so Enter targets the tagged opencode project instead of the default chat project; a model tag travels in the handoff payload and replaces **`%m`** in a command, and an effort tag travels in the handoff payload as the model's `variant` (carrying the tagged model, or the Studio default model when no model is tagged). Otherwise Enter clears the field and hides the launcher.
- **Shift+Enter**: newline in the query (multi-line input).
- **Pictures in the query**: an image can sit between the words, at the caret, as a picture on its own line — nothing is written beside it. **Ctrl+V** pastes an image from the clipboard, dropping one onto the launcher works, **Ctrl+I** opens a file dialog, and **Ctrl+Shift+I** picks from Google Photos (the broker the Studio hosts, loopback 4174). A picture's **×** removes it, or select it and press Backspace. It stands for a token in the query; **`%s`** carries the text without those tokens, and **`%i`** carries the whole prompt, pictures anchored between its words.
- **Hold Alt or Ctrl**: a click-through hint bar appears along the bottom edge of the screen, one pill per shortcut with its accelerator as a keycap and its short destination beside it; release the modifier to hide it. The launcher's own keys sit in the top group — **Ctrl+P** prev query, **Ctrl+N** next query, **Tab** project / model / effort, **Ctrl+I** file, **Ctrl+Shift+I** google photos — and the config's shortcuts in the group below, with a hairline between them. The destination comes from the third argument of **`shortcut(accelerator, command, dest)`** / **`submit(command, dest)`**, or is derived from the first URL in the command when omitted. A config binding on a launcher key replaces its pill, since it takes the key first.

The project picker reads the projects opencode knows about from its local database (`$XDG_DATA_HOME/opencode/opencode.db`, usually `~/.local/share/opencode/opencode.db`), collapsing duplicate rows and leaving out archived projects. A project you renamed in opencode is listed under that title — the folder name would not tell a container project such as `uhk/electronics` apart — and the folder name is the fallback. If that database is unavailable it falls back to the directories under `~/.local/share/opencode-projects`.

The model list is the one the Studio publishes: the models starred in its picker, each under its catalogue name and with its own effort levels (variants), read from the Studio's loopback endpoint (`GET /models` on `45998`, the port the handoff uses too). The list is asked for each time the picker opens, so starring a model in the Studio is enough for the next Tab to offer it; the row the Studio would use with no tag is marked **default**. Effort options are model-specific: the `effort:` picker offers the tagged model's levels, or the default model's levels when no model is tagged, and changing or clearing the model drops an effort the new model does not offer. With the Studio not running there are no models to offer, and a handoff without a model tag leaves the Studio on its own default model. Set **`X11LAUNCH_STUDIO_PORT`** when the endpoint is not on the usual port.

If the global hotkey cannot be registered (display conflict or Wayland), a message is printed to stderr and you can still open the app from the tray or by running `x11launch` again.

## Configuration (shortcuts)

**Official config:** `~/.config/x11launch/config.js`, or the path in **`X11LAUNCH_CONFIG`**. If that file exists, it is loaded as the whole config (nothing is merged).

If there is no official config file, x11launch loads the bundled **`config.example.js`**. Copy it to `~/.config/x11launch/config.js` when you want to customize.

A config is a CommonJS module exporting a function that receives the registration helpers:

```js
module.exports = ({ shortcut, submit, historyPrev, historyNext }) => {
  shortcut('Alt+G', 'xdg-open "https://www.google.com/search?q=%s"', 'google');
  // %p is the tagged opencode project; the fourth argument is its default.
  submit('echo %p %s', 'project', '/path/to/chats');
  historyPrev('Control+P');
  historyNext('Control+N');
};
```

Accelerators use **Electron's format** (`Control+Return`, `Alt+G`, `Control+Space`), not GTK's `<Control>g` strings. The optional **`dest`** is the short label shown in the hint bar; when omitted it is derived from the first URL in the command. The optional fourth argument of **`shortcut(accelerator, command, dest, project)`** and **`submit(command, dest, project)`** is the opencode project directory **`%p`** expands to when the input has no project tag. An explicit **`shortcut('Return', …)`** overrides **`submit(…)`** if both are present.

Two of the launcher's keys are bound whether or not the config mentions them, so history works out of the box; calling these helpers only moves them (and an explicit `shortcut(...)` for the same accelerator wins):

- **`historyPrev(accelerator = 'Control+P', dest = 'prev query')`** — replace the input field with the previous query in history.
- **`historyNext(accelerator = 'Control+N', dest = 'next query')`** — replace the input field with the next query in history (eventually restoring whatever you were typing before you started navigating).

The launcher remembers every query that was sent through a shell binding (e.g. via `submit(…)` or a `shortcut(…)`), deduping consecutive duplicates. History is in-memory only and is cleared when the app exits. **Reload config** in the tray menu re-reads the config file without restarting.

If **`command`** contains **`%s`**, each is replaced with the query **URL-encoded**. **`%p`** is replaced with the selected project's directory, or the binding's default project when there is no tag, also **URL-encoded**. **`%m`** is replaced with the tagged model as **`providerID/id`**, **URL-encoded**, and with nothing when no model is tagged. **`%w`** is replaced with the X11 window id that had focus **before** the launcher was shown (so you can **`xdotool windowactivate`** back to it; **`$(xdotool getactivewindow)`** inside the command would see the launcher instead). **`%i`** is the path of the JSON handoff file the launcher writes for this act — `{directory, text, files:[{mime, name, dataUrl, mention}], model?}` — with each picture's `mention` pointing at the token in `text` that stands for it, and `model` present as `{providerID, id, variant?}` when a model or an effort is tagged (`variant` only with an effort, and the default model's identity carried when only the effort is tagged); a command can post it with `curl --data-binary "@%i"`. The file is written 0600 under `$XDG_RUNTIME_DIR/x11launch-handoff/` and replaced on the next handoff. Without placeholders, the command runs unchanged.

Example bindings that hand the prompt (pictures included) to the Studio desktop app. Enter brings the Studio window forward; Ctrl+Enter asks for the same handoff with `?background=1`, so the window stays where it is and whatever had focus keeps it. The studio starts the conversation without moving off what it shows, so the new chat waits in its sidebar:

```js
const handoff = (params = '') =>
  `curl -fsS -o /dev/null -m 5 -X POST -H "content-type: application/json" --data-binary "@%i" "http://127.0.0.1:45998/handoff${params}"`;

submit(handoff(), 'studio', '/path/to/chats');
shortcut('Control+Return', handoff('?background=1'), 'studio', '/path/to/chats');
```

Example (see `config.example.js`):

```js
shortcut('Alt+G', 'xdg-open "https://www.google.com/search?q=%s"');
```

Put **`%s`** only where URL-encoding the typed text is right (usually inside `http://…?…=%s`). A bare **`xdg-open %s`** with a full pasted URL will break, because **`https://`** becomes percent-encoded. The bundled **`submit`** example shows a safe pattern.

### Migrating a Python config

The 0.1 implementation read `config.py`. Recreate it as `config.js` in the same style: replace `def open(url): return f'...'` with an arrow function, drop the type hints, and translate accelerators (`<Control>p` → `Control+P`, `<Alt>g` → `Alt+G`). The helper names and arguments are unchanged.

## Debugging

Set **`X11LAUNCH_DEBUG=1`** to enable debug logging on stderr.

For development: **`electron . --show`** opens the launcher at startup, **`--no-hotkey`** skips the global grab, and **`--no-singleton`** skips the pid lock. The lock normally replaces a still-running prior instance, so a restart can spawn the replacement before the old child has exited.

## Tests

```bash
npm test
```

## License

MIT
