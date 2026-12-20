# Lid Streaming

A closed-lid streaming toggle for GNOME Shell and KDE Plasma 6. GNOME uses
Quick Settings; Plasma uses a separate system-tray helper. Choose the
[GNOME installation](#install) or the [KDE helper](#kde-plasma-6).

With the GNOME extension enabled, the built-in display stays in Mutter's active display layout so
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

GNOME Shell extensions cannot safely install system configuration from their
user-writable extension directory. The Debian package therefore installs a
small root-owned helper and a matching Polkit action. On first use, the
extension explains the change and GNOME presents its normal graphical
administrator-authentication dialog. The drop-in remains installed while the
Quick Settings toggle controls runtime behaviour. With the toggle off, logind
still receives the real hardware event and applies its normal lid policy.

## Install

### Debian package (recommended)

Download
`gnome-shell-extension-lid-streaming_0.4.1-1_ubuntu26.04_all.deb` from the
project release, open it in the system Software application, and select
**Install**. No terminal is required.

The package installs the extension system-wide together with its fixed setup
helper and Polkit policy. A newly installed system extension is discovered on
the next GNOME login; enable **Lid Streaming** in the Extensions application.
If the same UUID was already installed through Extension Manager, that
per-user extension remains immediately available and the Debian package
supplies its trusted system component.

For first use:

1. Open Quick Settings and select **Lid Streaming**.
2. Review the explanation and select **Authorize and Configure**.
3. Complete GNOME's graphical administrator authentication.

The extension installs only
`/etc/UPower/UPower.conf.d/90-lid-streaming.conf`, restarts UPower, and then
turns on Lid Streaming. Later toggles, lid events, login and reboot do not
request authorization.

Sunshine is intentionally outside this lid-only extension's configuration.
For unattended use, select its KMS capture backend in Sunshine's own web UI;
automatic capture selection can choose XDG Desktop Portal and require a
screen-sharing or remote-control approval when nobody is at the laptop.

### Developer installation

The Make targets remain available for development and recovery:

```sh
git clone https://github.com/kevinzhow/nosleep.git
cd nosleep

# Build the installable package.
make deb

# Or install a per-user development build.
make setup-system
make setup-sunshine
make install
```

`make setup-system` is a fallback for a source checkout and asks for a sudo
password in the terminal. The packaged first-use flow uses Polkit instead.
`make install` is also the safe development-update command: if Lid Streaming
is running, it performs a protected helper handover that works with the
physical lid open or closed.

Check both one-time settings:

```sh
make system-status
make sunshine-status
```

Both status commands are read-only and never invoke `sudo`. `make
system-status` reports whether the UPower drop-in is installed. `make
sunshine-status` verifies both `capture = kms` and Sunshine's KMS file
capability.

The optional developer command `make setup-sunshine` preserves all other
Sunshine settings, changes only its active `capture` setting, and restarts
Sunshine if it is currently running. It refuses to edit an ambiguous
configuration containing multiple active `capture` entries.

### Load a developer install without logging out (GNOME Shell 50)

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

The extension runtime runs entirely as the logged-in user. Holding the lid and
GNOME idle inhibitors and changing the active session's panel brightness do
not require `sudo`, Polkit approval, or an XDG Desktop Portal permission
dialog.

There are two explicit system changes in the packaged flow. The Software
application authorizes installation of the Debian package, and first use asks
once before its root-owned helper writes the fixed UPower drop-in and restarts
UPower. The extension verifies that the helper is owned by root, executable,
and not group- or world-writable before invoking `pkexec`. It never executes a
privileged script from the user-writable extension directory.

`make setup-sunshine` is separate and unprivileged. Packaged Sunshine builds
normally carry the `cap_sys_admin` file capability required by KMS; the script
only verifies it and fails with a clear diagnostic if it is absent. It never
grants capabilities itself. With `capture = kms`, Sunshine does not request
GNOME screen-sharing or remote-control authorization. A pre-existing
`portal_token` file is harmless because the Portal backend is no longer
selected.

The developer-only Looking Glass procedure above is local keyboard input and
does not use Mutter's Remote Desktop API.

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

Remove the Debian package through the system Software application. Its package
scripts perform the rollback before dpkg removes the trusted helper:

- acquire a temporary system lid inhibitor so removal cannot suspend halfway;
- stop active `lid-streaming.service` and update-handover units for logged-in
  users;
- remove the package-managed UPower drop-in and restart UPower;
- retain the temporary guard for at most 30 seconds so dpkg can finish, then
  restore normal lid handling.

If the extension itself was installed separately through Extension Manager,
remove that per-user copy there as well; removing the Debian package cannot and
does not delete files from users' home directories.

Package upgrades deliberately do not run this rollback. If an unrelated,
different file already occupied the same path before setup, the helper refuses
to overwrite or adopt it and package removal leaves it untouched. Once this
package has created or adopted its exact drop-in, removal deletes that managed
file even if it was subsequently edited. The package never changes Sunshine's
configuration, so it has no Sunshine setting to undo.

For a source/developer installation, remove it manually with:

```sh
gnome-extensions disable lidstream@kevinzhow.com
gnome-extensions uninstall lidstream@kevinzhow.com
make remove-system
```

The source-checkout removal command retains its conservative behaviour and
refuses to remove a locally modified file.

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
- `IgnoreLid=true` changes only the lid state reported by UPower to Mutter. It
  does not change logind's real `LidClosed` state or `HandleLidSwitch` policy.
  Turning off Lid Streaming closes its temporary inhibitor, so a physically
  closed laptop suspends normally unless logind itself is configured otherwise.
- If logind has been configured globally to ignore the lid, turning this
  extension off cannot restore a suspend policy that logind itself no longer
  has.

## Without a desktop session (build machines)

Everything above acts only while someone is logged in to GNOME or Plasma. A
laptop used as a build machine or server usually sits at the login screen,
or boots without a desktop at all, and then systemd-logind applies its own lid
policy: a closed lid suspends it. For that case, install the optional logind
drop-in from a source checkout:

```sh
make setup-headless    # asks for a sudo password
make headless-status   # read-only: installed / not installed / modified
make remove-headless
```

It installs `/etc/systemd/logind.conf.d/90-lid-headless.conf`:

```ini
[Login]
HandleLidSwitchExternalPower=ignore
```

and reloads systemd-logind; running sessions are not touched and no reboot is
needed. While the laptop is on external power, closing the lid no longer
suspends it, with or without anyone logged in. On battery a closed lid still
suspends, so an unplugged laptop in a bag does not stay on. The panel
backlight is not changed by this setting.

This is plain systemd-logind configuration. It works on any distribution
that uses systemd (Ubuntu, Debian, Fedora, Arch and others), whichever
desktop is installed or none; distributions without systemd ignore it.

How it combines with a logged-in desktop:

- **GNOME** takes over the lid only while an external monitor is connected.
  Otherwise logind keeps handling the lid, so this drop-in still applies in a
  GNOME session: on external power, a closed lid does not suspend even with
  the Lid Streaming toggle off (see the last note under
  [Scope and hardware notes](#scope-and-hardware-notes)).
- **Plasma** holds the lid switch itself during a session and applies its own
  Power Management setting; the KDE helper above handles closed-lid use there.
  This drop-in matters for Plasma only at the login screen and without a
  session.

Like `make setup-system`, it refuses to overwrite or remove a file at the same
path that it did not install unchanged. The Debian package does not install
it.

## KDE Plasma 6

`kde/lid-streaming-kde` provides a separate system-tray toggle and user helper
for Plasma 6. The GNOME `.deb` does not include it.

It needs Python 3 with **PySide6** and **PyGObject** (`Gio` and `GLib`), plus
Plasma's `kreadconfig6`, `kwriteconfig6` and `kscreen-doctor`, and systemd's
`systemctl` and `systemd-run`. Use a Python installation that can import both
`PySide6` and `gi`.

With the lid open, install it as your normal desktop user:

```sh
install -Dm0755 kde/lid-streaming-kde \
  "$HOME/.local/share/lid-streaming-kde/lid-streaming-kde"
~/.local/share/lid-streaming-kde/lid-streaming-kde tray
```

The tray icon/menu toggles the helper. Replace `tray` with `on`, `off` or
`status` for command-line control; `status` prints `on` or `off`. Exiting the
tray icon leaves the current helper state running.

While enabled, closing the lid blanks the panel backlight while keeping the
KMS output available for capture. Opening it restores the saved brightness.
Explicit, consistent ACPI lid readings take precedence over stale logind
state; otherwise the helper falls back to logind.

**Open the lid before updating, stopping/restarting the helper, or turning it
off.** Turning it off restores the saved Plasma lid action, which can suspend
a closed laptop. To update, keep the lid open, run `off`, replace the script,
then run `on` again.

Run the lid-state regression checks without PySide6, D-Bus or a desktop
session using `make test-kde`. They are also included in `make test`.

## License

GPL-2.0-or-later
