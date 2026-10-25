# Default config when no ~/.config/x11launch/config.py (or X11LAUNCH_CONFIG) exists.
# Copy to that path to customize. Accelerators: GTK native strings (gtk_accelerator_parse).
#
# The third argument to shortcut()/submit() is a short destination label shown in
# the screen-bottom hint bar while Alt is held (omit it to derive the host from the
# command's first URL).


def open(url: str) -> str:
    """Shell command: open URL in the user's default browser via xdg-open.

    Use %s in url for the launcher query (URL-encoded). xdg-open does not
    accept `--`; rely on URLs starting with http(s):// so they are never
    mistaken for an option.
    """
    return f'xdg-open "{url}"'


# Both chats and the vocabulary tutor are opencode projects. Naming the project
# explicitly makes a shortcut land where it says, instead of wherever the chat
# app last remembered; `?project=` scopes one visit without moving that memory.
PROJECTS = "/home/laci/.local/share/opencode-projects"
CHAT = open(f"http://chat.localhost?project={PROJECTS}/chats&query=%s&submit=1")
VOCAB = open(f"http://chat.localhost?project={PROJECTS}/vocab&query=%s&submit=1")

# %w = X11 window that had focus before the launcher opened.
# Ctrl+Enter: send to the chat, then restore focus to the pre-launcher window
# (so the new browser tab opens in the background instead of stealing focus).
shortcut(
    "<Control>Return",
    'WID=%w; ' + CHAT + ' & sleep 0.2; xdotool windowactivate "$WID"',
    "chat",
)
shortcut("<Alt>a", open("https://www.aliexpress.com/wholesale?SearchText=%s"), "aliexpress")
shortcut("<Alt>g", open("https://www.google.com/search?q=%s"), "google")
shortcut("<Alt>i", open("https://www.google.com/search?tbm=isch&q=%s"), "images")
shortcut("<Alt>r", open("https://www.reddit.com/search/?q=%s"), "reddit")
shortcut("<Alt>t", VOCAB, "vocab")
shortcut("<Alt>w", open("https://en.wikipedia.org/wiki/Special:Search?search=%s"), "wikipedia")
shortcut("<Alt>y", open("https://www.youtube.com/results?search_query=%s"), "youtube")

# Plain Enter: send to the chat (the chat app auto-submits the query on load).
submit(CHAT, "chat")

# Ctrl+P / Ctrl+N step backward / forward through the launcher's query history,
# replacing the input field with the remembered query (use a different accelerator
# string here to rebind, e.g. historyPrev("<Alt>k")).
historyPrev("<Control>p")
historyNext("<Control>n")
