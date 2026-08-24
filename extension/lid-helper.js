// Runtime helper for Lid Streaming.
//
// This process runs inside the same transient user unit that holds the
// handle-lid-switch inhibitor. It observes the real lid state from logind,
// blanks only the panel backlight while closed, and restores the saved value
// when the lid opens or the unit stops. While closed, it also holds GNOME's
// idle inhibitor so Mutter does not power down the KMS output that capture
// applications need. Both lid-specific effects are released when the lid opens.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';

const LOGIN1_BUS_NAME = 'org.freedesktop.login1';
const LOGIN1_MANAGER_PATH = '/org/freedesktop/login1';
const LOGIN1_MANAGER_IFACE = 'org.freedesktop.login1.Manager';
const LOGIN1_SEAT_PATH = '/org/freedesktop/login1/seat/seat0';
const LOGIN1_SEAT_IFACE = 'org.freedesktop.login1.Seat';
const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';

const SESSION_MANAGER_BUS_NAME = 'org.gnome.SessionManager';
const SESSION_MANAGER_PATH = '/org/gnome/SessionManager';
const SESSION_MANAGER_IFACE = 'org.gnome.SessionManager';
const SESSION_INHIBIT_IDLE = 8;

const SCREENSAVER_BUS_NAME = 'org.gnome.ScreenSaver';
const SCREENSAVER_PATH = '/org/gnome/ScreenSaver';
const SCREENSAVER_IFACE = 'org.gnome.ScreenSaver';

const BACKLIGHT_DIR = '/sys/class/backlight';
const STATE_DIR = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'lid-streaming']);
const STATE_FILE = GLib.build_filenamev([STATE_DIR, 'backlight-state']);
const READY_FILE = GLib.build_filenamev([STATE_DIR, 'helper-ready']);
const SIGINT = 2;
const SIGTERM = 15;

class LidBacklightController {
    constructor(inhibitOnly = false) {
        this._bus = Gio.DBus.system;
        this._saved = this._loadState();
        this._signalId = 0;
        this._inhibitorFdList = null;
        this._sessionBus = Gio.DBus.session;
        this._idleInhibitCookie = 0;
        this._lidClosed = null;
        this._inhibitOnly = inhibitOnly;
    }

    start() {
        this._acquireInhibitor();
        if (this._inhibitOnly) {
            // Used only for a live helper update. Holding both inhibitors
            // before the old helper exits makes the handover gap-free.
            this._acquireIdleInhibitor();
            return;
        }

        this._signalId = this._bus.signal_subscribe(
            LOGIN1_BUS_NAME,
            DBUS_PROPERTIES_IFACE,
            'PropertiesChanged',
            LOGIN1_MANAGER_PATH,
            LOGIN1_MANAGER_IFACE,
            Gio.DBusSignalFlags.NONE,
            () => this._sync());
        this._sync();
    }

    stop() {
        if (this._signalId) {
            this._bus.signal_unsubscribe(this._signalId);
            this._signalId = 0;
        }
        if (!this._inhibitOnly)
            this._restore();
        this._releaseIdleInhibitor();
        // The process exits immediately after stop(); retaining the received
        // Unix FD until this point keeps the lid lock held while brightness is
        // restored. Process exit then closes it deterministically.
        this._inhibitorFdList = null;
    }

    _acquireInhibitor() {
        const who = this._inhibitOnly ? 'lid-streaming-update' : 'lid-streaming';
        const why = this._inhibitOnly
            ? 'protect a live lid-streaming helper update'
            : 'keep the internal display available for remote streaming';
        const [reply, fdList] = this._bus.call_with_unix_fd_list_sync(
            LOGIN1_BUS_NAME,
            LOGIN1_MANAGER_PATH,
            LOGIN1_MANAGER_IFACE,
            'Inhibit',
            new GLib.Variant('(ssss)', [
                'handle-lid-switch',
                who,
                why,
                'block',
            ]),
            new GLib.VariantType('(h)'),
            Gio.DBusCallFlags.NONE,
            5000,
            null,
            null);
        const [handle] = reply.recursiveUnpack();
        if (handle < 0 || handle >= fdList.get_length())
            throw new Error('logind returned an invalid inhibitor file descriptor');
        this._inhibitorFdList = fdList;
    }

    _getProperty(path, iface, property) {
        const result = this._bus.call_sync(
            LOGIN1_BUS_NAME,
            path,
            DBUS_PROPERTIES_IFACE,
            'Get',
            new GLib.Variant('(ss)', [iface, property]),
            null,
            Gio.DBusCallFlags.NONE,
            5000,
            null);
        return result.recursiveUnpack()[0];
    }

    _getLidClosed() {
        return this._getProperty(
            LOGIN1_MANAGER_PATH,
            LOGIN1_MANAGER_IFACE,
            'LidClosed');
    }

    _acquireIdleInhibitor() {
        if (this._idleInhibitCookie)
            return;

        try {
            const result = this._sessionBus.call_sync(
                SESSION_MANAGER_BUS_NAME,
                SESSION_MANAGER_PATH,
                SESSION_MANAGER_IFACE,
                'Inhibit',
                new GLib.Variant('(susu)', [
                    'lidstream@kevinzhow.com',
                    0,
                    'keep the closed-lid display available for remote streaming',
                    SESSION_INHIBIT_IDLE,
                ]),
                new GLib.VariantType('(u)'),
                Gio.DBusCallFlags.NONE,
                5000,
                null);
            [this._idleInhibitCookie] = result.deepUnpack();
        } catch (e) {
            console.warn(`lid-streaming: cannot inhibit display idle: ${e.message}`);
        }
    }

    _releaseIdleInhibitor() {
        if (!this._idleInhibitCookie)
            return;

        const cookie = this._idleInhibitCookie;
        this._idleInhibitCookie = 0;
        try {
            this._sessionBus.call_sync(
                SESSION_MANAGER_BUS_NAME,
                SESSION_MANAGER_PATH,
                SESSION_MANAGER_IFACE,
                'Uninhibit',
                new GLib.Variant('(u)', [cookie]),
                null,
                Gio.DBusCallFlags.NONE,
                5000,
                null);
        } catch (e) {
            console.warn(`lid-streaming: cannot release display idle inhibitor: ${e.message}`);
        }
    }

    _wakeScreen() {
        try {
            this._sessionBus.call_sync(
                SCREENSAVER_BUS_NAME,
                SCREENSAVER_PATH,
                SCREENSAVER_IFACE,
                'SetActive',
                new GLib.Variant('(b)', [false]),
                null,
                Gio.DBusCallFlags.NONE,
                5000,
                null);
        } catch (e) {
            console.warn(`lid-streaming: cannot wake display output: ${e.message}`);
        }
    }

    _getActiveSessionPath() {
        const [sessionId, sessionPath] = this._getProperty(
            LOGIN1_SEAT_PATH,
            LOGIN1_SEAT_IFACE,
            'ActiveSession');
        if (!sessionId || sessionPath === '/')
            throw new Error('seat0 has no active session');
        return sessionPath;
    }

    _backlightNames() {
        const names = [];
        let enumerator = null;

        try {
            const directory = Gio.File.new_for_path(BACKLIGHT_DIR);
            enumerator = directory.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null);

            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (/^[A-Za-z0-9_.-]+$/.test(name) &&
                    Gio.File.new_for_path(this._brightnessPath(name)).query_exists(null))
                    names.push(name);
            }
        } catch (e) {
            console.warn(`lid-streaming: cannot enumerate backlights: ${e.message}`);
        } finally {
            try {
                enumerator?.close(null);
            } catch (e) {
                // Enumeration already completed; closing failure is harmless.
            }
        }

        return names;
    }

    _brightnessPath(name) {
        return GLib.build_filenamev([BACKLIGHT_DIR, name, 'brightness']);
    }

    _readBrightness(name) {
        try {
            const [ok, contents] = GLib.file_get_contents(this._brightnessPath(name));
            if (!ok)
                return null;
            const value = Number.parseInt(new TextDecoder().decode(contents).trim(), 10);
            return Number.isInteger(value) && value >= 0 ? value : null;
        } catch (e) {
            console.warn(`lid-streaming: cannot read ${name} brightness: ${e.message}`);
            return null;
        }
    }

    _setBrightness(sessionPath, name, value) {
        try {
            this._bus.call_sync(
                LOGIN1_BUS_NAME,
                sessionPath,
                'org.freedesktop.login1.Session',
                'SetBrightness',
                new GLib.Variant('(ssu)', ['backlight', name, value]),
                null,
                Gio.DBusCallFlags.NONE,
                5000,
                null);
            return true;
        } catch (e) {
            console.warn(`lid-streaming: cannot set ${name} brightness: ${e.message}`);
            return false;
        }
    }

    _sync() {
        try {
            const lidClosed = this._getLidClosed();
            const firstSync = this._lidClosed === null;
            const lidChanged = !firstSync && lidClosed !== this._lidClosed;
            this._lidClosed = lidClosed;

            if (lidClosed) {
                this._acquireIdleInhibitor();
                if (firstSync || lidChanged)
                    this._wakeScreen();
                this._blank();
            } else {
                // UPower deliberately hides the lid from Mutter, so wake the
                // output ourselves when the real hardware lid opens.
                if (lidChanged)
                    this._wakeScreen();
                this._restore();
                this._releaseIdleInhibitor();
            }
        } catch (e) {
            console.warn(`lid-streaming: cannot synchronise lid state: ${e.message}`);
        }
    }

    _blank() {
        const names = this._backlightNames();
        let stateChanged = false;

        for (const name of names) {
            if (this._saved.has(name))
                continue;
            const value = this._readBrightness(name);
            if (value !== null) {
                this._saved.set(name, value);
                stateChanged = true;
            }
        }

        // Save before blanking so an unexpected helper exit cannot lose the
        // value needed by the next run to recover the panel brightness.
        if (stateChanged)
            this._saveState();

        let sessionPath;
        try {
            sessionPath = this._getActiveSessionPath();
        } catch (e) {
            console.warn(`lid-streaming: cannot find active session: ${e.message}`);
            return;
        }

        for (const name of names)
            this._setBrightness(sessionPath, name, 0);
    }

    _restore() {
        if (this._saved.size === 0)
            return;

        let sessionPath;
        try {
            sessionPath = this._getActiveSessionPath();
        } catch (e) {
            console.warn(`lid-streaming: cannot find active session: ${e.message}`);
            return;
        }

        const remaining = new Map();
        for (const [name, value] of this._saved) {
            if (!this._setBrightness(sessionPath, name, value))
                remaining.set(name, value);
        }

        this._saved = remaining;
        if (this._saved.size === 0)
            this._removeState();
        else
            this._saveState();
    }

    _loadState() {
        const saved = new Map();

        if (!GLib.file_test(STATE_FILE, GLib.FileTest.EXISTS))
            return saved;

        try {
            const [ok, contents] = GLib.file_get_contents(STATE_FILE);
            if (!ok)
                return saved;
            const data = new TextDecoder().decode(contents);
            for (const line of data.split('\n')) {
                const match = /^([A-Za-z0-9_.-]+)=([0-9]+)$/.exec(line);
                if (match)
                    saved.set(match[1], Number.parseInt(match[2], 10));
            }
        } catch (e) {
            console.warn(`lid-streaming: cannot load backlight state: ${e.message}`);
        }

        return saved;
    }

    _saveState() {
        try {
            GLib.mkdir_with_parents(STATE_DIR, 0o700);
            const data = [...this._saved]
                .map(([name, value]) => `${name}=${value}`)
                .join('\n');
            GLib.file_set_contents(STATE_FILE, `${data}\n`);
            GLib.chmod(STATE_FILE, 0o600);
        } catch (e) {
            console.warn(`lid-streaming: cannot save backlight state: ${e.message}`);
        }
    }

    _removeState() {
        try {
            GLib.unlink(STATE_FILE);
        } catch (e) {
            // Missing state already represents a fully restored backlight.
        }
    }
}

function parseArguments() {
    let inhibitOnly = false;
    let readyToken = null;

    for (let index = 0; index < ARGV.length; index++) {
        const argument = ARGV[index];
        if (argument === '--handover' || argument === '--ready-token') {
            if (index + 1 >= ARGV.length)
                throw new Error(`${argument} requires a token`);
            const token = ARGV[++index];
            if (!/^[A-Za-z0-9_.-]{1,128}$/.test(token))
                throw new Error('invalid readiness token');
            if (readyToken !== null)
                throw new Error('only one readiness mode may be selected');
            readyToken = token;
            inhibitOnly = argument === '--handover';
        } else {
            throw new Error(`unknown argument: ${argument}`);
        }
    }

    return {inhibitOnly, readyToken};
}

function writeReady(token) {
    if (token === null)
        return;
    GLib.mkdir_with_parents(STATE_DIR, 0o700);
    GLib.file_set_contents(READY_FILE, `${token}\n`);
    GLib.chmod(READY_FILE, 0o600);
}

function clearReady(token) {
    if (token === null)
        return;

    try {
        const [ok, contents] = GLib.file_get_contents(READY_FILE);
        if (ok && new TextDecoder().decode(contents).trim() === token)
            GLib.unlink(READY_FILE);
    } catch (e) {
        // Another process may already have removed or replaced the marker.
    }
}

const {inhibitOnly, readyToken} = parseArguments();
const controller = new LidBacklightController(inhibitOnly);
const loop = new GLib.MainLoop(null, false);
const signalIds = [SIGINT, SIGTERM].map(signal =>
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal, () => {
        loop.quit();
        return GLib.SOURCE_REMOVE;
    }));

try {
    controller.start();
    // The updater waits for this marker. It is written only after the
    // inhibitor(s), lid subscription, and initial lid synchronisation exist.
    writeReady(readyToken);
    loop.run();
} finally {
    clearReady(readyToken);
    for (const id of signalIds) {
        if (GLib.main_context_default().find_source_by_id(id))
            GLib.source_remove(id);
    }
    controller.stop();
}
