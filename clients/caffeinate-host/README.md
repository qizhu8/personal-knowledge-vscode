# PKM Caffeinate

Install this companion in **Local - Installed**, including when PKM itself runs
over Remote SSH. It runs on the desktop UI host and receives only bounded Chat
identities, titles, working flags and current control relationships, not messages,
files, credentials or model input.
The main extension's **PKM: Caffeinate** command offers installation from its
bundled VSIX through VS Code's standard extension installer. Verify the companion
appears under Local - Installed; a remote-only installation cannot protect the
desktop.

Use **PKM: Caffeinate** or the compact coffee status-bar item:

- **Off**: allow normal sleep (default).
- **Working**: hold while any connected PKM Chat works.
- **Infinite**: hold until disabled or VS Code exits.
- **Selected**: hold while a selected Chat or any currently controlled descendant
  works. Recursion is cycle-safe and overlapping selections are deduplicated.
  Finished historical assignments do not permanently bind unrelated Chats.

An idle manager remains protected when its active descendants work. Waiting for
input during an active attempt counts as working; a stopped/failed Chat or a
merely queued task does not. After 30 seconds without a publisher, previously
working branches become **unknown** and retain protection until a fresh snapshot
confirms their state or you choose Off. Disconnection is not task completion.
Idle stale publishers are removed. Infinite mode is independent of publishers.

Windows uses a native system power request held by a local PowerShell process;
macOS uses `/usr/bin/caffeinate -i`; Linux uses `systemd-inhibit` (requires a
working logind session and permission). The helper confirms acquisition before
showing a held state, releases on stdin closure, and does not detach from VS Code.
Unsupported hosts, denied requests and unexpected exits are visible errors,
not successful fallback to the remote computer. Retry explicitly through the picker.
Screen blanking, forced suspension and platform lid-close policies are not
guaranteed to be overridden. Desktop-only; web clients are not supported.
