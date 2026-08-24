// A single-purpose lid-streaming toggle.
//
// Enabling the toggle creates a transient systemd user unit that blocks only
// logind's handle-lid-switch action. It deliberately does not inhibit manual
// suspend, GNOME idle, screen locking, or any Sunshine lifecycle operation.
//
// Mutter normally marks the built-in monitor unavailable while UPower reports
// a closed lid. The companion UPower drop-in makes Mutter keep that monitor in
// the display configuration. See system/90-lid-streaming.conf and README.md.
//
// The transient unit is the only runtime state. The UI mirrors its real
// ActiveState, survives Shell reloads without desynchronising, and returns to
// normal lid behaviour automatically at logout or reboot.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const SYSTEMD_BUS_NAME = 'org.freedesktop.systemd1';
const SYSTEMD_MANAGER_PATH = '/org/freedesktop/systemd1';
const SYSTEMD_MANAGER_IFACE = 'org.freedesktop.systemd1.Manager';
const UNIT = 'lid-streaming.service';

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

class LidStreamingToggle {
    constructor(bus, cancellable, indicator) {
        this._bus = bus;
        this._cancellable = cancellable;
        this._indicator = indicator;
        this._unitPath = unitObjectPath(UNIT);
        this._startRetryId = 0;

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
        this.toggle.subtitle = this._configured
            ? _('Keeps the internal display available when closed')
            : _('System setup required');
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
            Main.notify(
                _('Lid Streaming needs system setup'),
                _('Run “make setup-system” from the extension repository first.'));
            return;
        }

        this._startUnit();
    }

    _startUnit(mayRetry = true) {
        const inhibit = GLib.find_program_in_path('systemd-inhibit');
        const sleep = GLib.find_program_in_path('sleep');
        if (!inhibit || !sleep) {
            Main.notifyError(
                _('Lid Streaming could not start'),
                _('systemd-inhibit or sleep was not found.'));
            return;
        }

        const argv = [
            inhibit,
            '--what=handle-lid-switch',
            '--mode=block',
            '--who=lid-streaming',
            '--why=keep the internal display available for remote streaming',
            sleep,
            'infinity',
        ];

        this._managerCall(
            'StartTransientUnit',
            new GLib.Variant('(ssa(sv)a(sa(sv)))', [
                UNIT,
                'replace',
                [
                    ['Description', new GLib.Variant(
                        's', 'Hold the lid-switch inhibitor for remote streaming')],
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
    constructor() {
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
            this._addIndicator());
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
        this._indicator = new LidStreamingIndicator();
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
