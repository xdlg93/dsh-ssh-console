# Changelog

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
