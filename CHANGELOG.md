# Changelog

## 0.1.3

- Accept DSH 0.3.0-rc.1: widen `engines.dsh` so the bundle loads on the 0.3 line.


All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.1.2

Mobile support.

### Added

- Narrow screens (under 768px) collapse the host list to a 44px rail that shows
  each host's first character. Rotating the device follows the new width; a
  manual toggle wins over that.
- A collapsible key bar for touch devices: `^V`, arrows, `Tab`, `^C`, `^L`,
  `Esc`. It collapses to a slim handle when the soft keyboard opens, so it no
  longer sits under iOS's input assistant bar; tap the handle to use it.
- Long-press selects text in the terminal, and the system copy menu works.
  The terminal no longer blocks it.

### Fixed

- Soft keyboard input did nothing: the hidden input only listened for
  `compositionend`, so ordinary keystrokes from the on-screen keyboard were
  dropped. It now listens for `input` too, with a composing guard for IME.
- Tapping a key bar button raised the keyboard and dropped it again in a flash.
  Buttons called `focus()` unconditionally; they now only restore focus when
  the input already holds it.
- A single tap on `^C` sent the key twice: `touchstart` and `click` were both
  bound. They are now mutually exclusive, with a short debounce as backup.
- Shrinking the terminal (keyboard, collapsing the host list) pushed rows into
  scrollback, but growing it never brought them back — the lower half of the
  screen went blank and the prompt looked cut off. `#fitScreen` now handles both
  directions.
- The row count had a 5-row floor, so a short viewport rendered more rows than
  fit, producing a long scrollbar and a band of empty space. Rows now follow the
  container exactly.
- Auto-scroll stopped working after the first output: `scrollToBottom()` changes
  `scrollTop`, which fires `scroll`, which was read as the user scrolling up.
  Programmatic scrolls are now flagged and ignored.
- Sidebar header and tab bar had different heights, so their bottom borders sat
  a few pixels apart and the divider looked broken. Both are 36px now.
- The vertical divider is drawn by `main` so it runs the full height, including
  the key bar row.
- Sessions survive leaving the plugin page: the connection and terminal model
  live outside the React tree, and the open tab list is preserved.
- Idle disconnect counts keystrokes only. Server output and status changes used
  to refresh the timer, so an SSH keepalive kept a forgotten session alive.
- SSH keepalive every 15 seconds, so idle connections survive NAT timeouts.

### Known issues

- **On iOS, the terminal can end up with a band of empty space between itself
  and the keyboard** after the keyboard is shown and hidden repeatedly. It does
  not reproduce on desktop. `visualViewport.height` appears not to update
  reliably in that sequence; the panel height is derived from it. Tried and
  rejected: `position: fixed` (breaks the flex height chain, terminal shrinks to
  the top), `min-height: 100%` on the pre element (makes it worse), a `100dvh`
  cap (does not track the keyboard on iOS).
- The `^V` button relies on `navigator.clipboard.readText()`, which some iOS
  versions resolve with an empty string. Use the system keyboard's paste.

## 0.1.1

### Changed

- The terminal background now follows the DSH theme: light theme gets a light
  surface with dark text, dark theme keeps the dark surface. A dark terminal on
  a white page was harsh to look at during the day. Each scheme has its own
  16-colour palette, because the bright ANSI colours are unreadable on white.
- The terminal repaints itself when the theme flips, since cells store resolved
  colours rather than CSS variables.
- Edit and delete buttons now share the framed 30x30 style of the New button;
  they were bare glyphs before, which looked inconsistent and were hard to hit.
- Icons are drawn as SVG instead of `✎`/`✕` glyphs, which render at different
  sizes across fonts and never lined up.

### Added

- Collapsed host list shows the first character of each host name in a fixed
  32x32 tile. The sidebar keeps its 44px width, so collapsing no longer shifts
  the terminal.

### Fixed

- Sessions are kept alive when you leave the plugin page. DSH unmounts the
  `main` slot when you switch sessions, which used to tear down the WebSocket
  and force a fresh password entry on return. The connection and terminal model
  now live outside the React tree; the component only reattaches the DOM.
- The open tab list is preserved across that unmount as well.
- Sessions disconnect after 30 minutes of inactivity (`idleTimeoutMinutes`).
  Only keystrokes count as activity: server output and status changes must not
  refresh the timer, or an SSH keepalive would keep the session alive forever.

## 0.1.0

First release.

### Added

- SSH terminals inside the DSH web UI. Connect to the machine DSH runs on, any
  host on its LAN, or any server reachable over SSH from it.
- Interactive password login. The terminal prints `user@host's password:` and
  takes the password as ordinary keystrokes, so the password never touches disk
  and never appears in configuration.
- Host key verification. The first connection shows the server fingerprint for
  confirmation; afterwards a changed fingerprint blocks the connection instead
  of silently trusting it.
- Multi-tab terminals that stay mounted while hidden, so switching tabs does not
  drop the session or ask for the password again.
- A built-in terminal renderer covering ANSI colours (16/256/24-bit), cursor
  movement, alternate screen, wide characters and key encoding. DSH plugins
  cannot load xterm from the browser module table, so the renderer is part of
  the bundle.
- Incremental rendering: only changed rows are repainted, merged into one frame
  via `requestAnimationFrame`.
- Host list with inline edit and delete, plus a collapse toggle.
- Paths, ports and usernames are validated at the REST boundary; a `password`
  field posted to the host API is discarded rather than stored.

### Known limitations

- Password authentication only; private keys are not supported yet.
- No SFTP file transfer.
- The renderer covers the ANSI subset interactive shells need, not the full
  VT100 specification.
