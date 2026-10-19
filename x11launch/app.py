"""
GTK 3 + PyGObject launcher: query field, tray icon, global Ctrl+Space (Keybinder).
"""

from __future__ import annotations

import fcntl
import logging
import os
import signal
import subprocess
import sys
import time
import warnings
from pathlib import Path

import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
gi.require_version("GLib", "2.0")
gi.require_version("Pango", "1.0")

from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk, Pango

from x11launch.config import (
    BUILTIN_HISTORY_NEXT,
    BUILTIN_HISTORY_PREV,
    Binding,
    dispatch_shortcut_command,
    keyboard_event_matches,
    load_shortcuts,
)

try:
    gi.require_version("Keybinder", "3.0")
    from gi.repository import Keybinder

    _HAVE_KEYBINDER = True
except ValueError:
    Keybinder = None
    _HAVE_KEYBINDER = False

APP_ID = "dev.x11launch.Launcher"

_HOTKEY_ACCELS = ("<Control>space", "<Ctrl>space", "<Primary>space")

_TRAY_ICON_FALLBACK = "system-search-symbolic"
_TRAY_SVG = Path(__file__).resolve().parent / "icons" / "scalable" / "apps" / "x11launch-tray.svg"
# HiDPI tray: rasterize large then let the panel scale down (tiny bitmaps look blocky).
_TRAY_PNG_PX = 128
_TRAY_RASTER_REVISION = 1  # bump if raster size / pipeline changes (cache file name)

# Query field typography (points); one-line height is derived from this + margins.
_QUERY_FONT_PT = 16
_QUERY_WINDOW_WIDTH = 720

# Alt-held hint bar (separate click-through window pinned to the bottom of the screen).
_HINTS_MAX_CHARS = 160
# Park the bar here while realized-but-hidden so its first map never flashes on screen.
_HINTS_OFFSCREEN = -10000

# Vertical gap between Shift+Enter paragraphs (tag-based so the last paragraph has no extra bottom pad).
_PARA_GAP_PX = 12

# Gtk lays out paragraph spacing poorly on a totally empty last line; Shift+Enter inserts this then we strip it for submit.
_PARA_EMPTY_PLACEHOLDER = "\u200b"  # zero-width space

# Outer margin around the shell; keep well above box-shadow reach or GTK clips the blur at the window edge.
_CHROME_SHADOW_GUTTER_PX = 64

# Cap on the in-memory query history (entries beyond this are discarded oldest-first).
_HISTORY_MAX = 1000

_WINDOW_CHROME_CSS_DONE = False

# Held for the lifetime of the process; closing this fd releases the singleton flock.
_SINGLETON_LOCK_FD: int | None = None

_log = logging.getLogger("x11launch")


def _ensure_window_chrome_css() -> None:
    global _WINDOW_CHROME_CSS_DONE
    if _WINDOW_CHROME_CSS_DONE:
        return
    css = b"""
    #x11launch-window {
      background-color: transparent;
    }
    .x11launch-gutter {
      background-color: transparent;
    }
    .x11launch-shell {
      border-radius: 10px;
      border: 1px solid alpha(@theme_fg_color, 0.42);
      /* Moderate blur so most of the falloff stays inside the transparent gutter (64px). */
      box-shadow: 0 2px 14px rgba(0, 0, 0, 0.2);
      background-color: @theme_base_color;
      color: @theme_text_color;
      padding: 4px;
    }
    .x11launch-shell textview {
      background-color: transparent;
      color: inherit;
    }
    .x11launch-shell textview.view {
      background-color: transparent;
      border-radius: 7px;
    }
    #x11launch-hints-window {
      background-color: transparent;
    }
    .x11launch-hints-bar {
      border-radius: 10px 10px 0 0;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-bottom: 0;
      background-color: rgba(0, 0, 0, 0.72);
      color: rgba(255, 255, 255, 0.9);
      padding: 8px 16px;
    }
    """
    provider = Gtk.CssProvider()
    provider.load_from_data(css)
    Gtk.StyleContext.add_provider_for_screen(
        Gdk.Screen.get_default(),
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    )
    _WINDOW_CHROME_CSS_DONE = True


def debug_enabled() -> bool:
    return os.environ.get("X11LAUNCH_DEBUG", "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )


def configure_logging() -> None:
    """Call from main(); set X11LAUNCH_DEBUG=1 for stderr traces."""
    if _log.handlers:
        return
    h = logging.StreamHandler(sys.stderr)
    h.setFormatter(
        logging.Formatter(
            fmt="%(asctime)s.%(msecs)03d [x11launch] %(levelname)s %(message)s",
            datefmt="%H:%M:%S",
        )
    )
    _log.addHandler(h)
    _log.propagate = False
    _log.setLevel(logging.DEBUG if debug_enabled() else logging.CRITICAL)


def _xdotool_get_active_window_id() -> str | None:
    """X11 window id (decimal string) for the currently focused window, or None."""
    try:
        r = subprocess.run(
            ["xdotool", "getactivewindow"],
            capture_output=True,
            text=True,
            timeout=1.0,
            check=False,
        )
        if r.returncode == 0:
            w = r.stdout.strip()
            if w.isdigit():
                return w
    except Exception as e:
        _log.debug("xdotool getactivewindow: %s", e)
    return None


def _singleton_lock_path() -> Path:
    """Per-user lockfile path; XDG_RUNTIME_DIR is auto-cleaned on logout."""
    runtime_dir = os.environ.get("XDG_RUNTIME_DIR", "").strip()
    base = Path(runtime_dir) if runtime_dir else Path("/tmp")
    return base / f"x11launch-{os.getuid()}.lock"


def _acquire_singleton_lock_or_takeover(timeout_s: float = 3.0) -> int | None:
    """Hold an exclusive flock for the lifetime of this process; replace any stale prior instance.

    pm2 update can leave the old child running while it spawns a new one (and GApplication's
    D-Bus singleton is a no-op without DBUS_SESSION_BUS_ADDRESS, which pm2 daemons typically
    lack), so we SIGTERM (then SIGKILL) the prior pid recorded in the lockfile and re-try.

    Returns the held fd; the caller must keep the reference alive (kernel releases the lock on
    fd close / process exit). Raises SystemExit if the prior instance cannot be displaced.
    Returns None only if the lockfile location itself is unusable (rare; we then proceed
    without singleton enforcement rather than refusing to start).
    """
    path = _singleton_lock_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(path), os.O_RDWR | os.O_CREAT, 0o600)
    except OSError as e:
        _log.debug("singleton: cannot open %s: %s", path, e)
        return None

    def _try_take() -> bool:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
        os.ftruncate(fd, 0)
        os.write(fd, f"{os.getpid()}\n".encode())
        _log.debug("singleton: acquired %s pid=%d", path, os.getpid())
        return True

    if _try_take():
        return fd

    deadline = time.monotonic() + timeout_s
    sigkill_after = time.monotonic() + max(timeout_s - 1.0, 0.5)
    last_signaled_pid: int = 0
    while time.monotonic() < deadline:
        try:
            os.lseek(fd, 0, os.SEEK_SET)
            data = os.read(fd, 64).decode("utf-8", "ignore").strip()
            old_pid = int(data) if data.isdigit() else 0
        except (OSError, ValueError):
            old_pid = 0

        if old_pid > 0 and old_pid != os.getpid():
            sig = signal.SIGKILL if time.monotonic() >= sigkill_after else signal.SIGTERM
            try:
                os.kill(old_pid, sig)
                if old_pid != last_signaled_pid or sig == signal.SIGKILL:
                    _log.debug(
                        "singleton: sent %s to prior pid=%d",
                        signal.Signals(sig).name,
                        old_pid,
                    )
                    last_signaled_pid = old_pid
            except ProcessLookupError:
                pass
            except PermissionError as e:
                os.close(fd)
                raise SystemExit(
                    f"x11launch: prior instance pid={old_pid} owned by another user; "
                    f"cannot take over ({e})."
                )

        time.sleep(0.15)
        if _try_take():
            return fd

    os.close(fd)
    raise SystemExit(
        "x11launch: timed out waiting for prior instance to release the singleton lock."
    )


def _import_appindicator():
    for name, ver in (("AyatanaAppIndicator3", "0.1"), ("AppIndicator3", "0.1")):
        try:
            gi.require_version(name, ver)
        except ValueError:
            continue
        try:
            return __import__(f"gi.repository.{name}", fromlist=[name])
        except ImportError:
            continue
    return None


def _tray_png_cache_path() -> Path | None:
    """Raster tray SVG to PNG; AppIndicator often ignores theme SVG and set_icon_full(svg)."""
    if not _TRAY_SVG.is_file():
        return None
    cache_home = os.environ.get("XDG_CACHE_HOME", "").strip()
    base = Path(cache_home).expanduser() if cache_home else Path.home() / ".cache"
    out = base / "x11launch" / f"tray-r{_TRAY_RASTER_REVISION}.png"
    try:
        regen = True
        if out.is_file():
            regen = _TRAY_SVG.stat().st_mtime > out.stat().st_mtime
        if regen:
            out.parent.mkdir(parents=True, exist_ok=True)
            pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(
                str(_TRAY_SVG), _TRAY_PNG_PX, _TRAY_PNG_PX, True
            )
            pb.savev(str(out), "png", [], [])
        return out if out.is_file() else None
    except GLib.Error as e:
        _log.debug("tray PNG cache: %s", e)
        return None


def _set_tray_indicator_icon(ind: object) -> None:
    """Load bundled rocket via set_icon_full; theme name lookup is unreliable for SVG."""
    sif = getattr(ind, "set_icon_full", None)
    if not callable(sif):
        return
    for candidate in (_tray_png_cache_path(), _TRAY_SVG if _TRAY_SVG.is_file() else None):
        if candidate is None:
            continue
        path = str(candidate)
        for desc in ("local", ""):
            try:
                sif(path, desc)
                return
            except Exception as e:
                _log.debug("set_icon_full(%r, %r): %s", path, desc, e)


class X11launchApp(Gtk.Application):
    def __init__(self) -> None:
        super().__init__(application_id=APP_ID, flags=Gio.ApplicationFlags.FLAGS_NONE)
        self._window: Gtk.ApplicationWindow | None = None
        self._query_view: Gtk.TextView | None = None
        self._hotkey_accel: str | None = None
        self._indicator = None
        self._appind = None
        self._keybinder_inited = False
        self._keybinder_closure = None
        self._query_buffer_changed_id: int = 0
        self._hints_window: Gtk.Window | None = None
        self._hints_label: Gtk.Label | None = None
        self._shortcuts: list[Binding] = load_shortcuts()
        self._x11_pre_launcher_wid: str | None = None
        # Query history is in-memory only (lost on restart). Cursor points into
        # _history; _history_cursor == len(_history) means "the user's draft slot"
        # (whatever was typed before they started navigating history).
        self._history: list[str] = []
        self._history_cursor: int = 0
        self._history_draft: str = ""
        # Swallow the Ctrl+Space keypress that follows a global hotkey open.
        self._suppress_ctrl_space_hide: bool = False

    def do_startup(self) -> None:
        # PyGObject: chain GObject vfuncs with Class.method(self), not super().
        Gtk.Application.do_startup(self)
        _log.debug(
            "do_startup session_type=%s display=%s",
            os.environ.get("XDG_SESSION_TYPE", ""),
            os.environ.get("DISPLAY", ""),
        )
        self._setup_keybinder()
        self._setup_tray()

    def do_activate(self) -> None:
        _log.debug(
            "do_activate has_window=%s", self._window is not None
        )
        if self._window is None:
            self._build_window()
        else:
            self._present_launcher()

    def _ensure_keybinder_closure(self) -> None:
        """Hold a bound callable on self so PyGObject never drops the Keybinder callback."""
        if self._keybinder_closure is not None:
            return

        def on_hotkey(keystring: str, app: X11launchApp) -> None:
            _log.debug(
                "Keybinder callback fired keystring=%r app_id=%s",
                keystring,
                id(app),
            )
            if app._window is not None and app._window.get_visible():
                GLib.idle_add(app._hide_launcher_idle)
            else:
                app._suppress_ctrl_space_hide = True
                GLib.idle_add(app._present_launcher_from_hotkey_idle)

        self._keybinder_closure = on_hotkey

    def _setup_keybinder(self) -> None:
        if not _HAVE_KEYBINDER:
            print(
                "x11launch: Keybinder GIR missing; install gir1.2-keybinder-3.0 "
                "(global Ctrl+Space disabled).",
                file=sys.stderr,
            )
            return
        if not self._keybinder_inited:
            Keybinder.init()
            self._keybinder_inited = True
            _log.debug("Keybinder.init() done")
            if hasattr(Keybinder, "set_use_cooked_accelerators"):
                Keybinder.set_use_cooked_accelerators(True)
                _log.debug("Keybinder.set_use_cooked_accelerators(True)")
            if hasattr(Keybinder, "supported"):
                _log.debug("Keybinder.supported() -> %s", Keybinder.supported())
        self._ensure_keybinder_closure()
        self._bind_global_hotkey()

    def _unbind_all_hotkeys(self) -> None:
        if not _HAVE_KEYBINDER:
            return
        _log.debug("unbind all hotkey strings")
        for accel in _HOTKEY_ACCELS:
            try:
                Keybinder.unbind(accel)
            except Exception as e:
                _log.debug("Keybinder.unbind(%r) raised: %s", accel, e)
        self._hotkey_accel = None

    def _bind_global_hotkey(self) -> None:
        if not _HAVE_KEYBINDER or self._keybinder_closure is None:
            _log.debug(
                "_bind_global_hotkey skip have_keybinder=%s closure=%s",
                _HAVE_KEYBINDER,
                self._keybinder_closure is not None,
            )
            return
        self._unbind_all_hotkeys()
        for accel in _HOTKEY_ACCELS:
            ok = Keybinder.bind(accel, self._keybinder_closure, self)
            _log.debug("Keybinder.bind(%r, ...) -> %s", accel, ok)
            if ok:
                self._hotkey_accel = accel
                break
        if not self._hotkey_accel:
            print(
                "x11launch: could not bind Ctrl+Space (X11 only; conflict or Wayland).",
                file=sys.stderr,
            )
        else:
            _log.debug("active hotkey accel=%r", self._hotkey_accel)

    def _present_launcher_from_hotkey_idle(self) -> bool:
        _log.debug("_present_launcher_from_hotkey_idle (from GLib idle)")
        self._present_launcher(from_hotkey=True)
        return GLib.SOURCE_REMOVE

    def _hide_launcher_idle(self) -> bool:
        _log.debug("_hide_launcher_idle (from GLib idle)")
        self._hide_launcher()
        return GLib.SOURCE_REMOVE

    def _focus_query_view_idle(self) -> bool:
        if self._window and self._window.get_visible() and self._query_view:
            self._query_view.grab_focus()
        GLib.timeout_add(250, self._clear_suppress_ctrl_space_idle)
        return GLib.SOURCE_REMOVE

    def _clear_suppress_ctrl_space_idle(self) -> bool:
        self._suppress_ctrl_space_hide = False
        return GLib.SOURCE_REMOVE

    def _finalize_launcher_present_idle(self) -> bool:
        win = self._window
        if win is None or not win.get_visible():
            return GLib.SOURCE_REMOVE
        alloc = win.get_allocation()
        if not win.get_mapped() or alloc.width <= 1 or alloc.height <= 1:
            # GTK discards resize()/move() on an unmapped window and get_size() still
            # reports the pre-hide size, so resetting here would size the frame against
            # the wrong height and leave the window off centre. Retry until it is mapped.
            GLib.timeout_add(10, self._finalize_launcher_present_idle)
            return GLib.SOURCE_REMOVE
        self._reset_launcher_geometry()
        self._center_window_on_screen()
        return GLib.SOURCE_REMOVE

    def _present_launcher(self, *, from_hotkey: bool = False) -> None:
        if not self._window or not self._query_view:
            _log.debug("_present_launcher bail: no window/query view")
            return
        vis_before = self._window.get_visible()
        _log.debug("_present_launcher visible_before=%s", vis_before)
        # Before we raise the launcher, record who had focus (not the launcher),
        # and reset history navigation so a fresh open starts at the draft slot.
        if not vis_before:
            self._x11_pre_launcher_wid = _xdotool_get_active_window_id()
            _log.debug("_present_launcher captured pre-launcher X11 wid=%s", self._x11_pre_launcher_wid)
            self._reset_history_navigation()
            self._set_hints_visible(False)
            if self._window.get_realized():
                self._reset_launcher_geometry()
        self._window.show_all()
        self._window.present()
        if not vis_before:
            GLib.idle_add(self._finalize_launcher_present_idle)
        gdk_win = self._window.get_window()
        if gdk_win is not None:
            gdk_win.raise_()
            gdk_win.focus(Gdk.CURRENT_TIME)
        if from_hotkey:
            # Defer focus so the hotkey keypress is not delivered to the query field.
            GLib.timeout_add(150, self._focus_query_view_idle)
        else:
            self._query_view.grab_focus()
        _log.debug(
            "_present_launcher after present visible=%s grab_widget=%s",
            self._window.get_visible(),
            Gtk.grab_get_current(),
        )

    def _hide_launcher(self) -> None:
        """Release any Gtk grab so Keybinder keeps receiving Ctrl+Space after hide."""
        if not self._window:
            _log.debug("_hide_launcher bail: no window")
            return
        current = Gtk.grab_get_current()
        _log.debug(
            "_hide_launcher grab_get_current=%s window_visible=%s",
            current,
            self._window.get_visible(),
        )
        if current is not None and current.is_ancestor(self._window):
            _log.debug("_hide_launcher Gtk.grab_remove(%s)", current)
            Gtk.grab_remove(current)
        self._set_hints_visible(False)
        self._window.hide()
        _log.debug("_hide_launcher after hide visible=%s", self._window.get_visible())
        # Do not call Keybinder unbind/bind here. Cycling bind on every hide breaks the
        # X grab on many setups (second Ctrl+Space never reaches our callback).

    def _reload_config(self) -> None:
        try:
            self._shortcuts = load_shortcuts()
        except Exception as e:
            _log.debug("reload config failed: %s", e)
            print(f"x11launch: reload config failed: {e}", file=sys.stderr)
            return
        _log.debug("reload config: %d shortcuts", len(self._shortcuts))
        self._refresh_hints()

    def _setup_tray(self) -> None:
        self._appind = _import_appindicator()
        if self._appind is None:
            print(
                "x11launch: no Ayatana/AppIndicator GIR; tray disabled. "
                "Install gir1.2-ayatanaappindicator3-0.1 (GNOME may need an AppIndicator extension).",
                file=sys.stderr,
            )
            return
        Mod = self._appind
        menu = Gtk.Menu()
        open_item = Gtk.MenuItem.new_with_label("Open x11launch")
        open_item.connect("activate", lambda *_: self._present_launcher())
        menu.append(open_item)
        reload_item = Gtk.MenuItem.new_with_label("Reload config")
        reload_item.connect("activate", lambda *_: self._reload_config())
        menu.append(reload_item)
        quit_item = Gtk.MenuItem.new_with_label("Quit")
        quit_item.connect("activate", lambda *_: self.quit())
        menu.append(quit_item)
        menu.show_all()

        cat_enum = getattr(Mod, "IndicatorCategory", None) or getattr(
            Mod, "AppIndicatorCategory", None
        )
        status_enum = getattr(Mod, "IndicatorStatus", None) or getattr(
            Mod, "AppIndicatorStatus", None
        )
        if cat_enum is None or status_enum is None:
            print("x11launch: AppIndicator enums missing; tray disabled.", file=sys.stderr)
            return
        cat = cat_enum.APPLICATION_STATUS
        ind = Mod.Indicator.new("x11launch", _TRAY_ICON_FALLBACK, cat)
        _set_tray_indicator_icon(ind)
        ind.set_status(status_enum.ACTIVE)
        ind.set_title("x11launch")
        ind.set_menu(menu)
        self._indicator = ind

    def _build_window(self) -> None:
        _ensure_window_chrome_css()
        win = Gtk.ApplicationWindow(application=self)
        win.set_name("x11launch-window")
        win.set_title("x11launch")
        # Height follows query widget; keep initial request compact (one line).
        win.set_default_size(_QUERY_WINDOW_WIDTH, 52)
        win.set_resizable(True)
        win.set_decorated(False)
        win.set_skip_taskbar_hint(True)
        win.set_position(Gtk.WindowPosition.CENTER_ALWAYS)
        screen = Gdk.Screen.get_default()
        rgba = screen.get_rgba_visual() if screen is not None else None
        if rgba is not None:
            win.set_visual(rgba)
            win.set_app_paintable(True)

        margin = 16
        tv = Gtk.TextView()
        tv.override_font(Pango.FontDescription.from_string(f"Sans {_QUERY_FONT_PT}"))
        tv.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        tv.set_left_margin(margin)
        tv.set_right_margin(margin)
        tv.set_top_margin(margin)
        tv.set_bottom_margin(margin)
        # Paragraph spacing via tag (see _sync_paragraph_gap_tag), not pixels_below_lines — that
        # adds empty space after the last paragraph too.
        tv.set_pixels_inside_wrap(0)
        tv.set_pixels_above_lines(0)
        tv.set_pixels_below_lines(0)
        tv.set_accepts_tab(False)
        tv.add_events(Gdk.EventMask.KEY_RELEASE_MASK)
        tv.connect("key-press-event", self._on_query_key_press)
        tv.connect("key-release-event", self._on_query_key_release)
        tv.connect("focus-out-event", self._on_query_focus_out)
        tv.connect("size-allocate", self._on_query_size_allocate)
        buf = tv.get_buffer()
        buf.create_tag("para_gap_above", pixels_above_lines=_PARA_GAP_PX)
        buf.create_tag("para_gap_trail", pixels_below_lines=_PARA_GAP_PX)
        self._query_buffer_changed_id = buf.connect("changed", self._on_query_buffer_changed)

        # Gutter keeps CSS box-shadow from touching the window clip rect.
        gutter = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        gutter.get_style_context().add_class("x11launch-gutter")
        gutter.set_margin_top(_CHROME_SHADOW_GUTTER_PX)
        gutter.set_margin_bottom(_CHROME_SHADOW_GUTTER_PX)
        gutter.set_margin_start(_CHROME_SHADOW_GUTTER_PX)
        gutter.set_margin_end(_CHROME_SHADOW_GUTTER_PX)

        shell = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        shell.get_style_context().add_class("x11launch-shell")
        shell.set_hexpand(True)
        shell.set_halign(Gtk.Align.FILL)
        tv.set_hexpand(True)
        shell.pack_start(tv, False, False, 0)
        gutter.pack_start(shell, False, False, 0)
        win.add(gutter)

        win.connect("delete-event", self._on_window_delete)

        self._build_hints_window()

        self._window = win
        self._query_view = tv
        win.hide()
        _log.debug("_build_window done")

    def _on_window_delete(self, _w: Gtk.Widget, _e: Gdk.Event) -> bool:
        _log.debug("delete-event on window")
        self._hide_launcher()
        return True

    def _build_hints_window(self) -> None:
        """Separate always-on-top, non-focusable, click-through bar pinned to the screen bottom.

        Kept apart from the launcher window so showing the shortcuts never resizes or
        re-centers the query input while Alt is held.
        """
        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.set_name("x11launch-hints-window")
        win.set_title("x11launch hints")
        win.set_decorated(False)
        win.set_resizable(False)
        win.set_skip_taskbar_hint(True)
        win.set_skip_pager_hint(True)
        win.set_accept_focus(False)
        win.set_can_focus(False)
        win.set_keep_above(True)
        win.set_type_hint(Gdk.WindowTypeHint.NOTIFICATION)
        win.set_position(Gtk.WindowPosition.NONE)
        screen = Gdk.Screen.get_default()
        rgba = screen.get_rgba_visual() if screen is not None else None
        if rgba is not None:
            win.set_visual(rgba)
            win.set_app_paintable(True)

        bar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        bar.get_style_context().add_class("x11launch-hints-bar")
        label = Gtk.Label()
        label.set_line_wrap(True)
        label.set_justify(Gtk.Justification.LEFT)
        label.set_xalign(0.0)
        label.set_max_width_chars(_HINTS_MAX_CHARS)
        bar.pack_start(label, True, True, 0)
        win.add(bar)

        win.connect("realize", self._on_hints_window_realized)
        self._hints_window = win
        self._hints_label = label
        self._refresh_hints()
        # Map once (offscreen, see the realize handler) so the real size is known and the
        # click-through input shape is installed, then keep it hidden until Alt is held.
        win.show_all()
        win.hide()

    def _on_hints_window_realized(self, win: Gtk.Window) -> None:
        gdk_win = win.get_window()
        if gdk_win is None:
            return
        try:
            # Unmanaged so the WM never repositions it and the exact bottom edge sticks.
            gdk_win.set_override_redirect(True)
            # Empty input region: every click passes through to whatever is beneath the bar.
            gdk_win.input_shape_combine_region(cairo.Region(), 0, 0)
        except Exception as e:
            _log.debug("hints window realize setup failed: %s", e)
        win.move(_HINTS_OFFSCREEN, _HINTS_OFFSCREEN)

    def _refresh_hints(self) -> None:
        """Rebuild the bar text from the loaded bindings (accelerator + destination)."""
        lbl = self._hints_label
        if lbl is None:
            return
        parts: list[str] = []
        for b in self._shortcuts:
            label = Gtk.accelerator_get_label(b.keyval, b.mods)
            dest = b.dest.strip()
            parts.append(f"{label} {dest}" if dest else label)
        lbl.set_text("   \u00b7   ".join(parts))
        _log.debug("hints refreshed: %d entries", len(parts))

    def _set_hints_visible(self, visible: bool) -> None:
        win = self._hints_window
        if win is None or visible == win.get_visible():
            return
        _log.debug("hints bar visible -> %s", visible)
        if visible:
            # show() rather than present() so focus never leaves the query field. It must be
            # mapped before moving: GTK discards a move() issued while the window is unmapped
            # and remaps at the last mapped position (which is parked offscreen), so the bar
            # would first appear offscreen.
            win.show()
            self._position_hints_window()
            gdk_win = win.get_window()
            if gdk_win is not None:
                gdk_win.raise_()
        else:
            win.hide()

    def _position_hints_window(self) -> None:
        win = self._hints_window
        if win is None:
            return
        display = Gdk.Display.get_default()
        if display is None:
            return
        monitor = None
        seat = display.get_default_seat()
        if seat is not None:
            pointer = seat.get_pointer()
            if pointer is not None:
                # Gdk.Device.get_position() -> (screen, x, y)
                _screen, px, py = pointer.get_position()
                monitor = display.get_monitor_at_point(px, py)
        if monitor is None:
            monitor = display.get_primary_monitor()
        if monitor is None:
            return
        geom = monitor.get_geometry()
        _min_w, pref_w = win.get_preferred_width()
        _min_h, pref_h = win.get_preferred_height()
        alloc_w, alloc_h = win.get_size()
        w = pref_w if pref_w > 1 else alloc_w
        h = pref_h if pref_h > 1 else alloc_h
        x = geom.x + max(0, (geom.width - w) // 2)
        y = geom.y + geom.height - h
        win.move(x, y)
        _log.debug("hints bar placed x=%d y=%d w=%d h=%d", x, y, w, h)

    def _on_query_key_release(self, _tv: Gtk.TextView, event: Gdk.EventKey) -> bool:
        if event.keyval in (Gdk.KEY_Alt_L, Gdk.KEY_Alt_R):
            self._set_hints_visible(False)
        return False

    def _on_query_focus_out(self, _tv: Gtk.TextView, _event: Gdk.EventFocus) -> bool:
        self._set_hints_visible(False)
        return False

    def _query_buffer_text(self) -> str:
        if not self._query_view:
            return ""
        buf = self._query_view.get_buffer()
        start, end = buf.get_bounds()
        return buf.get_text(start, end, True).replace(_PARA_EMPTY_PLACEHOLDER, "")

    def _sync_query_view_height(self) -> None:
        """One line by default; grow to full wrapped height (window expands, no scrollbar)."""
        tv = self._query_view
        if tv is None or not tv.get_realized():
            return
        buf = tv.get_buffer()
        _y, line_h = tv.get_line_yrange(buf.get_start_iter())
        if line_h <= 0:
            line_h = max(22, round(_QUERY_FONT_PT * 1.45))
        floor_h = line_h + tv.get_top_margin() + tv.get_bottom_margin()
        start, end = buf.get_bounds()
        text = buf.get_text(start, end, False)
        if not text:
            content_h = floor_h
        else:
            w = tv.get_allocated_width()
            if w < 2:
                return
            _min_h, nat_h = tv.get_preferred_height_for_width(w)
            if "\n" in text:
                content_h = max(floor_h, nat_h)
            else:
                # Single logical line: expand only when word-wrap needs more than one display line.
                content_h = nat_h if nat_h > floor_h else floor_h
        _wr, cur_h = tv.get_size_request()
        if cur_h != content_h:
            tv.set_size_request(-1, content_h)

    def _reset_launcher_geometry(self) -> None:
        """Resize the query field and window frame to match the current buffer."""
        self._sync_query_view_height()
        win = self._window
        if win is None:
            return
        _min_w, nat_w = win.get_preferred_width()
        _min_h, nat_h = win.get_preferred_height()
        width = max(_QUERY_WINDOW_WIDTH, nat_w)
        if width > 0 and nat_h > 0:
            win.resize(width, nat_h)

    def _center_window_on_screen(self) -> None:
        """Vertically and horizontally center the launcher on the monitor under the pointer."""
        win = self._window
        if win is None:
            return
        display = Gdk.Display.get_default()
        if display is None:
            return
        monitor = None
        seat = display.get_default_seat()
        if seat is not None:
            pointer = seat.get_pointer()
            if pointer is not None:
                # Gdk.Device.get_position() -> (screen, x, y)
                _screen, px, py = pointer.get_position()
                monitor = display.get_monitor_at_point(px, py)
        if monitor is None:
            monitor = display.get_primary_monitor()
        if monitor is None:
            return
        geom = monitor.get_geometry()
        win_w, win_h = win.get_size()
        if win_w <= 1 or win_h <= 1:
            alloc = win.get_allocation()
            win_w, win_h = alloc.width, alloc.height
        if win_w <= 1 or win_h <= 1:
            _min_w, win_w = win.get_preferred_width()
            _min_h, win_h = win.get_preferred_height()
        if win_w <= 1 or win_h <= 1:
            win_w, win_h = win.get_default_size()
        x = geom.x + max(0, (geom.width - win_w) // 2)
        y = geom.y + max(0, (geom.height - win_h) // 2)
        win.move(x, y)

    def _sync_paragraph_gap_tag(self) -> None:
        """Gap between paragraphs: above_lines on text after each \\n; for an empty last line, below_lines on the char before the final \\n."""
        tv = self._query_view
        if tv is None or not self._query_buffer_changed_id:
            return
        buf = tv.get_buffer()
        bid = self._query_buffer_changed_id
        buf.handler_block(bid)
        try:
            start = buf.get_start_iter()
            end = buf.get_end_iter()
            buf.remove_tag_by_name("para_gap_above", start, end)
            buf.remove_tag_by_name("para_gap_trail", start, end)
            search = buf.get_start_iter()
            limit = buf.get_end_iter()
            while True:
                r = search.forward_search("\n", Gtk.TextSearchFlags.TEXT_ONLY, limit)
                if r is None:
                    break
                ms, me = r
                ps = me.copy()
                if ps.compare(end) < 0:
                    pe = ps.copy()
                    pe.forward_to_line_end()
                    buf.apply_tag_by_name("para_gap_above", ps, pe)
                search = me.copy()

            whole = buf.get_text(start, end, False)
            if whole.endswith("\n"):
                last_nl = end.copy()
                last_nl.backward_char()
                before = last_nl.copy()
                if before.backward_char():
                    buf.apply_tag_by_name("para_gap_trail", before, last_nl)
                else:
                    buf.apply_tag_by_name("para_gap_trail", last_nl, end)
        finally:
            buf.handler_unblock(bid)
        if tv.get_realized():
            tv.queue_resize()

    def _on_query_buffer_changed(self, _buf: Gtk.TextBuffer) -> None:
        self._sync_paragraph_gap_tag()
        GLib.idle_add(self._sync_query_height_idle)

    def _sync_query_height_idle(self) -> bool:
        self._sync_query_view_height()
        return GLib.SOURCE_REMOVE

    def _on_query_size_allocate(self, _tv: Gtk.TextView, _allocation: Gdk.Rectangle) -> None:
        self._sync_query_view_height()

    def _on_query_key_press(self, _tv: Gtk.TextView, event: Gdk.EventKey) -> bool:
        _log.debug(
            "query key-press keyval=%s state=%#x",
            event.keyval,
            event.state,
        )
        if event.keyval in (Gdk.KEY_Alt_L, Gdk.KEY_Alt_R):
            self._set_hints_visible(True)
        if event.keyval == Gdk.KEY_Escape:
            _log.debug("query: Escape -> hide")
            self._hide_launcher()
            return True
        for binding in self._shortcuts:
            if keyboard_event_matches(event, binding.keyval, binding.mods):
                _log.debug(
                    "query: user binding -> kind=%s payload=%r",
                    binding.kind,
                    binding.payload,
                )
                self._activate_binding(binding)
                return True
        mods = event.state & Gdk.ModifierType.MODIFIER_MASK
        if mods & Gdk.ModifierType.CONTROL_MASK and event.keyval in (
            Gdk.KEY_space,
            Gdk.KEY_KP_Space,
        ):
            if self._suppress_ctrl_space_hide:
                _log.debug("query: Ctrl+Space suppressed (hotkey echo)")
                self._suppress_ctrl_space_hide = False
                return True
            _log.debug("query: Ctrl+Space -> hide")
            self._hide_launcher()
            return True
        if event.keyval in (
            Gdk.KEY_Return,
            Gdk.KEY_KP_Enter,
            Gdk.KEY_ISO_Enter,
        ):
            if event.state & Gdk.ModifierType.SHIFT_MASK:
                _log.debug("query: Shift+Enter -> newline + layout placeholder")
                buf = self._query_view.get_buffer()
                buf.insert_at_cursor("\n" + _PARA_EMPTY_PLACEHOLDER)
                return True
            _log.debug("query: Enter -> submit")
            self._submit_query()
            return True
        return False

    def _activate_binding(self, binding: Binding) -> None:
        if not self._query_view:
            return
        if binding.kind == "builtin":
            if binding.payload == BUILTIN_HISTORY_PREV:
                self._history_prev()
            elif binding.payload == BUILTIN_HISTORY_NEXT:
                self._history_next()
            else:
                _log.debug("unknown builtin action %r", binding.payload)
            return
        # Shell command: capture history, dispatch, clear, hide.
        query = self._query_buffer_text()
        self._record_history(query)
        dispatch_shortcut_command(
            binding.payload,
            query,
            pre_launcher_x11_wid=self._x11_pre_launcher_wid,
        )
        self._query_view.get_buffer().set_text("")
        self._reset_launcher_geometry()
        self._reset_history_navigation()
        self._hide_launcher()

    def _record_history(self, text: str) -> None:
        if not text.strip():
            return
        if self._history and self._history[-1] == text:
            return
        self._history.append(text)
        if len(self._history) > _HISTORY_MAX:
            del self._history[: len(self._history) - _HISTORY_MAX]

    def _reset_history_navigation(self) -> None:
        self._history_cursor = len(self._history)
        self._history_draft = ""

    def _replace_buffer(self, text: str) -> None:
        """Replace the query buffer wholesale and place the cursor at the end."""
        if not self._query_view:
            return
        buf = self._query_view.get_buffer()
        buf.set_text(text)
        buf.place_cursor(buf.get_end_iter())

    def _history_prev(self) -> None:
        if not self._history:
            return
        # Stepping back from the draft slot: snapshot the user's in-progress text.
        if self._history_cursor >= len(self._history):
            self._history_draft = self._query_buffer_text()
        if self._history_cursor > 0:
            self._history_cursor -= 1
        self._replace_buffer(self._history[self._history_cursor])

    def _history_next(self) -> None:
        if not self._history:
            return
        if self._history_cursor >= len(self._history):
            return
        self._history_cursor += 1
        if self._history_cursor >= len(self._history):
            self._replace_buffer(self._history_draft)
        else:
            self._replace_buffer(self._history[self._history_cursor])

    def _submit_query(self) -> None:
        if not self._query_view:
            return
        _log.debug(
            "query: Enter submit fallback (define submit(...) or shortcut(\"Return\", ...) in config)"
        )
        self._query_view.get_buffer().set_text("")
        self._reset_launcher_geometry()
        self._hide_launcher()

    def do_shutdown(self) -> None:
        _log.debug("do_shutdown")
        self._unbind_all_hotkeys()
        Gtk.Application.do_shutdown(self)


def main(argv: list[str] | None = None) -> int:
    global _SINGLETON_LOCK_FD
    configure_logging()
    if debug_enabled():
        _log.debug(
            "debug on (X11LAUNCH_DEBUG=1) pid=%s argv=%s",
            os.getpid(),
            argv if argv is not None else sys.argv,
        )
    warnings.filterwarnings("ignore", category=DeprecationWarning, module="gi")
    _SINGLETON_LOCK_FD = _acquire_singleton_lock_or_takeover()
    if argv is None:
        argv = sys.argv
    app = X11launchApp()
    return int(app.run(argv))
