# Lid Streaming

A single-purpose GNOME Shell Quick Settings toggle for streaming from a
laptop with its lid closed.

When enabled, the built-in display stays in Mutter's active display layout so
Sunshine can continue to capture it, while the physical panel backlight is set
to zero. Opening the lid or turning the toggle off restores the previous
brightness. The toggle blocks only logind's automatic `handle-lid-switch`
action. It does **not** disable idle handling, prevent manual suspend, change
screen-lock policy, or start and stop Sunshine.

This is a focused fork of [ilyasturki/nosleep](https://github.com/ilyasturki/nosleep).

## Why a system setup step is required

There are three independent parts to closed-lid streaming:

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

Check that the system configuration is present:

```sh
make system-status
```

This command is read-only and never invokes `sudo`: `installed` means the
UPower drop-in is ready, while `not installed` means that `make setup-system`
still needs to be run.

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

Open Quick Settings and turn on **Lid Streaming** before closing the lid.
Runtime state can also be inspected with:

```sh
systemctl --user status lid-streaming.service
systemd-inhibit --list
```

The transient unit owns both the inhibitor and backlight lifecycle. It stores
the saved brightness under the user's runtime directory before blanking and
restores it before the unit stops. The unit is collected on logout or reboot,
so an abandoned toggle cannot permanently inhibit the lid action.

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
