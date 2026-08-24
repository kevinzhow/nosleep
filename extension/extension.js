// A single-purpose lid-streaming toggle.
//
// Enabling the toggle creates a transient systemd user unit whose helper holds
// logind's handle-lid-switch lock and blanks/restores the panel backlight. It
// inhibits GNOME display idle only while the real lid is closed, because an
// idle-DPMS KMS output cannot be captured. It does not inhibit manual suspend,
// manual locking, or any Sunshine lifecycle operation.
//
// Mutter normally marks the built-in monitor unavailable while UPower reports
// a closed lid. The companion UPower drop-in makes Mutter keep that monitor in
// the display configuration. See system/90-lid-streaming.conf and README.md.
//
// The transient unit is the only runtime state. The UI mirrors its real
// ActiveState, survives Shell reloads without desynchronising, and returns to
// normal lid behaviour automatically at logout or reboot.
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const SYSTEMD_BUS_NAME = 'org.freedesktop.systemd1';
const SYSTEMD_MANAGER_PATH = '/org/freedesktop/systemd1';
const SYSTEMD_MANAGER_IFACE = 'org.freedesktop.systemd1.Manager';
const UNIT = 'lid-streaming.service';
const PKEXEC = '/usr/bin/pkexec';
const SYSTEM_SETUP_HELPER = '/usr/libexec/lid-streaming-setup';

const UPOWER_CONFIG = '/etc/UPower/UPower.conf';
const UPOWER_DROPIN_DIR = '/etc/UPower/UPower.conf.d';
const UPOWER_DROPIN_PATTERN = /^\d{2}-[A-Za-z0-9_-]*\.conf$/;

function unitObjectPath(unit) {
    let escaped = '';
    for (let i = 0; i < unit.length; i++) {
        const ch = unit[i];
        if (/[A-Za-z0-9]/.test(ch) && !(i === 0 && ch >= '0' && ch <= '9'))
            escaped += ch;
        else
            escaped += `_${unit.charCodeAt(i).toString(16).padStart(2, '0')}`;
    }
    return `${SYSTEMD_MANAGER_PATH}/unit/${escaped}`;
}

function readIgnoreLid(path, previousValue) {
    const keyFile = new GLib.KeyFile();

    try {
        keyFile.load_from_file(path, GLib.KeyFileFlags.NONE);
    } catch (e) {
        return previousValue;
    }

    try {
        return keyFile.get_boolean('UPower', 'IgnoreLid');
    } catch (e) {
        // A file without this key leaves the value from earlier files intact.
        return previousValue;
    }
}

// UPower loads its main file first, then valid drop-ins in lexical order. Read
// the same files so the toggle can fail clearly before claiming to be active.
function isIgnoreLidConfigured() {
    let ignoreLid = readIgnoreLid(UPOWER_CONFIG, false);
    const names = [];
    let enumerator = null;

    try {
        const directory = Gio.File.new_for_path(UPOWER_DROPIN_DIR);
        enumerator = directory.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE,
            null);

        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (info.get_file_type() === Gio.FileType.REGULAR &&
                UPOWER_DROPIN_PATTERN.test(name))
                names.push(name);
        }
    } catch (e) {
        // Older UPower installations may not have a drop-in directory.
    } finally {
        try {
            enumerator?.close(null);
        } catch (e) {
            // Nothing useful to do if an already-read directory fails to close.
        }
    }

    names.sort();
    for (const name of names)
        ignoreLid = readIgnoreLid(GLib.build_filenamev([UPOWER_DROPIN_DIR, name]), ignoreLid);

    return ignoreLid;
}

function isTrustedSetupHelper() {
    try {
        const info = Gio.File.new_for_path(SYSTEM_SETUP_HELPER).query_info(
            'standard::type,access::can-execute,unix::uid,unix::mode',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null);
        const mode = info.get_attribute_uint32('unix::mode');
        return info.get_file_type() === Gio.FileType.REGULAR &&
            info.get_attribute_boolean('access::can-execute') &&
            info.get_attribute_uint32('unix::uid') === 0 &&
            (mode & 0o022) === 0;
    } catch (e) {
        return false;
    }
}

const SystemSetupDialog = GObject.registerClass(
class SystemSetupDialog extends ModalDialog.ModalDialog {
    _init(onConfirm) {
        super._init({styleClass: 'prompt-dialog'});

        const content = new Dialog.MessageDialogContent({
            title: _('Configure closed-lid streaming?'),
            description: _(
                'Lid Streaming needs to install one system-wide UPower setting ' +
                'so the built-in display remains available after the lid closes. ' +
                'GNOME will ask for administrator authentication once. Turning ' +
                'this toggle off will still restore normal lid suspend behaviour.'),
        });
        this.contentLayout.add_child(content);

        this.setButtons([{
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
        }, {
            label: _('Authorize and Configure'),
            action: () => {
                onConfirm();
                this.close();
            },
            default: true,
        }]);
    }
});

class LidStreamingToggle {
    constructor(bus, cancellable, indicator, helperPath) {
        this._bus = bus;
        this._cancellable = cancellable;
        this._indicator = indicator;
        this._unitPath = unitObjectPath(UNIT);
        this._helperPath = helperPath;
        this._startRetryId = 0;
        this._setupDialog = null;
        this._setupProcess = null;
        this._setupInProgress = false;

        const gicon = Gio.icon_new_for_string('video-display-symbolic');
        this._indicator.gicon = gicon;
        this._indicator.visible = false;

        this.toggle = new QuickToggle({
            title: _('Lid Streaming'),
            gicon,
            toggleMode: false,
        });
        this.toggle.connectObject('clicked', () => this._toggleUnit(), this);
        this._updateSetupStatus();

        this._signalIds = [
            this._bus.signal_subscribe(
                SYSTEMD_BUS_NAME,
                'org.freedesktop.DBus.Properties',
                'PropertiesChanged',
                this._unitPath,
                null,
                Gio.DBusSignalFlags.NONE,
                () => this._refresh()),
            ...['UnitNew', 'UnitRemoved'].map(signal =>
                this._bus.signal_subscribe(
                    SYSTEMD_BUS_NAME,
                    SYSTEMD_MANAGER_IFACE,
                    signal,
                    SYSTEMD_MANAGER_PATH,
                    null,
                    Gio.DBusSignalFlags.NONE,
                    (connection, sender, path, iface, name, params) => {
                        if (params.deepUnpack()[0] === UNIT)
                            this._refresh();
                    })),
        ];

        this._refresh();
    }

    _updateSetupStatus() {
        this._configured = isIgnoreLidConfigured();
        this._setupHelperAvailable = isTrustedSetupHelper();

        if (this._setupInProgress)
            this.toggle.subtitle = _('Waiting for administrator authorization…');
        else if (this._configured)
            this.toggle.subtitle = _('Keeps display active and blanks its backlight');
        else if (this._setupHelperAvailable)
            this.toggle.subtitle = _('Authorization required for first use');
        else
            this.toggle.subtitle = _('Debian system component required');

        this.toggle.reactive = !this._setupInProgress;
    }

    _showSetupDialog() {
        if (this._setupDialog)
            return;

        let confirmed = false;
        const dialog = new SystemSetupDialog(() => (confirmed = true));
        this._setupDialog = dialog;
        dialog.connect('closed', () => {
            this._setupDialog = null;
            if (confirmed)
                this._runSystemSetup();
        });

        if (!dialog.open()) {
            this._setupDialog = null;
            dialog.destroy();
            Main.notifyError(
                _('Lid Streaming could not open setup'),
                _('GNOME Shell could not open the authorization dialog.'));
        }
    }

    _runSystemSetup() {
        if (this._setupInProgress)
            return;

        this._setupInProgress = true;
        this._updateSetupStatus();

        let process;
        try {
            process = Gio.Subprocess.new(
                [PKEXEC, SYSTEM_SETUP_HELPER, 'install'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            this._setupInProgress = false;
            this._updateSetupStatus();
            Main.notifyError(
                _('Lid Streaming setup failed'),
                e.message);
            return;
        }

        this._setupProcess = process;
        process.communicate_utf8_async(
            null,
            this._cancellable,
            (subprocess, result) => {
                let stdout = '';
                let stderr = '';
                let communicationError = null;
                try {
                    [, stdout, stderr] = subprocess.communicate_utf8_finish(result);
                } catch (e) {
                    communicationError = e;
                } finally {
                    this._setupProcess = null;
                    this._setupInProgress = false;
                }

                this._updateSetupStatus();
                if (communicationError) {
                    if (!communicationError.matches(
                        Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                        console.warn(`lid-streaming: setup process failed: ${communicationError.message}`);
                        Main.notifyError(
                            _('Lid Streaming setup failed'),
                            communicationError.message);
                    }
                    return;
                }

                if (subprocess.get_successful()) {
                    if (!this._configured) {
                        Main.notifyError(
                            _('Lid Streaming setup is overridden'),
                            _('Another UPower configuration overrides IgnoreLid.'));
                        return;
                    }

                    Main.notify(
                        _('Lid Streaming is ready'),
                        _('System configuration completed successfully.'));
                    this._startUnit();
                    return;
                }

                const exitStatus = subprocess.get_if_exited()
                    ? subprocess.get_exit_status()
                    : -1;
                if (exitStatus === 126)
                    return; // The user cancelled the Polkit dialog.

                const detail = (stderr.trim() || stdout.trim() ||
                    _('Administrator authorization was not granted.')).slice(0, 500);
                Main.notifyError(_('Lid Streaming setup failed'), detail);
            });
    }

    _managerCall(method, params, onError = null) {
        this._bus.call(
            SYSTEMD_BUS_NAME,
            SYSTEMD_MANAGER_PATH,
            SYSTEMD_MANAGER_IFACE,
            method,
            params,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            this._cancellable,
            (bus, result) => {
                try {
                    bus.call_finish(result);
                    this._refresh();
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    if (onError?.(e))
                        return;
                    console.warn(`lid-streaming: ${method} failed: ${e.message}`);
                }
            });
    }

    _refresh() {
        this._bus.call(
            SYSTEMD_BUS_NAME,
            SYSTEMD_MANAGER_PATH,
            SYSTEMD_MANAGER_IFACE,
            'GetUnit',
            new GLib.Variant('(s)', [UNIT]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            this._cancellable,
            (bus, result) => {
                let path;
                try {
                    [path] = bus.call_finish(result).deepUnpack();
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    if (Gio.DBusError.get_remote_error(e) !==
                        'org.freedesktop.systemd1.NoSuchUnit')
                        console.warn(`lid-streaming: GetUnit failed: ${e.message}`);
                    this._setActive(false);
                    return;
                }
                this._getActiveState(path);
            });
    }

    _getActiveState(path) {
        this._bus.call(
            SYSTEMD_BUS_NAME,
            path,
            'org.freedesktop.DBus.Properties',
            'Get',
            new GLib.Variant('(ss)', [
                'org.freedesktop.systemd1.Unit',
                'ActiveState',
            ]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            this._cancellable,
            (bus, result) => {
                try {
                    const [state] = bus.call_finish(result).recursiveUnpack();
                    this._setActive(state === 'active' || state === 'activating');
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        this._setActive(false);
                }
            });
    }

    _setActive(active) {
        this.toggle.checked = active;
        this._indicator.visible = active;
    }

    _toggleUnit() {
        if (this.toggle.checked) {
            this._managerCall(
                'StopUnit',
                new GLib.Variant('(ss)', [UNIT, 'replace']));
            return;
        }

        this._updateSetupStatus();
        if (!this._configured) {
            if (Main.sessionMode.isLocked) {
                Main.notify(
                    _('Unlock to configure Lid Streaming'),
                    _('Administrator authorization is available only in an unlocked session.'));
                return;
            }
            if (!this._setupHelperAvailable) {
                Main.notifyError(
                    _('Lid Streaming system component is missing'),
                    _('Install or reinstall the Lid Streaming Debian package.'));
                return;
            }
            this._showSetupDialog();
            return;
        }

        this._startUnit();
    }

    _startUnit(mayRetry = true) {
        const gjs = GLib.find_program_in_path('gjs');
        if (!gjs) {
            Main.notifyError(
                _('Lid Streaming could not start'),
                _('gjs was not found.'));
            return;
        }

        const argv = [
            gjs,
            '-m',
            this._helperPath,
        ];

        this._managerCall(
            'StartTransientUnit',
            new GLib.Variant('(ssa(sv)a(sa(sv)))', [
                UNIT,
                'replace',
                [
                    ['Description', new GLib.Variant(
                        's', 'Handle lid streaming, display idle, and panel backlight')],
                    ['CollectMode', new GLib.Variant('s', 'inactive-or-failed')],
                    ['ExecStart', new GLib.Variant('a(sasb)', [[argv[0], argv, false]])],
                ],
                [],
            ]),
            e => {
                if (mayRetry && this._startRetryId === 0 &&
                    Gio.DBusError.get_remote_error(e) ===
                    'org.freedesktop.systemd1.UnitExists') {
                    this._startRetryId = GLib.timeout_add(
                        GLib.PRIORITY_DEFAULT,
                        250,
                        () => {
                            this._startRetryId = 0;
                            this._startUnit(false);
                            return GLib.SOURCE_REMOVE;
                        });
                    return true;
                }
                return false;
            });
    }

    destroy() {
        this._setupDialog?.destroy();
        this._setupDialog = null;
        if (this._setupProcess) {
            try {
                this._setupProcess.force_exit();
            } catch (e) {
                // It may have exited between the check and force_exit().
            }
            this._setupProcess = null;
        }

        if (this._startRetryId) {
            GLib.source_remove(this._startRetryId);
            this._startRetryId = 0;
        }

        for (const id of this._signalIds)
            this._bus.signal_unsubscribe(id);
        this._signalIds = [];

        this.toggle.disconnectObject(this);
        this.toggle.destroy();
        this._indicator.destroy();
    }
}

const LidStreamingIndicator = GObject.registerClass(
class LidStreamingIndicator extends SystemIndicator {
    constructor(extensionObject) {
        super();

        this._bus = Gio.DBus.session;
        this._cancellable = new Gio.Cancellable();

        this._bus.call(
            SYSTEMD_BUS_NAME,
            SYSTEMD_MANAGER_PATH,
            SYSTEMD_MANAGER_IFACE,
            'Subscribe',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            this._cancellable,
            (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) &&
                        Gio.DBusError.get_remote_error(e) !==
                        'org.freedesktop.systemd1.AlreadySubscribed')
                        console.warn(`lid-streaming: Subscribe failed: ${e.message}`);
                }
            });

        this._lidToggle = new LidStreamingToggle(
            this._bus,
            this._cancellable,
            this._addIndicator(),
            `${extensionObject.path}/lid-helper.js`);
        this.quickSettingsItems.push(this._lidToggle.toggle);
    }

    destroy() {
        this._cancellable.cancel();
        this._lidToggle.destroy();
        super.destroy();
    }
});

export default class LidStreamingExtension extends Extension {
    enable() {
        this._indicator = new LidStreamingIndicator(this);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
