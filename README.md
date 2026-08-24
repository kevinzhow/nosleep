# Lid Streaming

A single-purpose GNOME Shell Quick Settings toggle for streaming from a
laptop with its lid closed.

When enabled, the built-in display stays in Mutter's active display layout so
Sunshine can continue to capture it. The toggle blocks only logind's automatic
`handle-lid-switch` action. It does **not** disable idle handling, prevent
manual suspend, change screen-lock policy, or start and stop Sunshine.

This is a focused fork of [ilyasturki/nosleep](https://github.com/ilyasturki/nosleep).

## Why a system setup step is required

There are two independent reactions to a closed lid:

1. systemd-logind applies the configured lid action, normally suspend. The
   extension blocks only this action with a transient `handle-lid-switch`
   inhibitor while the toggle is on.
2. Mutter treats the built-in monitor as unavailable whenever UPower reports
   that the lid is closed. An inhibitor does not change this. The included
   UPower drop-in sets `IgnoreLid=true`, allowing the monitor to remain active.

GNOME Shell extensions cannot install system configuration themselves. The
drop-in therefore requires one authenticated setup step. It remains installed,
while the Quick Settings toggle controls the runtime behaviour. With the
toggle off, logind receives the real hardware event and its normal lid policy
still applies.

## Install

```sh
git clone https://github.com/kevinzhow/nosleep.git
cd nosleep

# One-time UPower setup; asks for your sudo password in the terminal.
make setup-system

# Install the GNOME Shell extension for the current user.
make install
```

Log out and back in after installing a new extension UUID, then enable it:

```sh
gnome-extensions enable lidstream@kevinzhow.com
```

Open Quick Settings and turn on **Lid Streaming** before closing the lid.
Runtime state can also be inspected with:

```sh
systemctl --user status lid-streaming.service
systemd-inhibit --list
```

The transient unit is collected on logout or reboot, so an abandoned toggle
cannot permanently inhibit the lid action.

## Remove

Disable or uninstall the extension, then remove the UPower drop-in:

```sh
gnome-extensions disable lidstream@kevinzhow.com
gnome-extensions uninstall lidstream@kevinzhow.com
make remove-system
```

The removal step only deletes the exact file installed by this repository. It
refuses to overwrite or remove a locally modified file.

## Scope and hardware notes

- This extension does not hold a GNOME idle inhibitor. Normal keyboard,
  pointer, and controller input forwarded by Moonlight should keep the session
  active according to the existing desktop policy.
- It does not manage the panel backlight. On many laptops the firmware or
  display hardware turns the backlight off when the lid closes. Backlight
  behaviour is hardware-specific and intentionally separate from the capture
  path.
- The setup uses UPower's `UPower.conf.d` drop-in support. It is intended for
  current UPower releases, including Ubuntu 26.04's UPower 1.91.
- If logind has been configured globally to ignore the lid, turning this
  extension off cannot restore a suspend policy that logind itself no longer
  has.

## License

GPL-2.0-or-later
