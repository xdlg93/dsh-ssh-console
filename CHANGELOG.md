# Changelog

## 0.1.15

Fix terminal connections in DSH Desktop.

### Fixed

- DSH Desktop serves the page from a custom `dsh-app://` origin. The terminal
  WebSocket now uses the Host origin exposed by
  `__DSH_TRANSPORT__.streamBaseUrl` instead of the page origin, so SSH sessions
  attach in Desktop instead of failing with "连接已断开".
- Browser pages keep using the page origin for their WebSocket, and an
  unsupported page origin now produces a clear error.

### Added

- Unit tests for terminal WebSocket URL resolution in browser and Desktop
  carriers.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only and protect backups.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.

## 0.1.14

Lower the supported DSH floor to 0.2.1-rc.1.

### Changed

- `engines.dsh` is now `>=0.2.1-rc.1 <0.5.0-0`, covering DSH 0.2.1-rc.1 and
  every later 0.2.x, 0.3.x and 0.4.x release and prerelease, while excluding
  0.5.0 and its prereleases.
- Audited the client, Host, sidebar, slot and credentials APIs against the
  DSH 0.2.1-rc.1 source; no plugin code change was required.

### Added

- Extended the semver engine test to accept 0.2.1-rc.1 and reject earlier
  prereleases and 0.5.0.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only and protect backups.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.

## 0.1.13

Show the saved key file name when editing a host.

### Fixed

- Editing a saved host now shows its stored key file name instead of always
  falling back to `id_ed25519`.
- Legacy key hosts that recorded the default name recover the suffix from the
  key comment, so the copyable commands use the actual key file.
- New hosts still default to `id_ed25519`.

### Added

- Unit tests for key-name resolution.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only and protect backups.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.

## 0.1.12

A single DSH engine range through 0.4.x.

### Changed

- `engines.dsh` is now `>=0.2.3-alpha.2 <0.5.0-0`, covering every 0.2.3+,
  0.3.x and 0.4.x release and prerelease. 0.5.0 and its prereleases are
  excluded.
- Added a semver test that mirrors DSH's `includePrerelease: true`
  compatibility check.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only and protect backups.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.

## 0.1.11

DSH 0.4 credential record compatibility.

### Fixed

- DSH 0.4 accepts only lowercase letters, digits and hyphens in each segment of
  a credential record name. New host ids now use `h-...`, and legacy `h_...`
  ids are sanitized when building credential keys.
- A host record with an old underscore id can no longer make the credentials
  document fail to load at startup.

### Added

- Regression tests for credential key normalization and host id generation.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only and protect backups.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.

## 0.1.10

Key file name support and clearer SSH failure messages.

### Added

- A per-host **Key file name** field in private-key mode. The copyable key
  commands use it for the private key, public key and `ssh-copy-id` path.
- The `ssh-keygen -C` comment now follows the key name suffix:
  `id_ed25519_prod` becomes `-C "prod"`, while plain `id_ed25519` keeps
  `dsh-ssh-console`.
- The key file name is stored on the host record, so editing the host restores
  the same name after a Host restart.

### Fixed

- A fatal SSH error followed by the Host's `closed` message no longer
  overwrites the error. The terminal now shows the real reason, for example
  `Error: 公钥认证失败，请检查目标机的 authorized_keys`, instead of only
  `Disconnected`.
- The optional new-key command uses the current key file name without an
  automatic `_dsh` suffix.

### Changed

- The key generation hint now says an existing key with the same name is
  skipped, instead of naming `id_ed25519` specifically.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only and protect backups.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.

## 0.1.9

Private key login stored in DSH credentials, with copyable key setup commands.

### Added

- Per-host authentication choice: password or private key. Existing hosts keep
  password auth unchanged.
- Private keys are validated and stored as `dsh-ssh-console/<hostId>` grant
  records in DSH credentials. They are never written to the plugin data
  directory and never returned by the Host API.
- Supported key formats: OpenSSH, RSA/EC PEM, and PuTTY PPK v2. Keys with a
  passphrase, PKCS#8, and PPK v3 are rejected with a conversion hint.
- The host dialog shows the derived public key and SHA256 fingerprint with copy
  buttons, so the key can be added to the target's `authorized_keys`.
- Private-key mode shows copyable bash commands: idempotent key generation, an
  optional `id_ed25519_dsh` key, showing the private key, and adding the public
  key locally or through `ssh-copy-id`.
- Hosts with a saved key show a **Private key saved** hint under the private
  key field.

### Security

- The generated `ssh-copy-id` target is single-quoted and escaped, so a host or
  username containing shell metacharacters cannot inject a second command.
- The private key string is cleared from `SshSession` options after
  authentication and on close.
- The Host API strips `credentialKey` from host responses; only public key
  metadata is returned.

### Changed

- Host records now carry `authType` and optional `keyMeta`; old records without
  `authType` continue to use password auth.
- `SessionManager` reads the private key from DSH credentials before creating
  the SSH session; `ssh2` performs public-key authentication.

### Known issues

- DSH credentials has no per-plugin ACL and stores records unencrypted. Use
  trusted plugins only, protect backups, and prefer a dedicated OS user or
  `DSH_HOME` for sensitive keys. See the security review notes.
- No passphrase, keyboard-interactive/2FA, SFTP, or port forwarding.
- Real iPhone Air Safari keyboard and clipboard behavior still needs a device
  check.

## 0.1.8

Mobile panel fixes for the SSH console.

### Fixed

- Expanding the collapsed left SSH panel no longer crashes the main slot with
  React error #310. `AppearanceButton` is rendered as a component instead of
  being called as a function, so its hooks no longer change the parent's hook
  order when `collapsed` flips.
- Expanding the mobile host list no longer squeezes the terminal from 346px to
  150px and sends a PTY resize. The list is now an absolute overlay with a
  44px flow spacer, so the terminal width stays stable.
- Selecting a host on mobile now collapses the overlay automatically, returning
  the terminal to full width.
- Because the terminal no longer resizes on expand, the remote shell no longer
  redraws its prompt and adds an extra `xdl@host:~/...` line on every expand.

## 0.1.7

Terminal appearance themes, DSH font following, and a thinner scrollbar.

### Added

- Five terminal themes: **Follow DSH**, **Classic**, **Soft**, **Vivid**, and
  **High contrast**. Each has separate light and dark palettes covering the
  default foreground/background, cursor, selection, and all 16 ANSI colors.
- A shared **Appearance** sheet in the left plugin panel and the right SSH tab.
  Selecting a theme previews it immediately, persists it in `localStorage`, and
  applies it to every terminal.
- Terminal font size and font family now follow the DSH terminal settings
  (`--dsh-terminal-font-size`, `--dsh-font-family-terminal`) instead of a
  hardcoded 13px. Changes in DSH settings update live and refit the terminal.

### Changed

- The default theme is **Follow DSH**: background and foreground come from the
  DSH theme tokens; switching DSH light/dark updates the terminal immediately.
- The xterm scrollbar now matches the DSH style: 5px wide, 999px rounded
  slider, themed scrollbar tokens, 1px inset.

### Fixed

- The scrollbar no longer collapses to a 5px-tall track when styling is
  applied; xterm keeps control of the track height.

## 0.1.6

Per-session SSH tabs in the right sidebar and mobile input fixes.

### Added

- Every DSH session now has an **SSH terminals** action in its header and an
  `ssh` tab type in the right sidebar. The tab opens the SSH console for that
  DSH session and coexists with the built-in `bash` terminal.
- Session state is scoped by `(scopeId, hostId)`: the left plugin panel uses
  `root`, the right tab uses `session:<dshSessionId>`. Opening the same host in
  both places creates two independent Host sessions.
- Closing the right SSH tab deletes only that scope's sessions; the left panel
  is unaffected.
- `sessionStorage` format version 2 stores sessions, tabs, and the active tab
  per scope, with a migration path for the old single-scope format.
- A real `PasteSheet` fallback when `navigator.clipboard.readText()` is
  refused: a focused textarea accepts the system paste menu, then sends the
  text to the terminal.

### Changed

- Mobile terminal input now distinguishes tap from drag at the document capture
  phase. A tap toggles the soft keyboard; a drag scrolls and leaves the keyboard
  state unchanged.
- Terminal touch scrolling uses `scrollLines` with a short smooth animation
  instead of jumping a whole line at a time.
- The terminal holder is a `tabindex="-1"` control so the DSH right-sidebar
  focus manager no longer treats a terminal press as a pane press and steals
  focus from the xterm textarea.

### Fixed

- The right SSH tab no longer loses the keyboard when scrolling, and tapping
  the terminal no longer leaves focus on the dockkit pane.
- The left plugin panel no longer relies on programmatic focus to open the
  keyboard; the first tap focuses the terminal inside the user gesture.
- The touch keybar can be dragged horizontally when the keys overflow, without
  firing a key press.

### Known issues

- Real iPhone Air Safari keyboard and clipboard-permission behavior still needs
  a device check. Desktop, 390x844, and 844x390 viewports are covered.

## 0.1.5

xterm.js client and a responsive terminal layout.

### Added

- The client terminal is now xterm.js 6 with the fit addon. Selection,
  bracketed paste, mouse reporting, IME composition, and resize reflow come
  from xterm instead of a hand-written renderer.
- A build pipeline: `src/client/` is bundled by esbuild into the DSH
  `window.__ModuleLoader__.load` format at the repository root. CI rebuilds
  `client.js` and fails if the committed artifact differs.
- The touch keybar moved above the terminal, so the iOS input assistant bar
  cannot cover it. Order is `Tab`, arrows, `^V`, `^C`, `^L`, `Esc`.
- The panel height now follows the DSH slot height and the
  `visualViewport` overlap. The old code overwrote the page height from the
  window viewport and left a gap or overflow on mobile.

### Changed

- `^V` reads the clipboard in the pointer handler and calls `term.paste()`,
  so bracketed paste and multi-line handling stay in xterm. Special keys use
  `term.input()`.
- `README.md` and `docs/DETAIL.md` describe the xterm client and the build
  command.

### Fixed

- The narrow intermediate width during sidebar or orientation changes no
  longer collapses the Host PTY to a handful of columns. Fit is debounced
  and skipped below 160px or 20 columns.

### Known issues

- Real iOS soft-keyboard and clipboard-permission behavior still needs a
  device check. The layout and keybar changes are covered on desktop and in
  a 390x844 viewport, not on iOS hardware.
- The `^V` fallback hint appears when the browser refuses clipboard access.

## 0.1.4

Host-owned SSH sessions and a correctness pass.

### Added

- SSH sessions now live on the Host in a SessionManager. A browser
  WebSocket disconnect only detaches; the SSH connection stays alive for
  `detachGraceMinutes` (default 5). Reattaching replays buffered output or
  sends a headless-xterm snapshot, so a page reload, a backgrounded mobile
  tab, or a switch to another DSH session no longer asks for the password
  again.
- Each session has an attach token. The browser stores it in
  `sessionStorage` and uses it to reattach. Session IDs and tokens are
  unguessable, and the token is compared with `timingSafeEqual`.
- A Host-side headless xterm keeps the authoritative screen and scrollback,
  so snapshots include colour, cursor position, and scrollback.
- Config: `detachGraceMinutes`, `maxSessions`, `scrollback`, `ringMaxBytes`.
- Host-side idle timeout and a concurrent-session cap.
- Changed host keys require an explicit checkbox. The direct
  `POST /known-hosts` trust endpoint was removed, so trust is bound to the
  session that presented the key.
- Session create, attach, detach, trust, and close are logged through the
  DSH logger without password data.

### Changed

- `readyTimeoutMs` default is now 5 minutes (was 60 seconds), so a slow
  password entry does not time out the connection.
- The client is an attach view: it no longer buffers the password or runs
  its own idle timer. The Host decides when a session ends.
- A page reload restores open tabs and reattaches to the same session. A
  stale session is replaced automatically instead of leaving a dead
  "Disconnected" banner.
- WebSocket transport now uses the `ws` library. Hand-written frame
  parsing is gone.

### Fixed

- SSH output is decoded with `StringDecoder`, so a multi-byte UTF-8
  character split across TCP chunks no longer renders as a replacement
  character.
- WebSocket and headless-screen backpressure pause the SSH stream instead
  of growing memory without bound.
- Resize is clamped to 1..500 columns and 1..200 rows.
- Password paste works: the Host accumulates printable characters,
  including multi-character paste, and submits on Enter.
- Input typed between auth success and PTY open is buffered, not dropped.
- The PTY is resized again when the shell opens, so `vim` and `htop` use
  the current terminal size after a reload.
- Removed `src/terminal.js`, a 622-line copy that no code imported.

### Known issues

- The client still uses the in-tree terminal renderer. The xterm.js
  replacement, iOS keyboard layout fixes, and `^V` clipboard fixes are
  planned for the next pass.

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
