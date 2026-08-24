# Lid Streaming

A single-purpose GNOME Shell Quick Settings toggle for streaming from a
laptop with its lid closed.

When enabled, the built-in display stays in Mutter's active display layout so
Sunshine can continue to capture it, while the physical panel backlight is set
to zero. Opening the lid or turning the toggle off restores the previous
brightness. The toggle blocks only logind's automatic `handle-lid-switch`
action. While the real lid is closed, it also inhibits GNOME display idle so
the KMS output does not disappear between streaming sessions. Opening the lid
restores the normal idle policy. It does **not** prevent manual suspend or
manage Sunshine while the toggle is running.

This is a focused fork of [ilyasturki/nosleep](https://github.com/ilyasturki/nosleep).

## Why a system setup step is required

There are four independent parts to closed-lid streaming:

1. systemd-logind applies the configured lid action, normally suspend. The
   extension blocks only this action with a transient `handle-lid-switch`
   inhibitor while the toggle is on.
2. Mutter treats the built-in monitor as unavailable whenever UPower reports
   that the lid is closed. An inhibitor does not change this. The included
   UPower drop-in sets `IgnoreLid=true`, allowing the monitor to remain active.
3. Ignoring the lid also leaves this laptop's panel backlight on. The transient
   user unit reads the real lid state from logind and uses the active logind
   session's `SetBrightness` method to save, blank, and restore the backlight.
   Setting brightness to zero does not turn off the KMS output or DPMS.
4. GNOME's normal idle blanking powers down the KMS output even though the
   monitor remains in Mutter's logical layout. Sunshine then reports
   `Couldn't find monitor` and Moonlight cannot reconnect to provide the input
   that would wake it. The helper therefore holds GNOME's idle inhibitor only
   while the real lid is closed and wakes an already-blanked output once when
   entering that state.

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

# Pin Sunshine to unattended KMS capture; does not use sudo.
make setup-sunshine

# Install the GNOME Shell extension for the current user.
make install
```

`make install` is also the safe update command. If Lid Streaming is already
running, it first acquires a temporary lid and idle inhibitor, replaces the
runtime helper, verifies that the new helper owns its lid inhibitor, and only
then releases the temporary protection. This handover works with the physical
lid either open or closed and does not require `sudo`.

Check both one-time settings:

```sh
make system-status
make sunshine-status
```

Both status commands are read-only and never invoke `sudo`. `make
system-status` reports whether the UPower drop-in is installed. `make
sunshine-status` verifies both `capture = kms` and Sunshine's KMS file
capability.

`make setup-sunshine` preserves all other Sunshine settings, changes only its
active `capture` setting, and restarts Sunshine if it is currently running. It
refuses to edit an ambiguous configuration containing multiple active
`capture` entries. Pinning this value is important for an unattended host:
automatic capture selection may choose XDG Desktop Portal, whose screen and
remote-control permission dialog cannot be approved when nobody is physically
at the laptop.

### Load the first local install without logging out (GNOME Shell 50)

`gnome-extensions install` extracts a local bundle, but the running Shell does
not expose a public method for rescanning that directory. This differs from
[Extension Manager](https://github.com/mjakeman/extension-manager), which asks
Shell to install an extensions.gnome.org UUID through `InstallRemoteExtension`;
Shell then downloads, registers, loads, and enables that extension itself.

The registration part can be performed once through GNOME Shell's built-in
Looking Glass after `make install`:

1. Press <kbd>Alt</kbd>+<kbd>F2</kbd>, enter `lg`, and press
   <kbd>Enter</kbd>.
2. Paste the following command into the **Evaluator** and press
   <kbd>Enter</kbd>:

   ```js
   const u='lidstream@kevinzhow.com'; const d=Gio.File.new_for_path(GLib.build_filenamev([global.userdatadir,'extensions',u])); const E=await import('resource:///org/gnome/shell/misc/extensionUtils.js'); const x=Main.extensionManager.createExtensionObject(u,d,E.ExtensionType.PER_USER); await Main.extensionManager.loadExtension(x); Main.extensionManager.enableExtension(u)
   ```

3. Press <kbd>Escape</kbd> to close Looking Glass, then verify the result:

   ```sh
   gnome-extensions info lidstream@kevinzhow.com
   ```

The expected state is `ACTIVE` and `Enabled: Yes`. If `lg` is unavailable,
enable GNOME's development tools first with:

```sh
gsettings set org.gnome.shell development-tools true
```

This uses GNOME Shell 50's private extension-manager API and is intended only
to register a newly installed UUID. It is not a reliable way to reload changed
JavaScript modules; log out and back in when testing an update to extension
code. As the supported fallback, a normal new login discovers the installed
extension without the Looking Glass step; enable it after logging back in:

```sh
gnome-extensions enable lidstream@kevinzhow.com
```

## Permissions and authorization prompts

The extension itself runs entirely as the logged-in user. Installing it under
`~/.local/share/gnome-shell/extensions`, holding the lid and GNOME idle
inhibitors, and changing the active session's panel brightness do not require
`sudo`, Polkit approval, or an XDG Desktop Portal permission dialog.

The only privileged operation is `make setup-system`. It asks for the user's
sudo password in the terminal because it installs one fixed UPower drop-in
under `/etc/UPower/UPower.conf.d` and restarts UPower. This is a one-time setup;
normal toggling, lid events, login, and reboot require no further elevation.

`make setup-sunshine` is separate and unprivileged. Packaged Sunshine builds
normally carry the `cap_sys_admin` file capability required by KMS; the script
only verifies it and fails with a clear diagnostic if it is absent. It never
grants capabilities itself. With `capture = kms`, Sunshine does not request
GNOME screen-sharing or remote-control authorization. A pre-existing
`portal_token` file is harmless because the Portal backend is no longer
selected.

The no-logout Looking Glass procedure above is also local keyboard input and
does not use Mutter's Remote Desktop API. No authorization window is expected
during any documented installation step.

Open Quick Settings and turn on **Lid Streaming** before closing the lid.
Runtime state can also be inspected with:

```sh
systemctl --user status lid-streaming.service
systemd-inhibit --list
make sunshine-status
```

The transient unit owns both the inhibitor and backlight lifecycle. It stores
the saved brightness under the user's runtime directory before blanking and
restores it before the unit stops. The unit is collected on logout or reboot,
so an abandoned toggle cannot permanently inhibit the lid action.

Do not use `systemctl --user stop` or `restart` on
`lid-streaming.service` while the physical lid is closed. Those raw commands
bypass the protected handover; even a very short interval without the lid
inhibitor lets logind suspend the laptop, which also disconnects Wi-Fi. Use
`make install` after an update, or `make reload-helper` after manually copying
helper files. Turning the Quick Settings toggle off is intentionally different:
it restores the normal lid policy and may therefore suspend a closed laptop.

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

- The GNOME idle inhibitor is held only while the real lid is closed and the
  toggle is active. Opening the lid or turning the toggle off immediately
  returns idle blanking and automatic locking to the existing desktop policy.
- Manual locking and manual suspend are not inhibited. A manually locked
  session may still turn its display output off according to GNOME policy.
- It sets each `/sys/class/backlight` device to zero through logind while the
  lid is closed, without writing privileged sysfs files directly. The previous
  value is restored on lid-open and on a normal unit stop.
- The setup uses UPower's `UPower.conf.d` drop-in support. It is intended for
  current UPower releases, including Ubuntu 26.04's UPower 1.91.
- If logind has been configured globally to ignore the lid, turning this
  extension off cannot restore a suspend policy that logind itself no longer
  has.

## License

GPL-2.0-or-later
