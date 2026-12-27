import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';

const LOG_PREFIX = '[macos-control-center]';
const HOST_STYLE_CLASS = 'macos-control-center-host';
const READY_POLL_MS = 100;
const READY_TIMEOUT_US = 15 * GLib.USEC_PER_SEC;

// Geometry: panel width 312px border-box -> 286px content width (12px padding
// + 1px border on each side); 4 columns, 64px rows, 8px gap -> 65.5px columns.
// macOS 26 (Tahoe) Control Center layout, measured from the release UI:
//   row 0:  [ Wi-Fi pill 2x1 ] [ Media card 2x2 ]
//   row 1:  [ Bluetooth 2x1  ] [   (media)       ]
//   row 2:  [ AirDrop 2x1 ] [Airplane] [Night Light]
//   row 3:  [ Dark ] [ Screenshot ] [ Focus pill 2x1 ]
// followed by: Display card, Sound card, system round row (Screenshot,
// Settings, Lock, Power) inside the SystemItem, then the Edit Controls pill.
const GRID_COLUMNS = 4;
const GRID_ROWS = 4;
const GRID_CELL_HEIGHT = 64;
const GRID_GAP = 8;
const GRID_WIDTH = 286;
const GRID_HEIGHT =
    GRID_ROWS * GRID_CELL_HEIGHT + (GRID_ROWS - 1) * GRID_GAP;

const GRID_SLOTS = Object.freeze({
    wifi: {col: 0, row: 0, colSpan: 2, rowSpan: 1},
    media: {col: 2, row: 0, colSpan: 2, rowSpan: 2},
    bluetooth: {col: 0, row: 1, colSpan: 2, rowSpan: 1},
    airdrop: {col: 0, row: 2, colSpan: 2, rowSpan: 1},
    airplane: {col: 2, row: 2, colSpan: 1, rowSpan: 1},
    'night-light': {col: 3, row: 2, colSpan: 1, rowSpan: 1},
    'dark-style': {col: 0, row: 3, colSpan: 1, rowSpan: 1},
    screenshot: {col: 1, row: 3, colSpan: 1, rowSpan: 1},
    focus: {col: 2, row: 3, colSpan: 2, rowSpan: 1},
});


// Vertical order and spacing for full-width sections below the 4x4 grid.
const SECTION_ORDER = Object.freeze([
    'brightness',
    'sound',
    'system',
    'edit',
]);
const SECTION_GAPS = Object.freeze({
    brightness: 8,
    sound: 8,
    system: 8,
    edit: 6,
});

// Visual presentation for the native toggles placed in the 4x4 grid.
// Pills carry a white circular badge when ON; round tiles show a bare glyph.
const TOGGLE_PRESENTATION = Object.freeze({
    wifi: {
        assetStem: 'wifi',
        title: 'Wi-Fi',
        subtitleMode: 'connectivity',
        badgeSize: 40,
        iconSize: 21,
        activeAsset: 'wifi-blue.svg',
        shape: 'pill',
    },
    bluetooth: {
        assetStem: 'bt',
        title: 'Bluetooth',
        subtitleMode: 'connectivity',
        badgeSize: 40,
        iconSize: 21,
        activeAsset: 'bt-blue.svg',
        shape: 'pill',
    },
    'dark-style': {
        assetStem: 'contrast',
        title: null,
        subtitleMode: null,
        badgeSize: 44,
        iconSize: 24,
        activeAsset: 'contrast-dark.svg',
        shape: 'round',
        accessibleName: 'Dark Style',
    },
    focus: {
        assetStem: 'moon',
        title: 'Focus',
        subtitleMode: null,
        badgeSize: 40,
        iconSize: 21,
        activeAsset: 'moon-focus.svg',
        shape: 'pill',
    },
    airplane: {
        assetStem: 'airplane',
        title: null,
        subtitleMode: null,
        badgeSize: 44,
        iconSize: 24,
        activeAsset: 'airplane-orange.svg',
        shape: 'round',
        accessibleName: 'Airplane Mode',
    },
    'night-light': {
        assetStem: 'nightlight',
        title: null,
        subtitleMode: null,
        badgeSize: 44,
        iconSize: 24,
        activeAsset: 'nightlight-orange.svg',
        shape: 'round',
        accessibleName: 'Night Light',
    },
});

const FOCUS_RING_OFFSET = 2;
const FOCUS_RING_WIDTH = 2;
const FOCUS_RING_EXPAND = FOCUS_RING_OFFSET + FOCUS_RING_WIDTH;

// Shared icon sizing for the HTML-spec stroke icons. The SVGs use the same
// 24px viewBox and 2px round stroke convention as the HTML symbols.
const ON_STYLE_CLASS = 'macos-cc-on';
const CHEVRON_SIZE = 14;
const FOOTER_ICON_SIZE = 20;
const SLIDER_ICON_SIZE = 18;

const SLIDER_PRESENTATION = Object.freeze({
    brightness: {
        title: 'Display',
        start: 'sun-small.svg',
        end: 'sun.svg',
    },
    sound: {
        title: 'Sound',
        start: 'spk.svg',
        end: 'spk3.svg',
    },
});

const EDIT_PRESENTATION = Object.freeze({
    title: 'Edit Controls',
    desktopId: 'org.gnome.Settings.desktop',
});

const HOVER_SCALE = 1.025;
const PRESS_SCALE = 0.97;
const HOVER_DURATION_MS = 150;
const PRESS_DURATION_MS = 80;

const FOOTER_PRESENTATION = Object.freeze({
    screenshot: 'shot.svg',
    settings: 'settings.svg',
    lock: 'lock.svg',
    power: 'power.svg',
});

// HTML media card assets and control opacities (rgba(255,255,255,.55) for
// prev/next and .85 for play/pause).
const MEDIA_PRESENTATION = Object.freeze({
    idleText: 'Not Playing',
    artSize: 48,
    prevAsset: 'media-prev.svg',
    nextAsset: 'media-next.svg',
    playAsset: 'media-play.svg',
    pauseAsset: 'media-pause.svg',
    iconSize: 22,
    prevNextOpacity: 178,
    playOpacity: 255,
});

// Marquee timings for overflowing media title/artist lines.
const MARQUEE_START_DELAY_MS = 1500;
const MARQUEE_END_DELAY_MS = 1500;
const MARQUEE_GAP_MS = 500;
const MARQUEE_SPEED_PX_PER_SEC = 28;

const AIRDROP_PRESENTATION = Object.freeze({
    title: 'AirDrop',
    desktopId: 'localsend_app.desktop',
    installedSubtitle: 'LocalSend',
    runningSubtitle: 'Running',
    missingSubtitle: 'Not installed',
    iconAsset: 'airdrop-white.svg',
    activeAsset: 'airdrop-blue.svg',
    badgeSize: 40,
    iconSize: 21,
});

// Allocates a line label either constrained to the clip width (ellipsized) or
// at its natural width so translation-x can scroll it inside the clipped box.
const MediaLineLayout = GObject.registerClass(
class MediaLineLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width(container, forHeight) {
        // The clip itself never contributes natural label width to the card,
        // so hidden or closed layouts cannot expand past the grid column.
        return [0, 0];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const child = container.get_first_child();
        if (!child)
            return [0, 0];
        const [, naturalHeight] = child.get_preferred_height(forWidth);
        return [naturalHeight, naturalHeight];
    }

    vfunc_allocate(container, box) {
        const child = container.get_first_child();
        if (!child)
            return;

        const boxWidth = box.get_width();
        const boxHeight = box.get_height();
        const [, naturalWidth] = child.get_preferred_width(-1);
        const useNatural = container._useNaturalWidth === true;
        const childWidth = useNatural
            ? Math.max(boxWidth, naturalWidth)
            : boxWidth;
        const preferredHeight = child.get_preferred_height(childWidth);
        const childHeight = Math.min(
            boxHeight, preferredHeight?.[1] ?? boxHeight);

        const childBox = new Clutter.ActorBox();
        childBox.set_origin(
            box.x1, box.y1 + Math.max(0, (boxHeight - childHeight) / 2));
        childBox.set_size(childWidth, childHeight);
        child.allocate(childBox);
    }
});

const MutableSlotMeta = GObject.registerClass({
    Properties: {
        role: GObject.ParamSpec.string(
            'role', null, null,
            GObject.ParamFlags.READWRITE,
            ''),
    },
}, class MutableSlotMeta extends Clutter.LayoutMeta {});

const MacControlCenterLayout = GObject.registerClass(
class MacControlCenterLayout extends Clutter.LayoutManager {
    _init(overlay, params = {}) {
        super._init(params);
        this._overlay = overlay;
        this._focusRole = '';
    }

    setFocusRole(role) {
        if (this._focusRole === role)
            return;
        this._focusRole = role;
        this.layout_changed();
    }

    _getRole(container, child) {
        const meta = this.get_child_meta(container, child);
        return meta?.role ?? '';
    }

    _findSectionChild(container, role) {
        for (const child of container) {
            if (this._getRole(container, child) === role)
                return child;
        }
        return null;
    }

    _hasOpenMenu(child) {
        return Boolean(child?.menu?.actor?.visible);
    }

    vfunc_get_child_meta_type() {
        return MutableSlotMeta.$gtype;
    }

    vfunc_get_preferred_width(_container, _forHeight) {
        return [GRID_WIDTH, GRID_WIDTH];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const [, overlayHeight] = this._overlay.get_preferred_height(forWidth);
        let height = GRID_HEIGHT + overlayHeight;

        for (const role of SECTION_ORDER) {
            const child = this._findSectionChild(container, role);
            if (!child || !child.visible)
                continue;

            const [, naturalHeight] = child.get_preferred_height(forWidth);
            height += (SECTION_GAPS[role] ?? 8) + naturalHeight;
        }

        return [height, height];
    }

    vfunc_allocate(container, box) {
        const width = box.get_width();
        const [, overlayHeight] = this._overlay.get_preferred_height(width);

        this._overlay.allocate_available_size(0, 0, width, overlayHeight);

        const isRtl = container.text_direction === Clutter.TextDirection.RTL;
        const colWidth =
            (GRID_WIDTH - (GRID_COLUMNS - 1) * GRID_GAP) / GRID_COLUMNS;

        const rowOpenMenu = new Array(GRID_ROWS).fill(false);
        const gridChildren = [];
        const allocatedBoxes = new Map();

        for (const child of container) {
            const role = this._getRole(container, child);
            const slot = GRID_SLOTS[role];
            if (!slot || !child.visible)
                continue;

            gridChildren.push({child, slot});
            if (this._hasOpenMenu(child))
                rowOpenMenu[slot.row] = true;
        }

        const childBox = new Clutter.ActorBox();
        let y = box.y1;

        for (let row = 0; row < GRID_ROWS; row++) {
            for (const {child, slot} of gridChildren) {
                if (slot.row !== row)
                    continue;

                let col = slot.col;
                if (isRtl)
                    col = GRID_COLUMNS - (slot.col + slot.colSpan);

                const x = box.x1 + col * (colWidth + GRID_GAP);
                const childWidth =
                    slot.colSpan * colWidth + (slot.colSpan - 1) * GRID_GAP;
                const childHeight =
                    slot.rowSpan * GRID_CELL_HEIGHT +
                    (slot.rowSpan - 1) * GRID_GAP;

                childBox.set_origin(x, y);
                childBox.set_size(childWidth, childHeight);
                child.allocate(childBox);
                allocatedBoxes.set(
                    this._getRole(container, child),
                    {x, y, width: childWidth, height: childHeight});
            }

            y += GRID_CELL_HEIGHT;
            if (row < GRID_ROWS - 1)
                y += GRID_GAP;
            if (rowOpenMenu[row])
                y += overlayHeight;
        }

        for (const role of SECTION_ORDER) {
            const child = this._findSectionChild(container, role);
            if (!child || !child.visible)
                continue;

            y += SECTION_GAPS[role] ?? 8;
            const [, naturalHeight] = child.get_preferred_height(width);

            let childWidth = width;
            let childX = box.x1;
            if (role === 'edit') {
                const [, naturalWidth] = child.get_preferred_width(width);
                childWidth = Math.min(width, naturalWidth);
                childX = box.x1 + Math.max(0, (width - childWidth) / 2);
            }

            childBox.set_origin(childX, y);
            childBox.set_size(childWidth, naturalHeight);
            child.allocate(childBox);

            y += naturalHeight;
            if (this._hasOpenMenu(child))
                y += overlayHeight;
        }

        const ring = this._findSectionChild(container, 'focus-ring');
        if (ring?.visible && this._focusRole) {
            const target = allocatedBoxes.get(this._focusRole);
            if (target) {
                childBox.set_origin(
                    target.x - FOCUS_RING_EXPAND,
                    target.y - FOCUS_RING_EXPAND);
                childBox.set_size(
                    target.width + 2 * FOCUS_RING_EXPAND,
                    target.height + 2 * FOCUS_RING_EXPAND);
                ring.allocate(childBox);
            }
        }
    }
});

/**
 * Captures reversible mutations in order and rolls them back in reverse order.
 * Every undo callback is isolated so one failure cannot prevent the rest of
 * the native Quick Settings state from being restored.
 */
class MutationJournal {
    constructor() {
        this._entries = [];
    }

    add(label, undo) {
        if (typeof undo !== 'function')
            throw new Error(`Invalid undo callback for ${label}`);
        this._entries.push({label, undo});
    }

    rollback() {
        const entries = this._entries.splice(0).reverse();
        for (const {label, undo} of entries) {
            try {
                undo();
            } catch (e) {
                console.error(`${LOG_PREFIX} rollback failed (${label}): ${e}`);
            }
        }
    }
}

export default class MacOSControlCenterExtension extends Extension {
    enable() {
        try {
            if (this._active) {
                console.warn(`${LOG_PREFIX} enable called while already active; restoring first`);
                this._restore();
            }

            this._journal = new MutationJournal();
            this._signals = [];
            this._waitId = 0;
            this._active = true;
            this._ready = false;
            this._focusViaKeyboard = false;
            this._waitStartUs = GLib.get_monotonic_time();
            this._mediaLines = null;
            this._mediaMarqueeId = 0;
            this._animationsSettings = null;
            this._hoverControllers = [];
            this._quickSettingsMenu = null;
            this._mediaTrackKey = '';
            this._mediaArtUrl = '';
            this._overviewDashPatch = null;

            this._patchOverviewDash();
            console.log(`${LOG_PREFIX} enabled; waiting for native Quick Settings`);

            this._waitId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                READY_POLL_MS,
                () => this._pollState());
        } catch (e) {
            console.error(`${LOG_PREFIX} enable failed: ${e}`);
            this._restore();
        }
    }

    disable() {
        try {
            console.log(`${LOG_PREFIX} disabling`);
            this._restore();
            console.log(`${LOG_PREFIX} disabled; native Quick Settings restored`);
        } catch (e) {
            console.error(`${LOG_PREFIX} disable failed: ${e}`);
        }
    }

    _getQuickSettings() {
        const panel = Main.panel?.statusArea?.quickSettings;
        if (!panel?.menu?.box || !panel.menu._grid || !panel.menu._overlay)
            return null;
        return panel;
    }

    _isReady(panel) {
        return Boolean(
            panel._system &&
            panel._volumeOutput &&
            panel._volumeInput &&
            panel._brightness &&
            panel._darkMode &&
            panel._doNotDisturb &&
            panel._network !== undefined &&
            panel._bluetooth !== undefined);
    }

    _pollState() {
        try {
            if (!this._active) {
                this._waitId = 0;
                return GLib.SOURCE_REMOVE;
            }

            const panel = this._getQuickSettings();
            if (panel && this._isReady(panel)) {
                this._waitId = 0;
                this._onReady(panel);
                return GLib.SOURCE_REMOVE;
            }

            const elapsed = GLib.get_monotonic_time() - this._waitStartUs;
            if (elapsed >= READY_TIMEOUT_US) {
                this._waitId = 0;
                console.error(`${LOG_PREFIX} timed out waiting for native Quick Settings; aborting without changes`);
                this._restore();
                return GLib.SOURCE_REMOVE;
            }

            return GLib.SOURCE_CONTINUE;
        } catch (e) {
            this._waitId = 0;
            console.error(`${LOG_PREFIX} readiness poll failed: ${e}`);
            this._restore();
            return GLib.SOURCE_REMOVE;
        }
    }

    _onReady(panel) {
        try {
            if (!this._active) {
                this._restore();
                return;
            }

            const {box} = panel.menu;
            if (!box.has_style_class_name(HOST_STYLE_CLASS)) {
                box.add_style_class_name(HOST_STYLE_CLASS);
                this._journal.add(
                    `remove .${HOST_STYLE_CLASS}`,
                    () => box.remove_style_class_name(HOST_STYLE_CLASS));
            }

            this._patchOverviewDash();
            this._applyLayout(panel);
            this._ready = true;
            console.log(`${LOG_PREFIX} ready; fixed Quick Settings layout applied`);
        } catch (e) {
            console.error(`${LOG_PREFIX} setup failed: ${e}`);
            this._restore();
        }
    }

    _isPlaceholderChild(child) {
        return child?.constructor?.$gtype?.name === 'ClutterActor';
    }

    _connectSignal(owner, id, label) {
        if (!owner || !id)
            return;
        this._signals.push({owner, id, label});
    }

    _disconnectSignalEntry(entry) {
        if (!entry)
            return;
        if (entry.owner && entry.id) {
            try {
                entry.owner.disconnect(entry.id);
            } catch (e) {
                if (this._active)
                    console.error(`${LOG_PREFIX} failed to disconnect ${entry.label}: ${e}`);
            }
        }
    }

    _removeConnectedSignals(owner) {
        const signals = this._signals;
        if (!owner || !Array.isArray(signals))
            return;
        for (let i = signals.length - 1; i >= 0; i--) {
            if (signals[i].owner !== owner)
                continue;
            const [entry] = signals.splice(i, 1);
            this._disconnectSignalEntry(entry);
        }
    }

    _collectOverviewDashIcons(dash) {
        const icons = [];
        const add = icon => {
            if (icon && !icons.includes(icon))
                icons.push(icon);
        };

        try {
            for (const child of dash?._box?.get_children?.() ?? [])
                add(child?.child?._delegate?.icon);
            add(dash?._showAppsIcon?.icon);
        } catch (e) {
            if (this._active)
                console.error(`${LOG_PREFIX} overview dash icon scan failed: ${e}`);
        }
        return icons;
    }

    _patchOverviewDash() {
        if (this._overviewDashPatch)
            return;

        const dash = Main.overview?.dash;
        if (!dash || typeof dash._adjustIconSize !== 'function')
            return;

        // Compatibility wrapper only matters when the opt-in magic-lamp
        // extension calls Main.overview.dash._redisplay() while the stock dash
        // still has icons without a texture. It couples control-center to that
        // third-party interaction; default installs use native minimize.
        const original = dash._adjustIconSize;
        const extension = this;
        const wrapped = function (...args) {
            for (const icon of extension._collectOverviewDashIcons(this)) {
                if (icon.icon)
                    continue;
                try {
                    if (typeof icon.update === 'function')
                        icon.update();
                    else if (typeof icon._createIconTexture === 'function')
                        icon._createIconTexture(icon.iconSize);
                } catch (e) {
                    if (extension._active)
                        console.error(`${LOG_PREFIX} overview dash icon init failed: ${e}`);
                }
            }

            try {
                return original.apply(this, args);
            } catch (e) {
                if (extension._active)
                    console.error(`${LOG_PREFIX} guarded overview dash resize failed: ${e}`);
                return undefined;
            }
        };

        try {
            dash._adjustIconSize = wrapped;
            this._overviewDashPatch = {dash, original, wrapped};
        } catch (e) {
            console.error(`${LOG_PREFIX} failed to patch overview dash compatibility: ${e}`);
        }
    }

    _restoreOverviewDashPatch() {
        const patch = this._overviewDashPatch;
        this._overviewDashPatch = null;
        if (!patch)
            return;
        try {
            if (patch.dash._adjustIconSize === patch.wrapped)
                patch.dash._adjustIconSize = patch.original;
        } catch (e) {
            console.error(`${LOG_PREFIX} failed to restore overview dash compatibility: ${e}`);
        }
    }

    _applyLayout(panel) {
        const menu = panel.menu;
        const grid = menu._grid;
        this._quickSettingsMenu = menu;
        this._initAnimationsSettings(menu.box);
        const originalLayout = grid.layout_manager;
        const layout = new MacControlCenterLayout(menu._overlay);

        grid.layout_manager = layout;
        this._journal.add(
            'restore native Quick Settings layout manager',
            () => {
                grid.layout_manager = originalLayout;
            });

        const assignments = [
            ['wifi', panel._network?._wirelessToggle],
            ['bluetooth', panel._bluetooth?.quickSettingsItems?.[0]],
            ['airplane', panel._rfkill?.quickSettingsItems?.[0]],
            ['night-light', panel._nightLight?.quickSettingsItems?.[0]],
            ['dark-style', panel._darkMode?.quickSettingsItems?.[0]],
            ['focus', panel._doNotDisturb?.quickSettingsItems?.[0]],
            ['brightness', panel._brightness?.quickSettingsItems?.[0]],
            ['sound', panel._volumeOutput?.quickSettingsItems?.[0]],
            ['system', panel._system?.quickSettingsItems?.[0]],
        ];

        const mappedChildren = new Set();
        const roleActors = new Map();

        for (const [role, child] of assignments) {
            if (!child || child.get_parent() !== grid)
                continue;

            mappedChildren.add(child);
            roleActors.set(role, child);
            layout.child_set_property(grid, child, 'role', role);

            const roleClass = `macos-cc-role-${role}`;
            if (!child.has_style_class_name(roleClass)) {
                child.add_style_class_name(roleClass);
                this._journal.add(
                    `remove .${roleClass}`,
                    () => {
                        if (child)
                            child.remove_style_class_name(roleClass);
                    });
            }
        }

        const airdrop = this._createAirDropTile(grid, layout, menu);
        mappedChildren.add(airdrop);
        roleActors.set('airdrop', airdrop);

        // Tahoe grid row 3: [Dark] [Screenshot] [Focus pill]. Move the native
        // ScreenshotItem out of SystemItem into the free grid slot so it keeps
        // its native action and menu behaviour; restore it on disable.
        const system = roleActors.get('system');
        if (system) {
            const shot = this._findScreenshotItem(system);
            const shotParent = shot?.get_parent?.() ?? null;
            if (shot && shotParent && shotParent === (system.child ?? system.get_child?.())) {
                const shotIndex = shotParent.get_children().indexOf(shot);
                shotParent.remove_child(shot);
                grid.add_child(shot);
                layout.child_set_property(grid, shot, 'role', 'screenshot');
                shot.add_style_class_name('macos-cc-role-screenshot');
                mappedChildren.add(shot);
                roleActors.set('screenshot', shot);
                this._journal.add(
                    'restore screenshot item to SystemItem',
                    () => {
                        try {
                            shot.remove_style_class_name('macos-cc-role-screenshot');
                            if (shot.get_parent() === grid)
                                grid.remove_child(shot);
                            if (shotParent) {
                                const idx = Math.min(shotIndex, shotParent.get_children().length);
                                shotParent.insert_child_at_index(shot, idx);
                            }
                        } catch (e) {
                            console.error(`${LOG_PREFIX} screenshot item restore failed: ${e}`);
                        }
                    });
            }
        }

        const editPill = this._createEditPill(grid, layout, menu);
        mappedChildren.add(editPill);
        roleActors.set('edit', editPill);

        for (const [role, child] of roleActors)
            this._anchorSectionMenu(child, role);

        this._applyTogglePresentation(grid, roleActors);
        this._applySliderPresentation(roleActors);
        this._applyFooterPresentation(roleActors);
        mappedChildren.add(this._applyMediaCard(grid, layout, menu));

        // Keep unsupported/extra native items out of the fixed HTML layout while
        // the extension is active; restore their previous visibility on disable.
        const unassignedVisibility = new Map();
        for (const child of grid.get_children()) {
            if (mappedChildren.has(child) || this._isPlaceholderChild(child))
                continue;

            const wasVisible = child.visible;
            unassignedVisibility.set(child, wasVisible);
            if (wasVisible)
                child.hide();

            this._connectSignal(
                child,
                child.connect('notify::visible', () => {
                    try {
                        if (this._active && child.visible)
                            child.hide();
                    } catch (e) {
                        console.error(`${LOG_PREFIX} visibility sync failed: ${e}`);
                    }
                }),
                'unassigned notify::visible');
        }

        if (unassignedVisibility.size > 0) {
            this._journal.add(
                'restore unassigned Quick Settings item visibility',
                () => {
                    for (const [child, wasVisible] of unassignedVisibility) {
                        try {
                            if (child)
                                child.visible = wasVisible;
                        } catch (e) {
                            console.error(`${LOG_PREFIX} visibility restore failed: ${e}`);
                        }
                    }
                });
        }

        this._applyFocusRing(grid, layout, roleActors);
        this._installHoverAnimations(roleActors, menu);

        // Native layout grew the panel when a row's menu opened by reading the
        // overlay height in vfunc_allocate. Re-queue layout on the same changes.
        const queueRelayout = label => () => {
            try {
                if (this._active)
                    grid.queue_relayout();
            } catch (e) {
                console.error(`${LOG_PREFIX} relayout failed (${label}): ${e}`);
            }
        };

        for (const child of grid.get_children()) {
            this._connectSignal(
                child,
                child.connect('notify::visible',
                    queueRelayout('child visibility')),
                'child notify::visible');

            if (child.menu) {
                this._connectSignal(
                    child.menu,
                    child.menu.connect('open-state-changed',
                        queueRelayout('menu open-state')),
                    'item menu open-state-changed');
            }
        }

        this._connectSignal(
            menu._overlay,
            menu._overlay.connect('notify::height',
                queueRelayout('overlay height')),
            'overlay notify::height');

        grid.queue_relayout();
    }

    /**
     * Native QuickToggleMenu binds its Y to sourceActor.y + height. For the
     * footer, sourceActor is ShutdownItem nested inside SystemItem, so moving
     * SystemItem to the bottom slot leaves the menu anchored at the grid top.
     * Bind it to the direct grid child instead, preserving the native menu and
     * its actions while keeping it under the footer row.
     */
    _anchorSectionMenu(section, role) {
        const menu = section?.menu;
        if (!menu?.actor)
            return;

        let constraints = [];
        try {
            constraints = menu.actor.get_constraints?.() ?? [];
        } catch (e) {
            console.error(`${LOG_PREFIX} ${role} menu constraint read failed: ${e}`);
            return;
        }

        for (const constraint of constraints) {
            try {
                if (constraint?.coordinate !== Clutter.BindCoordinate.Y)
                    continue;

                const source = constraint.source;
                if (!source || source === section)
                    continue;

                // Only retarget the native menu anchor when it points inside
                // this section (ShutdownItem inside SystemItem); direct grid
                // children such as Wi-Fi and sliders already bind correctly.
                let current = source;
                let isDescendant = false;
                while (current) {
                    if (current === section) {
                        isDescendant = true;
                        break;
                    }
                    current = current.get_parent?.();
                }
                if (!isDescendant)
                    continue;

                const originalSource = source;
                const originalOffset = constraint.offset;
                constraint.source = section;

                this._journal.add(
                    `restore ${role} menu anchor source`,
                    () => {
                        try {
                            constraint.source = originalSource;
                            constraint.offset = originalOffset;
                        } catch (e) {
                            console.error(`${LOG_PREFIX} ${role} menu anchor restore failed: ${e}`);
                        }
                    });

                const syncOffset = () => {
                    try {
                        if (constraint.source === section && section.height > 0)
                            constraint.offset = section.height;
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} menu anchor offset failed: ${e}`);
                    }
                };
                syncOffset();
                this._connectSignal(
                    section,
                    section.connect('notify::height', syncOffset),
                    `${role} menu anchor height`);
            } catch (e) {
                console.error(`${LOG_PREFIX} ${role} menu anchor setup failed: ${e}`);
            }
        }
    }

    _getIconFile(name) {
        const basePath = this.path ?? this.dir?.get_path?.();
        if (!basePath)
            throw new Error('cannot resolve extension path for icons');
        return Gio.File.new_for_path(
            GLib.build_filenamev([basePath, 'icons', name]));
    }

    _applyTogglePresentation(grid, roleActors) {
        for (const [role, config] of Object.entries(TOGGLE_PRESENTATION)) {
            const child = roleActors.get(role);
            if (child)
                this._setupToggle(child, role, config);
        }
    }

    _setupToggle(child, role, config) {
        const isMenu = child.has_style_class_name('quick-toggle-has-menu');
        let toggle = child;
        let outerBox = null;
        let separator = null;
        let menuButton = null;

        if (isMenu) {
            outerBox = child._box;
            const outerChildren = outerBox?.get_children?.() ?? [];
            [toggle, separator, menuButton] = outerChildren;
            if (!toggle || !separator || !menuButton)
                throw new Error(`unexpected menu toggle structure for ${role}`);
        }

        if (!toggle?._box || !toggle._icon || !toggle._title ||
            !toggle._subtitle) {
            throw new Error(`unexpected native toggle structure for ${role}`);
        }

        const titleBox = toggle._title.get_parent();
        if (!titleBox)
            throw new Error(`missing title box for ${role}`);

        // 1. Circular badge carrying the exact HTML SVG icon.
        const badge = new St.Bin({
            style_class: config.shape === 'square'
                ? 'macos-cc-badge macos-cc-badge-square'
                : 'macos-cc-badge',
            width: config.badgeSize,
            height: config.badgeSize,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const badgeIcon = new St.Icon({
            style_class: 'macos-cc-badge-icon',
            icon_size: config.iconSize,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        badge.set_child(badgeIcon);
        toggle._box.insert_child_at_index(badge, 0);
        this._journal.add(
            `remove ${role} badge`,
            () => {
                try {
                    if (badge.get_parent())
                        badge.get_parent().remove_child(badge);
                    badge.destroy();
                } catch (e) {
                    console.error(`${LOG_PREFIX} ${role} badge restore failed: ${e}`);
                }
            });

        const activeFile = this._getIconFile(config.activeAsset);
        const inactiveFile = this._getIconFile(`${config.assetStem}-white.svg`);
        const syncCheckedState = () => {
            try {
                const isOn = Boolean(child.checked);
                const file = isOn ? activeFile : inactiveFile;
                badgeIcon.gicon = new Gio.FileIcon({file});

                // Make the badge state explicit instead of relying only on
                // St's :checked pseudo-class, so every toggle (including the
                // one-way bound Bluetooth toggle) switches identically.
                if (isOn)
                    child.add_style_class_name(ON_STYLE_CLASS);
                else
                    child.remove_style_class_name(ON_STYLE_CLASS);
            } catch (e) {
                console.error(`${LOG_PREFIX} ${role} checked state update failed: ${e}`);
            }
        };
        syncCheckedState();
        this._journal.add(
            `remove ${role} on class`,
            () => {
                try {
                    child?.remove_style_class_name(ON_STYLE_CLASS);
                } catch (e) {
                    console.error(`${LOG_PREFIX} ${role} on class restore failed: ${e}`);
                }
            });
        this._connectSignal(
            child,
            child.connect('notify::checked', syncCheckedState),
            `${role} checked state`);

        if (menuButton) {
            this._replaceButtonIcon(
                menuButton,
                'chevron.svg',
                CHEVRON_SIZE,
                'macos-cc-chevron',
                `${role} menu chevron`);
        }

        // 2. Replace the native icon and text children with exact HTML visuals,
        // keeping all native state and click handling intact.
        const nativeIcon = toggle._icon;
        const nativeIconVisible = nativeIcon.visible;
        nativeIcon.hide();
        this._connectSignal(
            nativeIcon,
            nativeIcon.connect('notify::visible', () => {
                try {
                    if (this._active && nativeIcon.visible)
                        nativeIcon.hide();
                } catch (e) {
                    console.error(`${LOG_PREFIX} ${role} icon visibility sync failed: ${e}`);
                }
            }),
            `${role} native icon visibility`);
        this._journal.add(
            `restore ${role} native icon`,
            () => {
                try {
                    if (nativeIcon)
                        nativeIcon.visible = nativeIconVisible;
                } catch (e) {
                    console.error(`${LOG_PREFIX} ${role} native icon restore failed: ${e}`);
                }
            });

        if (config.shape === 'round' || config.shape === 'square') {
            const previous = {
                xExpand: toggle._box.x_expand,
                xAlign: toggle._box.x_align,
                yAlign: toggle._box.y_align,
            };
            toggle._box.x_expand = false;
            toggle._box.x_align = Clutter.ActorAlign.CENTER;
            toggle._box.y_align = Clutter.ActorAlign.CENTER;
            this._journal.add(
                `restore ${role} box alignment`,
                () => {
                    try {
                        toggle._box.x_expand = previous.xExpand;
                        toggle._box.x_align = previous.xAlign;
                        toggle._box.y_align = previous.yAlign;
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} box alignment restore failed: ${e}`);
                    }
                });
        }

        if (config.accessibleName) {
            const previousName = child.accessible_name;
            child.accessible_name = config.accessibleName;
            this._journal.add(
                `restore ${role} accessible name`,
                () => {
                    try {
                        if (child)
                            child.accessible_name = previousName;
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} accessible name restore failed: ${e}`);
                    }
                });
        }

        const nativeTitle = toggle._title;
        const nativeSubtitle = toggle._subtitle;
        const titleWasVisible = nativeTitle.visible;

        for (const [actor, label] of [
            [nativeTitle, 'native title'],
            [nativeSubtitle, 'native subtitle'],
        ]) {
            actor.hide();
            this._connectSignal(
                actor,
                actor.connect('notify::visible', () => {
                    try {
                        if (this._active && actor.visible)
                            actor.hide();
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} ${label} visibility sync failed: ${e}`);
                    }
                }),
                `${role} ${label} visibility`);
        }

        this._journal.add(
            `restore ${role} native labels`,
            () => {
                try {
                    if (nativeTitle)
                        nativeTitle.visible = titleWasVisible;
                    if (nativeSubtitle) {
                        nativeSubtitle.visible =
                            child.subtitle !== null && child.subtitle !== undefined;
                    }
                } catch (e) {
                    console.error(`${LOG_PREFIX} ${role} native labels restore failed: ${e}`);
                }
            });

        let customTitle = null;
        if (config.title) {
            customTitle = new St.Label({
                style_class: 'macos-cc-title',
                text: config.title,
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
            });
            customTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            titleBox.insert_child_at_index(customTitle, 0);
            this._journal.add(
                `remove ${role} custom title`,
                () => {
                    try {
                        if (customTitle.get_parent())
                            customTitle.get_parent().remove_child(customTitle);
                        customTitle.destroy();
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} custom title restore failed: ${e}`);
                    }
                });
        }

        if (config.subtitleMode === 'connectivity') {
            const customSubtitle = new St.Label({
                style_class: 'macos-cc-subtitle',
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
            });
            customSubtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            titleBox.insert_child_at_index(customSubtitle, customTitle ? 1 : 0);
            this._journal.add(
                `remove ${role} custom subtitle`,
                () => {
                    try {
                        if (customSubtitle.get_parent())
                            customSubtitle.get_parent().remove_child(customSubtitle);
                        customSubtitle.destroy();
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} custom subtitle restore failed: ${e}`);
                    }
                });

            const updateSubtitle = () => {
                try {
                    let text = null;
                    if (!child.checked)
                        text = 'Off';
                    else
                        text = child.subtitle || 'On';
                    customSubtitle.text = text ?? '';
                    customSubtitle.visible = Boolean(text);
                } catch (e) {
                    console.error(`${LOG_PREFIX} ${role} subtitle update failed: ${e}`);
                }
            };
            updateSubtitle();
            this._connectSignal(
                child,
                child.connect('notify::subtitle', updateSubtitle),
                `${role} subtitle`);
            this._connectSignal(
                child,
                child.connect('notify::checked', updateSubtitle),
                `${role} checked subtitle`);
        }
    }

    /**
     * Replace a button's icon child with a bundled, pre-colored SVG while
     * keeping the native button actor, focus, accessible name and actions.
     * The original child actor is restored on disable.
     */
    _replaceButtonIcon(button, assetName, size, styleClass, label) {
        if (!button)
            return null;

        const originalChild = button.get_child?.() ?? button.child ?? null;
        let customIcon = null;
        try {
            customIcon = new St.Icon({
                style_class: styleClass,
                gicon: new Gio.FileIcon({file: this._getIconFile(assetName)}),
                icon_size: size,
                x_expand: false,
                y_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            button.set_child(customIcon);
            this._journal.add(
                `restore ${label}`,
                () => {
                    try {
                        if (originalChild) {
                            button.set_child(originalChild);
                            if (customIcon && !customIcon.get_parent())
                                customIcon.destroy();
                        } else {
                            button.set_child(null);
                            customIcon?.destroy();
                        }
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${label} restore failed: ${e}`);
                    }
                });
        } catch (e) {
            console.error(`${LOG_PREFIX} ${label} replace failed: ${e}`);
            try {
                if (customIcon && !customIcon.get_parent())
                    customIcon.destroy();
            } catch (_) {
                // Ignore cleanup errors; the native icon was not replaced.
            }
            return null;
        }
        return customIcon;
    }

    _applySliderPresentation(roleActors) {
        for (const [role, config] of Object.entries(SLIDER_PRESENTATION)) {
            const child = roleActors.get(role);
            if (!child)
                continue;

            try {
                const box = child.child ?? child.get_child?.() ?? null;
                if (!box || !child._iconButton || !child._menuButton) {
                    console.error(`${LOG_PREFIX} ${role} unexpected slider structure; skipping icons`);
                    continue;
                }

                const cardClass = 'macos-cc-slider-card';
                if (!child.has_style_class_name(cardClass)) {
                    child.add_style_class_name(cardClass);
                    this._journal.add(
                        `remove ${role} slider card class`,
                        () => {
                            try {
                                child?.remove_style_class_name(cardClass);
                            } catch (e) {
                                console.error(`${LOG_PREFIX} ${role} slider card class restore failed: ${e}`);
                            }
                        });
                }

                // Left end icon: exact HTML i-sun / i-spk.
                this._replaceButtonIcon(
                    child._iconButton,
                    config.start,
                    SLIDER_ICON_SIZE,
                    'macos-cc-slider-icon',
                    `${role} start icon`);

                // Right menu button keeps its native action; only its
                // go-next-symbolic child becomes the shared stroke chevron.
                this._replaceButtonIcon(
                    child._menuButton,
                    'chevron.svg',
                    CHEVRON_SIZE,
                    'macos-cc-chevron',
                    `${role} menu chevron`);

                // Right end icon: exact HTML i-sun / i-spk3, separate from the
                // native menu button so both the spec icon and menu affordance
                // remain present when a menu is available.
                const endIcon = new St.Icon({
                    style_class: 'macos-cc-slider-icon',
                    gicon: new Gio.FileIcon({file: this._getIconFile(config.end)}),
                    icon_size: SLIDER_ICON_SIZE,
                    x_expand: false,
                    y_expand: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                const endBin = new St.Bin({
                    style_class: 'macos-cc-slider-end',
                    width: SLIDER_ICON_SIZE,
                    height: SLIDER_ICON_SIZE,
                    x_expand: false,
                    y_expand: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    child: endIcon,
                });
                const children = box.get_children();
                const menuIndex = children.indexOf(child._menuButton);
                box.insert_child_at_index(
                    endBin,
                    menuIndex >= 0 ? menuIndex : children.length);
                this._journal.add(
                    `remove ${role} end icon`,
                    () => {
                        try {
                            if (endBin.get_parent())
                                endBin.get_parent().remove_child(endBin);
                            endBin.destroy();
                        } catch (e) {
                            console.error(`${LOG_PREFIX} ${role} end icon restore failed: ${e}`);
                        }
                    });

                // Add the macOS knob shadow and keep the native handle/event
                // path intact. The shadow is a sibling behind the native slider
                // inside a full-width BinLayout wrapper.
                const slider = child.slider;
                const sliderBin = slider?.get_parent?.() ?? null;
                if (slider && sliderBin && sliderBin.get_parent() === box) {
                    const trackWrap = new St.Widget({
                        style_class: 'macos-cc-slider-track-wrap',
                        layout_manager: new Clutter.BinLayout(),
                        x_expand: true,
                        y_expand: false,
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    const knobShadow = new St.Widget({
                        style_class: 'macos-cc-slider-shadow',
                        width: 24,
                        height: 24,
                        reactive: false,
                        can_focus: false,
                        x_expand: false,
                        y_expand: false,
                        x_align: Clutter.ActorAlign.START,
                        y_align: Clutter.ActorAlign.CENTER,
                    });
                    const binIndex = box.get_children().indexOf(sliderBin);
                    box.remove_child(sliderBin);
                    trackWrap.add_child(knobShadow);
                    trackWrap.add_child(sliderBin);
                    box.insert_child_at_index(trackWrap, binIndex);

                    let dragging = false;
                    let knobActive = false;
                    try {
                        const pivot = knobShadow.get_pivot_point?.();
                        knobShadow.set_pivot_point(0.5, 0.5);
                        this._journal.add(
                            `restore ${role} slider shadow pivot`,
                            () => {
                                try {
                                    knobShadow.set_pivot_point(
                                        pivot?.x ?? 0, pivot?.y ?? 0);
                                } catch (_) {
                                    // Actor may already be destroyed.
                                }
                            });
                    } catch (e) {
                        console.error(`${LOG_PREFIX} ${role} slider shadow pivot failed: ${e}`);
                    }
                    const animateKnobShadow = active => {
                        try {
                            knobShadow.remove_all_transitions();
                            const target = active ? 1.15 : 1;
                            if (!this._animationsEnabled()) {
                                knobShadow.scale_x = target;
                                knobShadow.scale_y = target;
                                return;
                            }
                            knobShadow.ease({
                                scale_x: target,
                                scale_y: target,
                                duration: HOVER_DURATION_MS,
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                            });
                        } catch (e) {
                            console.error(`${LOG_PREFIX} ${role} slider shadow scale failed: ${e}`);
                        }
                    };
                    const syncKnobState = () => {
                        try {
                            if (!slider)
                                return;
                            const active = Boolean(slider.hover || dragging);
                            if (active)
                                slider.add_style_class_name('macos-cc-slider-knob-active');
                            else
                                slider.remove_style_class_name('macos-cc-slider-knob-active');
                            if (active !== knobActive) {
                                knobActive = active;
                                animateKnobShadow(active);
                                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 0, () => {
                                    if (this._active)
                                        syncShadow();
                                    return GLib.SOURCE_REMOVE;
                                });
                            }
                        } catch (e) {
                            console.error(`${LOG_PREFIX} ${role} slider hover state failed: ${e}`);
                        }
                    };
                    const syncShadow = () => {
                        try {
                            const width = slider.width ?? 0;
                            const wrapWidth = trackWrap.width ?? 0;
                            const radius = slider._handleRadius ?? 0;
                            const max = Math.max(1, slider.maximum_value ?? 1);
                            const value = Math.max(0, Math.min(max, slider.value ?? 0));
                            if (!(width > 0) || !(wrapWidth > 0) || !(radius > 0)) {
                                knobShadow.hide();
                                return;
                            }

                            // Use stage coordinates so the native slider's
                            // internal padding and the wrapper's BinLayout
                            // centering are both accounted for.
                            const [sliderStageX] = slider.get_transformed_position();
                            const [wrapStageX] = trackWrap.get_transformed_position();
                            const sliderLeft = sliderStageX - wrapStageX;
                            let handleX =
                                radius + (width - 2 * radius) * (value / max);
                            if (slider.get_text_direction() === Clutter.TextDirection.RTL)
                                handleX = width - handleX;

                            // BinLayout centers the fixed-size shadow inside
                            // the wrapper; translate its center to the handle.
                            const shadowWidth = knobShadow.width || 24;
                            const desiredLeft =
                                sliderLeft + handleX - shadowWidth / 2;
                            knobShadow.translation_x =
                                desiredLeft - (wrapWidth - shadowWidth) / 2;
                            knobShadow.show();
                        } catch (e) {
                            console.error(`${LOG_PREFIX} ${role} slider knob shadow failed: ${e}`);
                        }
                    };
                    const syncKnob = () => {
                        syncKnobState();
                        syncShadow();
                    };

                    for (const [signal, target, label] of [
                        ['notify::value', slider, 'value'],
                        ['notify::width', slider, 'width'],
                        ['notify::height', slider, 'height'],
                        ['style-changed', slider, 'style'],
                        ['notify::width', trackWrap, 'wrap width'],
                        ['notify::height', sliderBin, 'bin height'],
                        ['notify::mapped', trackWrap, 'wrap mapped'],
                    ]) {
                        this._connectSignal(
                            target,
                            target.connect(signal, syncShadow),
                            `${role} slider ${label} shadow`);
                    }
                    this._connectSignal(
                        slider,
                        slider.connect('notify::hover', syncKnob),
                        `${role} slider hover`);
                    this._connectSignal(
                        slider,
                        slider.connect('drag-begin', () => {
                            dragging = true;
                            syncKnob();
                        }),
                        `${role} slider drag-begin`);
                    this._connectSignal(
                        slider,
                        slider.connect('drag-end', () => {
                            dragging = false;
                            syncKnob();
                        }),
                        `${role} slider drag-end`);

                    this._journal.add(
                        `restore ${role} slider track wrapper`,
                        () => {
                            try {
                                if (slider)
                                    slider.remove_style_class_name('macos-cc-slider-knob-active');
                                knobShadow.remove_all_transitions();
                                if (knobShadow.get_parent() === trackWrap)
                                    trackWrap.remove_child(knobShadow);
                                if (sliderBin.get_parent() === trackWrap)
                                    trackWrap.remove_child(sliderBin);
                                if (trackWrap.get_parent())
                                    trackWrap.get_parent().remove_child(trackWrap);
                                if (sliderBin.get_parent() !== box) {
                                    const restoreIndex = Math.min(
                                        binIndex, box.get_children().length);
                                    box.insert_child_at_index(sliderBin, restoreIndex);
                                }
                                trackWrap.destroy();
                            } catch (e) {
                                console.error(`${LOG_PREFIX} ${role} slider track restore failed: ${e}`);
                            }
                        });

                    syncKnob();
                    this._connectSignal(
                        child,
                        child.connect('notify::mapped', () => {
                            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 0, () => {
                                syncShadow();
                                return GLib.SOURCE_REMOVE;
                            });
                        }),
                        `${role} slider mapped shadow`);
                }

                // Put the native slider row under a Display/Sound title inside
                // the single rounded card surface.
                const title = new St.Label({
                    style_class: 'macos-cc-slider-title',
                    text: config.title,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.START,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                box.add_style_class_name('macos-cc-slider-row');

                const content = new St.BoxLayout({
                    style_class: 'macos-cc-slider-content',
                    orientation: Clutter.Orientation.VERTICAL,
                    x_expand: true,
                    y_expand: false,
                });
                child.set_child(null);
                content.add_child(title);
                content.add_child(box);
                child.set_child(content);

                this._journal.add(
                    `restore ${role} slider card content`,
                    () => {
                        try {
                            if (content.get_parent())
                                content.get_parent().remove_child(content);
                            if (box.get_parent())
                                box.get_parent().remove_child(box);
                            box.remove_style_class_name('macos-cc-slider-row');
                            child.set_child(box);
                            content.destroy();
                        } catch (e) {
                            console.error(`${LOG_PREFIX} ${role} slider card content restore failed: ${e}`);
                        }
                    });
            } catch (e) {
                console.error(`${LOG_PREFIX} ${role} slider presentation failed: ${e}`);
            }
        }
    }

    _applyFooterPresentation(roleActors) {
        const system = roleActors.get('system');
        if (!system)
            return;

        try {
            const items = this._findSystemItems(system);
            for (const [role, asset] of Object.entries(FOOTER_PRESENTATION)) {
                const item = items[role];
                if (!item) {
                    if (role !== 'screenshot')
                        console.warn(`${LOG_PREFIX} footer ${role} item not found; skipping icon`);
                    continue;
                }
                this._replaceButtonIcon(
                    item,
                    asset,
                    FOOTER_ICON_SIZE,
                    `macos-cc-footer-icon macos-cc-footer-${role}`,
                    `footer ${role} icon`);
            }
        } catch (e) {
            console.error(`${LOG_PREFIX} footer presentation failed: ${e}`);
        }

        // The screenshot item now lives in the round grid row: give it the
        // round camera glyph from the Tahoe icon set.
        const shot = roleActors.get('screenshot');
        if (shot) {
            try {
                this._replaceButtonIcon(
                    shot,
                    'shot-round.svg',
                    FOOTER_ICON_SIZE,
                    'macos-cc-footer-icon macos-cc-round-shot',
                    'round screenshot icon');
            } catch (e) {
                console.error(`${LOG_PREFIX} screenshot round icon failed: ${e}`);
            }
        }
    }

    _findSystemItems(system) {
        const result = {};
        const box = system.child ?? system.get_child?.() ?? null;
        const children = box?.get_children?.() ?? [];
        const battery = system.powerToggle ?? system._powerToggle ?? null;
        const shutdown = system.menu?.sourceActor ?? null;

        for (const item of children) {
            if (!item || item === battery)
                continue;

            const typeName = item.constructor?.$gtype?.name ?? '';
            let iconName = '';
            try {
                iconName = item.icon_name ?? '';
            } catch (_) {
                // Non-icon actors have no icon-name property.
            }

            if (item === shutdown || /ShutdownItem/i.test(typeName) ||
                /shutdown/i.test(iconName)) {
                result.power = item;
            } else if (/LockItem/i.test(typeName) || /lock/i.test(iconName)) {
                result.lock = item;
            } else if (/SettingsItem/i.test(typeName) ||
                /settings/i.test(iconName)) {
                result.settings = item;
            }
        }

        // Fallback for SettingsItem if its app gicon string changes: it is
        // the remaining icon-button in the native SystemItem row.
        if (!result.settings) {
            const assigned = new Set(Object.values(result));
            const remaining = children.filter(item =>
                item && item !== battery && !assigned.has(item) &&
                item.has_style_class_name?.('icon-button'));
            if (remaining.length === 1)
                result.settings = remaining[0];
        }

        return result;
    }

    _findScreenshotItem(system) {
        const box = system.child ?? system.get_child?.() ?? null;
        for (const item of box?.get_children?.() ?? []) {
            if (!item)
                continue;
            const typeName = item.constructor?.$gtype?.name ?? '';
            let iconName = '';
            try {
                iconName = item.icon_name ?? '';
            } catch (_) {
                // Non-icon actors have no icon-name property.
            }
            if (/ScreenshotItem/i.test(typeName) || /screenshooter/i.test(iconName))
                return item;
        }
        return null;
    }

    _createEditPill(grid, layout, menu) {
        const button = new St.Button({
            style_class: 'macos-cc-edit-pill macos-cc-role-edit',
            can_focus: true,
            reactive: true,
            track_hover: true,
            accessible_name: EDIT_PRESENTATION.title,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const label = new St.Label({
            style_class: 'macos-cc-edit-label',
            text: EDIT_PRESENTATION.title,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        button.set_child(label);

        grid.add_child(button);
        layout.child_set_property(grid, button, 'role', 'edit');

        this._journal.add(
            'remove Edit Controls pill',
            () => {
                try {
                    if (button.get_parent())
                        button.get_parent().remove_child(button);
                    button.destroy();
                } catch (e) {
                    console.error(`${LOG_PREFIX} Edit Controls pill restore failed: ${e}`);
                }
            });

        this._connectSignal(
            button,
            button.connect('clicked', () => {
                try {
                    if (!this._active)
                        return;
                    let launched = false;
                    try {
                        const app = Shell.AppSystem.get_default().lookup_app(
                            EDIT_PRESENTATION.desktopId);
                        if (app) {
                            app.activate();
                            launched = true;
                        }
                    } catch (e) {
                        console.error(`${LOG_PREFIX} Settings app lookup failed: ${e}`);
                    }
                    if (!launched) {
                        try {
                            const info = Gio.DesktopAppInfo.new(
                                EDIT_PRESENTATION.desktopId);
                            info?.launch([], null);
                        } catch (e) {
                            console.error(`${LOG_PREFIX} Settings launch failed: ${e}`);
                        }
                    }
                    menu.close();
                } catch (e) {
                    console.error(`${LOG_PREFIX} Edit Controls click failed: ${e}`);
                }
            }),
            'Edit Controls click');

        return button;
    }

    _installHoverAnimations(roleActors, menu) {
        const controllers = [];
        const add = (actor, options) => {
            const controller = this._installHoverAnimation(actor, options);
            if (controller) {
                controllers.push(controller);
                return controller;
            }
            return null;
        };

        for (const role of Object.keys(TOGGLE_PRESENTATION)) {
            const actor = roleActors.get(role);
            if (!actor)
                continue;
            const sources = [actor];
            if (role === 'wifi' || role === 'bluetooth') {
                const children = actor._box?.get_children?.() ?? [];
                for (const child of children) {
                    if (child && child !== actor)
                        sources.push(child);
                }
            }
            add(actor, {sources, label: `tile ${role}`});
        }

        const airdrop = roleActors.get('airdrop');
        if (airdrop)
            add(airdrop, {sources: [airdrop], label: 'tile airdrop'});

        const screenshot = roleActors.get('screenshot');
        if (screenshot)
            add(screenshot, {sources: [screenshot], label: 'tile screenshot'});

        const edit = roleActors.get('edit');
        if (edit)
            add(edit, {sources: [edit], label: 'edit pill'});

        for (const [button, label] of [
            [this._mediaPrevButton, 'media previous'],
            [this._mediaPlayButton, 'media play-pause'],
            [this._mediaNextButton, 'media next'],
        ]) {
            if (button)
                add(button, {sources: [button], label});
        }

        const system = roleActors.get('system');
        if (system) {
            try {
                const items = this._findSystemItems(system);
                for (const [role, item] of Object.entries(items)) {
                    if (item)
                        add(item, {sources: [item], label: `footer ${role}`});
                }
                const battery = system.powerToggle ?? system._powerToggle ?? null;
                if (battery)
                    add(battery, {sources: [battery], label: 'footer battery'});
            } catch (e) {
                console.error(`${LOG_PREFIX} footer hover setup failed: ${e}`);
            }
        }

        if (menu) {
            this._connectSignal(
                menu,
                menu.connect('open-state-changed', (_menu, isOpen) => {
                    if (!isOpen) {
                        for (const controller of controllers)
                            controller.reset();
                    }
                }),
                'hover menu open-state-changed');
        }
    }

    _installHoverAnimation(actor, options = {}) {
        if (!actor)
            return null;
        const {
            sources = [actor],
            label = actor.constructor?.$gtype?.name ?? 'actor',
        } = options;
        const hoverClass = 'macos-cc-hover';
        const pressedClass = 'macos-cc-pressed';

        const prevPivot = {x: 0, y: 0};
        try {
            const pivot = actor.get_pivot_point?.();
            if (pivot) {
                prevPivot.x = pivot.x ?? 0;
                prevPivot.y = pivot.y ?? 0;
            }
            actor.set_pivot_point(0.5, 0.5);
        } catch (e) {
            console.error(`${LOG_PREFIX} hover ${label} pivot failed: ${e}`);
        }

        let lastHovered = false;
        let lastPressed = false;
        let lastTarget = 1;

        const isInteractive = () => {
            try {
                // Split toggles (Wi-Fi/Bluetooth) put the click target in an
                // inner QuickToggle while the outer tile owns the background,
                // so the outer actor alone is not authoritative.
                if (actor.has_style_pseudo_class?.('insensitive'))
                    return false;
                let anyReactive = false;
                for (const source of sources) {
                    if (!source || source.reactive === false)
                        continue;
                    if (source.has_style_pseudo_class?.('insensitive'))
                        return false;
                    anyReactive = true;
                }
                return anyReactive;
            } catch (e) {
                return false;
            }
        };

        const applyScale = (target, isPressed) => {
            lastTarget = target;
            try {
                actor.remove_all_transitions();
                if (!this._animationsEnabled()) {
                    actor.scale_x = target;
                    actor.scale_y = target;
                    return;
                }
                actor.ease({
                    scale_x: target,
                    scale_y: target,
                    duration: isPressed ? PRESS_DURATION_MS : HOVER_DURATION_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } catch (e) {
                console.error(`${LOG_PREFIX} hover ${label} scale failed: ${e}`);
            }
        };

        const update = () => {
            try {
                const interactive = isInteractive();
                const hovered = interactive &&
                    sources.some(source => Boolean(source?.hover));
                const pressed = interactive &&
                    sources.some(source => Boolean(source?.pressed));

                if (hovered !== lastHovered) {
                    lastHovered = hovered;
                    if (hovered)
                        actor.add_style_class_name(hoverClass);
                    else
                        actor.remove_style_class_name(hoverClass);
                }
                if (pressed !== lastPressed) {
                    lastPressed = pressed;
                    if (pressed)
                        actor.add_style_class_name(pressedClass);
                    else
                        actor.remove_style_class_name(pressedClass);
                }

                const target = pressed
                    ? PRESS_SCALE
                    : hovered ? HOVER_SCALE : 1;
                if (target !== lastTarget)
                    applyScale(target, pressed);
            } catch (e) {
                console.error(`${LOG_PREFIX} hover ${label} update failed: ${e}`);
            }
        };

        const controller = {
            reset: () => {
                try {
                    if (lastHovered) {
                        lastHovered = false;
                        actor.remove_style_class_name(hoverClass);
                    }
                    if (lastPressed) {
                        lastPressed = false;
                        actor.remove_style_class_name(pressedClass);
                    }
                    if (lastTarget !== 1)
                        applyScale(1, false);
                } catch (e) {
                    console.error(`${LOG_PREFIX} hover ${label} reset failed: ${e}`);
                }
            },
            onAnimationsChanged: () => {
                try {
                    actor.remove_all_transitions();
                    actor.scale_x = lastTarget;
                    actor.scale_y = lastTarget;
                } catch (e) {
                    console.error(`${LOG_PREFIX} hover ${label} animation sync failed: ${e}`);
                }
            },
        };

        const connected = new Set();
        for (const source of sources) {
            if (!source || connected.has(source))
                continue;
            connected.add(source);
            for (const signal of ['notify::hover', 'notify::pressed',
                'notify::reactive']) {
                try {
                    this._connectSignal(
                        source,
                        source.connect(signal, update),
                        `hover ${label} ${signal}`);
                } catch (e) {
                    console.error(`${LOG_PREFIX} hover ${label} signal ${signal} failed: ${e}`);
                }
            }
        }

        this._journal.add(
            `cleanup hover ${label}`,
            () => {
                try {
                    actor.remove_all_transitions();
                    actor.scale_x = 1;
                    actor.scale_y = 1;
                    actor.set_pivot_point(prevPivot.x, prevPivot.y);
                    actor.remove_style_class_name(hoverClass);
                    actor.remove_style_class_name(pressedClass);
                } catch (e) {
                    console.error(`${LOG_PREFIX} hover ${label} restore failed: ${e}`);
                }
                if (Array.isArray(this._hoverControllers)) {
                    const index = this._hoverControllers.indexOf(controller);
                    if (index >= 0)
                        this._hoverControllers.splice(index, 1);
                }
            });

        this._hoverControllers?.push(controller);
        update();
        return controller;
    }

    _createAirDropTile(grid, layout, menu) {
        const tile = new St.Button({
            style_class: 'quick-toggle button macos-cc-airdrop macos-cc-role-airdrop',
            x_expand: true,
            y_expand: true,
            can_focus: false,
            reactive: false,
            accessible_name: AIRDROP_PRESENTATION.title,
        });
        grid.add_child(tile);
        layout.child_set_property(grid, tile, 'role', 'airdrop');

        const badgeIcon = new St.Icon({
            style_class: 'macos-cc-badge-icon',
            gicon: new Gio.FileIcon({
                file: this._getIconFile(AIRDROP_PRESENTATION.iconAsset),
            }),
            icon_size: AIRDROP_PRESENTATION.iconSize,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const badge = new St.Bin({
            style_class: 'macos-cc-badge',
            width: AIRDROP_PRESENTATION.badgeSize,
            height: AIRDROP_PRESENTATION.badgeSize,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: badgeIcon,
        });

        const title = new St.Label({
            style_class: 'macos-cc-title',
            text: AIRDROP_PRESENTATION.title,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const subtitle = new St.Label({
            style_class: 'macos-cc-subtitle',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const textBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        textBox.add_child(title);
        textBox.add_child(subtitle);

        const box = new St.BoxLayout({
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(badge);
        box.add_child(textBox);
        tile.set_child(box);

        let app = null;
        try {
            app = Shell.AppSystem.get_default().lookup_app(
                AIRDROP_PRESENTATION.desktopId);
        } catch (e) {
            console.error(`${LOG_PREFIX} LocalSend lookup failed: ${e}`);
        }

        const installed = Boolean(app);
        const activeFile = this._getIconFile(AIRDROP_PRESENTATION.activeAsset);
        const inactiveFile = this._getIconFile(AIRDROP_PRESENTATION.iconAsset);
        const isRunning = () => {
            if (!app)
                return false;
            try {
                const state = app.get_state();
                return state === Shell.AppState.RUNNING ||
                    state === Shell.AppState.STARTING;
            } catch (e) {
                return false;
            }
        };
        const syncState = () => {
            try {
                const running = isRunning();
                badgeIcon.gicon = new Gio.FileIcon({
                    file: running ? activeFile : inactiveFile,
                });
                if (running)
                    tile.add_style_class_name(ON_STYLE_CLASS);
                else
                    tile.remove_style_class_name(ON_STYLE_CLASS);

                const text = installed
                    ? (running
                        ? AIRDROP_PRESENTATION.runningSubtitle
                        : AIRDROP_PRESENTATION.installedSubtitle)
                    : AIRDROP_PRESENTATION.missingSubtitle;
                subtitle.text = text;
                tile.accessible_description = text;
            } catch (e) {
                console.error(`${LOG_PREFIX} AirDrop state sync failed: ${e}`);
            }
        };
        syncState();

        tile.reactive = installed;
        tile.can_focus = installed;

        this._journal.add(
            'remove AirDrop LocalSend launcher',
            () => {
                try {
                    if (tile.get_parent())
                        tile.get_parent().remove_child(tile);
                    tile.destroy();
                } catch (e) {
                    console.error(`${LOG_PREFIX} AirDrop tile restore failed: ${e}`);
                }
            });

        if (installed) {
            this._connectSignal(
                app,
                app.connect('notify::state', syncState),
                'AirDrop LocalSend app state');
            this._connectSignal(
                tile,
                tile.connect('clicked', () => {
                    try {
                        if (!this._active)
                            return;
                        const state = app.get_state();
                        const windows = app.get_windows?.() ?? [];
                        if (state === Shell.AppState.RUNNING && windows.length > 0)
                            Main.activateWindow(windows[0]);
                        else
                            app.activate();
                        menu.close();
                    } catch (e) {
                        console.error(`${LOG_PREFIX} LocalSend launch failed: ${e}`);
                    }
                }),
                'AirDrop LocalSend click');
        }

        return tile;
    }

    _createMediaLine(parent, styleClass, height) {
        const clip = new St.Widget({
            style_class: `macos-cc-media-line ${styleClass}-clip`,
            height,
            x_expand: true,
            y_expand: false,
            clip_to_allocation: true,
        });
        clip.layout_manager = new MediaLineLayout();

        const label = new St.Label({
            style_class: styleClass,
            text: '',
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        clip.add_child(label);
        parent.add_child(clip);

        const line = {
            clip,
            label,
            timeoutId: 0,
            animating: false,
            overflow: false,
            naturalWidth: 0,
        };
        this._mediaLines.push(line);
        this._connectSignal(
            clip,
            clip.connect('notify::width', () => this._scheduleMediaMarquee()),
            `media ${styleClass} width`);
        return line;
    }

    _applyMediaCard(grid, layout, menu) {
        const card = new St.BoxLayout({
            style_class: 'macos-cc-media',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            reactive: false,
            can_focus: false,
        });
        grid.add_child(card);
        layout.child_set_property(grid, card, 'role', 'media');
        this._mediaCard = card;
        this._mediaLines = [];
        this._quickSettingsMenu = menu;
        this._mediaTrackKey = '';
        this._mediaArtUrl = '';
        this._journal.add(
            'remove media card',
            () => {
                try {
                    if (card.get_parent())
                        card.get_parent().remove_child(card);
                    card.destroy();
                } catch (e) {
                    console.error(`${LOG_PREFIX} media card restore failed: ${e}`);
                }
                this._mediaCard = null;
                this._mediaArt = null;
                this._mediaTitleLine = null;
                this._mediaArtistLine = null;
                this._mediaPrevButton = null;
                this._mediaPlayButton = null;
                this._mediaNextButton = null;
                this._mediaPlayIcon = null;
                this._mediaLines = [];
                this._quickSettingsMenu = null;
                this._mediaTrackKey = '';
                this._mediaArtUrl = '';
            });

        const art = new St.Widget({
            style_class: 'macos-cc-media-art',
            width: MEDIA_PRESENTATION.artSize,
            height: MEDIA_PRESENTATION.artSize,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
        });
        card.add_child(art);
        this._mediaArt = art;

        const info = new St.BoxLayout({
            style_class: 'macos-cc-media-info',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        card.add_child(info);

        this._mediaTitleLine = this._createMediaLine(
            info, 'macos-cc-media-title', 18);
        this._mediaArtistLine = this._createMediaLine(
            info, 'macos-cc-media-artist', 16);
        this._mediaArtistLine.clip.visible = false;

        const controls = new St.BoxLayout({
            style_class: 'macos-cc-media-ctrl',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        info.add_child(controls);

        const makeControl = (asset, accessibleName, opacity) => {
            const icon = new St.Icon({
                style_class: 'macos-cc-media-icon',
                gicon: new Gio.FileIcon({
                    file: this._getIconFile(asset),
                }),
                icon_size: MEDIA_PRESENTATION.iconSize,
                opacity,
                x_expand: false,
                y_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const button = new St.Button({
                style_class: 'macos-cc-media-button',
                reactive: false,
                can_focus: false,
                accessible_name: accessibleName,
                x_expand: true,
                y_expand: false,
                width: 30,
                height: 30,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: icon,
            });
            controls.add_child(button);
            return {button, icon};
        };

        const previous = makeControl(
            MEDIA_PRESENTATION.prevAsset, 'Previous track',
            MEDIA_PRESENTATION.prevNextOpacity);
        const playPause = makeControl(
            MEDIA_PRESENTATION.playAsset, 'Play',
            MEDIA_PRESENTATION.playOpacity);
        const next = makeControl(
            MEDIA_PRESENTATION.nextAsset, 'Next track',
            MEDIA_PRESENTATION.prevNextOpacity);

        this._mediaPrevButton = previous.button;
        this._mediaPlayButton = playPause.button;
        this._mediaPlayIcon = playPause.icon;
        this._mediaNextButton = next.button;

        const guardClick = (label, action) => () => {
            try {
                if (!this._active)
                    return;
                action();
            } catch (e) {
                console.error(`${LOG_PREFIX} media ${label} failed: ${e}`);
            }
        };

        this._connectSignal(
            previous.button,
            previous.button.connect('clicked', guardClick('previous', () => {
                const player = this._mediaPlayer;
                if (player?.canGoPrevious)
                    player.previous();
            })),
            'media previous button');
        this._connectSignal(
            playPause.button,
            playPause.button.connect('clicked', guardClick('play-pause', () => {
                const player = this._mediaPlayer;
                if (player?.canPlay)
                    player.playPause();
            })),
            'media play-pause button');
        this._connectSignal(
            next.button,
            next.button.connect('clicked', guardClick('next', () => {
                const player = this._mediaPlayer;
                if (player?.canGoNext)
                    player.next();
            })),
            'media next button');

        if (!this._animationsSettings) {
            try {
                this._animationsSettings = new Gio.Settings({
                    schema_id: 'org.gnome.desktop.interface',
                });
            } catch (e) {
                console.error(`${LOG_PREFIX} media animation setting unavailable: ${e}`);
                this._animationsSettings = null;
            }
        }
        if (this._animationsSettings) {
            this._connectSignal(
                this._animationsSettings,
                this._animationsSettings.connect(
                    'changed::enable-animations',
                    () => this._syncMediaMarquee()),
                'media enable-animations');
        }

        this._connectSignal(
            menu,
            menu.connect('open-state-changed',
                () => this._syncMediaMarquee()),
            'media menu open-state-changed');
        this._connectSignal(
            card,
            card.connect('notify::visible',
                () => this._syncMediaMarquee()),
            'media card visibility');
        this._connectSignal(
            card,
            card.connect('notify::mapped',
                () => this._scheduleMediaMarquee()),
            'media card mapped');

        const source = new Mpris.MprisSource();
        this._mediaSource = source;
        this._mediaPlayersConnected = new Set();
        this._mediaPlayer = null;
        this._journal.add(
            'clear MPRIS media state',
            () => {
                const players = this._mediaPlayersConnected;
                if (players) {
                    for (const player of [...players])
                        this._removeMediaPlayer(player);
                    players.clear();
                }
                this._mediaPlayersConnected = null;
                this._mediaSource = null;
                this._mediaPlayer = null;
            });

        this._journal.add(
            'cleanup media marquee',
            () => this._cleanupMediaMarquee());

        this._connectSignal(
            source,
            source.connect('player-added', (_source, player) => {
                try {
                    if (!this._active)
                        return;
                    this._ensureMediaPlayerSignal(player);
                    this._syncMediaCard();
                } catch (e) {
                    console.error(`${LOG_PREFIX} MPRIS player-added failed: ${e}`);
                }
            }),
            'MPRIS player-added');
        this._connectSignal(
            source,
            source.connect('player-removed', (_source, player) => {
                try {
                    if (!this._active)
                        return;
                    this._removeMediaPlayer(player);
                    this._syncMediaCard();
                } catch (e) {
                    console.error(`${LOG_PREFIX} MPRIS player-removed failed: ${e}`);
                }
            }),
            'MPRIS player-removed');

        this._syncMediaCard();
        return card;
    }

    _ensureMediaPlayerSignal(player) {
        if (!player || !this._active || !this._mediaPlayersConnected?.has)
            return;
        if (this._mediaPlayersConnected.has(player))
            return;

        let id = 0;
        try {
            id = player.connect('changed', () => {
                try {
                    if (this._active)
                        this._syncMediaCard();
                } catch (e) {
                    console.error(`${LOG_PREFIX} MPRIS player changed failed: ${e}`);
                }
            });
        } catch (e) {
            console.error(`${LOG_PREFIX} MPRIS player signal setup failed: ${e}`);
            return;
        }
        if (!id)
            return;

        this._mediaPlayersConnected.add(player);
        this._connectSignal(player, id, 'MPRIS player changed');
    }

    _removeMediaPlayer(player) {
        if (!player)
            return;

        this._mediaPlayersConnected?.delete?.(player);
        if (this._mediaPlayer === player)
            this._mediaPlayer = null;
        this._removeConnectedSignals(player);
    }

    _getMediaPlayerStatus(player) {
        try {
            return player?.status ?? '';
        } catch (e) {
            return '';
        }
    }

    _getMediaPlayerBool(player, property) {
        try {
            return Boolean(player?.[property]);
        } catch (e) {
            return false;
        }
    }

    _getMediaPlayerText(player, property) {
        try {
            const value = player?.[property];
            return typeof value === 'string' ? value : '';
        } catch (e) {
            return '';
        }
    }

    _getMediaPlayerArtists(player) {
        try {
            const artists = player?.trackArtists;
            return Array.isArray(artists)
                ? artists.filter(artist => typeof artist === 'string')
                : [];
        } catch (e) {
            return [];
        }
    }

    _selectMediaPlayer(players) {
        const previous = this._mediaPlayer;
        const previousPresent = previous && players.includes(previous);
        let playing = null;
        for (const player of players) {
            if (this._getMediaPlayerStatus(player) === 'Playing') {
                playing = player;
                break;
            }
        }

        if (previousPresent && (!playing || previous === playing))
            return previous;
        if (playing)
            return playing;
        if (previousPresent)
            return previous;
        return players[0] ?? null;
    }

    _setMediaIcon(icon, assetName) {
        if (!icon)
            return;
        try {
            icon.gicon = new Gio.FileIcon({
                file: this._getIconFile(assetName),
            });
        } catch (e) {
            if (this._active)
                console.error(`${LOG_PREFIX} media icon update failed: ${e}`);
        }
    }

    _isMediaLineAlive(line) {
        if (!line?.clip || !line?.label)
            return false;
        try {
            if (!line.clip.get_parent() || !line.label.get_parent())
                return false;
            return Boolean(line.label.clutter_text);
        } catch (e) {
            return false;
        }
    }

    _updateMediaArt(url) {
        if (!this._mediaArt)
            return;
        try {
            if (!this._mediaArt.get_parent())
                return;
        } catch (e) {
            return;
        }
        if (url === this._mediaArtUrl)
            return;
        this._mediaArtUrl = url ?? '';

        let path = '';
        try {
            if (url) {
                const file = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)
                    ? Gio.File.new_for_uri(url)
                    : Gio.File.new_for_path(url);
                const localPath = file.get_path();
                if (localPath && GLib.file_test(localPath, GLib.FileTest.EXISTS))
                    path = localPath;
            }
        } catch (e) {
            console.error(`${LOG_PREFIX} media cover lookup failed: ${e}`);
        }

        try {
            if (!path) {
                this._mediaArt.set_style(null);
                return;
            }

            const escaped = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            this._mediaArt.set_style(
                `background-image: url("${escaped}"); ` +
                'background-size: cover; background-position: 0px 0px; ' +
                'background-repeat: no-repeat;');
        } catch (e) {
            if (this._active)
                console.error(`${LOG_PREFIX} media cover update failed: ${e}`);
        }
    }

    _syncMediaCard() {
        if (!this._active || !this._mediaCard || !this._mediaSource)
            return;

        const players = this._mediaSource.players ?? [];
        for (const player of players)
            this._ensureMediaPlayerSignal(player);

        const player = this._selectMediaPlayer(players);
        this._mediaPlayer = player;

        let title = MEDIA_PRESENTATION.idleText;
        let artist = '';
        let coverUrl = '';
        let playAsset = MEDIA_PRESENTATION.playAsset;
        let playName = 'Play';
        let canPrevious = false;
        let canPlay = false;
        let canNext = false;

        if (player) {
            title =
                this._getMediaPlayerText(player, 'trackTitle').trim() ||
                'Unknown title';
            artist = this._getMediaPlayerArtists(player)
                .join(', ').trim();
            coverUrl = this._getMediaPlayerText(player, 'trackCoverUrl');

            const isPlaying = this._getMediaPlayerStatus(player) === 'Playing';
            playAsset = isPlaying
                ? MEDIA_PRESENTATION.pauseAsset
                : MEDIA_PRESENTATION.playAsset;
            playName = isPlaying ? 'Pause' : 'Play';
            canPrevious = this._getMediaPlayerBool(player, 'canGoPrevious');
            canPlay = this._getMediaPlayerBool(player, 'canPlay');
            canNext = this._getMediaPlayerBool(player, 'canGoNext');
        }

        const trackKey = `${title}\u0000${artist}\u0000${coverUrl}`;
        const trackChanged = trackKey !== this._mediaTrackKey;
        if (trackChanged) {
            this._mediaTrackKey = trackKey;
            for (const line of this._mediaLines ?? [])
                this._stopMediaLineMarquee(line);
        }

        if (this._mediaTitleLine && this._isMediaLineAlive(this._mediaTitleLine)) {
            try {
                this._mediaTitleLine.label.text = title;
                this._mediaTitleLine.label.accessible_name = title;
            } catch (e) {
                if (this._active)
                    console.error(`${LOG_PREFIX} media title update failed: ${e}`);
            }
        }
        if (this._mediaArtistLine && this._isMediaLineAlive(this._mediaArtistLine)) {
            try {
                this._mediaArtistLine.label.text = artist;
                this._mediaArtistLine.label.accessible_name = artist;
                this._mediaArtistLine.clip.visible = Boolean(artist);
            } catch (e) {
                if (this._active)
                    console.error(`${LOG_PREFIX} media artist update failed: ${e}`);
            }
        }

        this._updateMediaArt(coverUrl);
        this._setMediaIcon(this._mediaPlayIcon, playAsset);

        const mediaFocused = () => {
            try {
                const focused = global.stage.get_key_focus();
                return [this._mediaPrevButton, this._mediaPlayButton,
                    this._mediaNextButton].some(button =>
                    button && (focused === button ||
                        button.contains?.(focused)));
            } catch (e) {
                return false;
            }
        };
        const setMediaControlEnabled = (button, enabled) => {
            if (!button)
                return;
            button.reactive = enabled;
            button.can_focus = enabled;
            if (enabled)
                button.add_style_class_name('macos-cc-media-enabled');
            else
                button.remove_style_class_name('macos-cc-media-enabled');
        };

        if (this._mediaPlayButton)
            this._mediaPlayButton.accessible_name = playName;
        setMediaControlEnabled(this._mediaPlayButton, canPlay);
        setMediaControlEnabled(this._mediaPrevButton, canPrevious);
        setMediaControlEnabled(this._mediaNextButton, canNext);

        // A player can disappear while one of its controls holds keyboard
        // focus; clear that stale focus so the disabled control keeps no ring.
        if (mediaFocused() &&
            !((this._mediaPlayButton?.can_focus) ||
              (this._mediaPrevButton?.can_focus) ||
              (this._mediaNextButton?.can_focus))) {
            try {
                global.stage.set_key_focus(null);
            } catch (e) {
                console.error(`${LOG_PREFIX} media focus reset failed: ${e}`);
            }
        }

        if (trackChanged)
            this._scheduleMediaMarquee();
    }

    _animationsEnabled() {
        try {
            return this._animationsSettings?.get_boolean('enable-animations') ?? true;
        } catch (e) {
            return true;
        }
    }

    _isMediaCardAnimatable() {
        try {
            return Boolean(
                this._active &&
                this._quickSettingsMenu?.isOpen &&
                this._mediaCard?.visible &&
                this._mediaCard?.mapped &&
                this._animationsEnabled());
        } catch (e) {
            return false;
        }
    }

    _scheduleMediaMarquee() {
        if (!this._active || this._mediaMarqueeId)
            return;
        this._mediaMarqueeId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, 60, () => {
                this._mediaMarqueeId = 0;
                if (this._active)
                    this._syncMediaMarquee();
                return GLib.SOURCE_REMOVE;
            });
    }

    _syncMediaMarquee() {
        if (!this._active)
            return;
        for (const line of this._mediaLines ?? [])
            this._syncMediaLineMarquee(line);
    }

    _syncMediaLineMarquee(line) {
        if (!this._isMediaLineAlive(line)) {
            this._stopMediaLineMarquee(line);
            return;
        }

        try {
            const shouldRun = Boolean(
                this._active &&
                this._quickSettingsMenu?.isOpen &&
                this._mediaCard?.visible &&
                line.clip.visible &&
                line.label.text &&
                this._animationsEnabled());
            if (!shouldRun) {
                this._stopMediaLineMarquee(line);
                line.clip._useNaturalWidth = false;
                line.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                line.clip.queue_relayout();
                return;
            }

            const clipWidth = line.clip.width;
            if (!this._mediaCard?.mapped || !(clipWidth > 0)) {
                this._stopMediaLineMarquee(line);
                line.clip._useNaturalWidth = false;
                line.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                line.clip.queue_relayout();
                this._scheduleMediaMarquee();
                return;
            }

            line.clip._useNaturalWidth = true;
            line.label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            line.clip.queue_relayout();
            const [, naturalWidth] = line.label.get_preferred_width(-1);
            line.naturalWidth = naturalWidth;

            if (!(naturalWidth > clipWidth + 0.5)) {
                this._stopMediaLineMarquee(line);
                line.clip._useNaturalWidth = false;
                line.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                line.clip.queue_relayout();
                return;
            }

            this._stopMediaLineMarquee(line);
            line.overflow = true;
            line.clip._useNaturalWidth = true;
            line.label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            line.clip.queue_relayout();
            line.timeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, MARQUEE_START_DELAY_MS, () => {
                    line.timeoutId = 0;
                    if (this._active)
                        this._runMediaLineScroll(line);
                    return GLib.SOURCE_REMOVE;
                });
        } catch (e) {
            this._stopMediaLineMarquee(line);
            if (this._active)
                console.error(`${LOG_PREFIX} media marquee sync failed: ${e}`);
        }
    }

    _runMediaLineScroll(line) {
        if (!this._isMediaLineAlive(line) || !this._isMediaCardAnimatable() ||
            !line.overflow) {
            if (!this._isMediaLineAlive(line))
                this._stopMediaLineMarquee(line);
            return;
        }

        try {
            const distance = Math.max(0, line.naturalWidth - line.clip.width);
            if (distance <= 0)
                return;

            const duration = Math.max(
                1, Math.round(distance / MARQUEE_SPEED_PX_PER_SEC * 1000));
            line.animating = true;
            line.label.ease({
                'translation-x': -distance,
                duration,
                mode: Clutter.AnimationMode.LINEAR,
                onComplete: () => {
                    line.animating = false;
                    if (!this._active || !line.overflow ||
                        !this._isMediaLineAlive(line) ||
                        !this._isMediaCardAnimatable())
                        return;

                    line.timeoutId = GLib.timeout_add(
                        GLib.PRIORITY_DEFAULT, MARQUEE_END_DELAY_MS, () => {
                            line.timeoutId = 0;
                            if (!this._active || !this._isMediaLineAlive(line))
                                return GLib.SOURCE_REMOVE;
                            try {
                                line.label.translation_x = 0;
                            } catch (e) {
                                this._stopMediaLineMarquee(line);
                                return GLib.SOURCE_REMOVE;
                            }
                            line.timeoutId = GLib.timeout_add(
                                GLib.PRIORITY_DEFAULT, MARQUEE_GAP_MS, () => {
                                    line.timeoutId = 0;
                                    if (this._active)
                                        this._runMediaLineScroll(line);
                                    return GLib.SOURCE_REMOVE;
                                });
                            return GLib.SOURCE_REMOVE;
                        });
                },
            });
        } catch (e) {
            this._stopMediaLineMarquee(line);
            if (this._active)
                console.error(`${LOG_PREFIX} media marquee scroll failed: ${e}`);
        }
    }

    _stopMediaLineMarquee(line) {
        if (!line)
            return;
        if (line.timeoutId) {
            const timeoutId = line.timeoutId;
            line.timeoutId = 0;
            try {
                GLib.Source.remove(timeoutId);
            } catch (e) {
                if (this._active)
                    console.error(`${LOG_PREFIX} media marquee timeout cleanup failed: ${e}`);
            }
        }
        if (this._isMediaLineAlive(line)) {
            try {
                line.label.remove_all_transitions();
                line.label.translation_x = 0;
            } catch (e) {
                if (this._active)
                    console.error(`${LOG_PREFIX} media marquee animation cleanup failed: ${e}`);
            }
        }
        line.animating = false;
        line.overflow = false;
    }

    _cleanupMediaMarquee() {
        if (this._mediaMarqueeId) {
            const marqueeId = this._mediaMarqueeId;
            this._mediaMarqueeId = 0;
            try {
                GLib.Source.remove(marqueeId);
            } catch (e) {
                if (this._active)
                    console.error(`${LOG_PREFIX} media marquee schedule cleanup failed: ${e}`);
            }
        }
        for (const line of this._mediaLines ?? [])
            this._stopMediaLineMarquee(line);
        this._mediaLines = [];
        this._quickSettingsMenu = null;
        this._animationsSettings = null;
        this._mediaTrackKey = '';
    }

    _initAnimationsSettings(box) {
        if (!this._animationsSettings) {
            try {
                this._animationsSettings = new Gio.Settings({
                    schema_id: 'org.gnome.desktop.interface',
                });
                this._connectSignal(
                    this._animationsSettings,
                    this._animationsSettings.connect(
                        'changed::enable-animations',
                        () => {
                            this._syncAnimationMode(box);
                            this._syncMediaMarquee();
                        }),
                    'hover enable-animations');
            } catch (e) {
                console.error(`${LOG_PREFIX} animation setting unavailable: ${e}`);
                this._animationsSettings = null;
            }
        }
        this._syncAnimationMode(box);
    }

    _syncAnimationMode(box = this._quickSettingsMenu?.box) {
        if (!box)
            return;
        try {
            const className = 'macos-cc-no-animations';
            if (this._animationsEnabled()) {
                box.remove_style_class_name(className);
            } else if (!box.has_style_class_name(className)) {
                box.add_style_class_name(className);
                this._journal?.add(
                    'remove reduced-motion host class',
                    () => {
                        try {
                            box.remove_style_class_name(className);
                        } catch (_) {
                            // Host box may already be gone.
                        }
                    });
            }
            for (const controller of this._hoverControllers ?? [])
                controller.onAnimationsChanged?.();
        } catch (e) {
            console.error(`${LOG_PREFIX} animation mode sync failed: ${e}`);
        }
    }

    _applyFocusRing(grid, layout, roleActors) {
        const ring = new St.Widget({
            style_class: 'macos-cc-focus-ring',
            reactive: false,
            can_focus: false,
            visible: false,
        });
        grid.add_child(ring);
        layout.child_set_property(grid, ring, 'role', 'focus-ring');
        this._journal.add(
            'remove focus ring',
            () => {
                try {
                    if (ring.get_parent())
                        ring.get_parent().remove_child(ring);
                    ring.destroy();
                } catch (e) {
                    console.error(`${LOG_PREFIX} focus ring restore failed: ${e}`);
                }
            });

        const ringRoles = new Map();
        for (const [role, actor] of roleActors) {
            if (role in TOGGLE_PRESENTATION || role === 'airdrop' ||
                role === 'screenshot')
                ringRoles.set(role, actor);
        }

        const isAncestor = (actor, ancestor) => {
            let current = actor;
            while (current) {
                if (current === ancestor)
                    return true;
                current = current.get_parent();
            }
            return false;
        };

        const syncRing = () => {
            try {
                if (!this._active)
                    return;
                const focused = global.stage.get_key_focus();
                let role = '';
                if (focused && this._focusViaKeyboard) {
                    for (const [candidate, actor] of ringRoles) {
                        if (actor?.visible && grid.visible &&
                            isAncestor(focused, actor)) {
                            role = candidate;
                            break;
                        }
                    }
                }

                ring.remove_style_class_name('macos-cc-focus-dark');
                ring.remove_style_class_name('macos-cc-focus-square');
                if (role) {
                    // HTML .dark has no border-radius, so its outline is square.
                    if (role === 'dark-style')
                        ring.add_style_class_name('macos-cc-focus-dark');
                    else if (role === 'night-light')
                        ring.add_style_class_name('macos-cc-focus-square');
                    ring.show();
                } else {
                    ring.hide();
                }
                layout.setFocusRole(role);
            } catch (e) {
                console.error(`${LOG_PREFIX} focus ring sync failed: ${e}`);
            }
        };

        const onCaptured = (_actor, event) => {
            try {
                const type = event.type();
                if (type === Clutter.EventType.KEY_PRESS ||
                    type === Clutter.EventType.KEY_RELEASE) {
                    this._focusViaKeyboard = true;
                    syncRing();
                } else if (type === Clutter.EventType.BUTTON_PRESS ||
                    type === Clutter.EventType.TOUCH_BEGIN) {
                    this._focusViaKeyboard = false;
                    syncRing();
                }
            } catch (e) {
                console.error(`${LOG_PREFIX} focus event handling failed: ${e}`);
            }
            return Clutter.EVENT_PROPAGATE;
        };

        this._connectSignal(
            global.stage,
            global.stage.connect('notify::key-focus', syncRing),
            'stage key-focus');
        this._connectSignal(
            global.stage,
            global.stage.connect('captured-event', onCaptured),
            'stage captured-event');
    }

    _restore() {
        this._active = false;

        if (this._waitId) {
            const waitId = this._waitId;
            this._waitId = 0;
            try {
                GLib.Source.remove(waitId);
            } catch (e) {
                console.error(`${LOG_PREFIX} failed to remove readiness timeout: ${e}`);
            }
        }

        this._restoreOverviewDashPatch();

        try {
            this._cleanupMediaMarquee();
        } catch (e) {
            console.error(`${LOG_PREFIX} media marquee cleanup failed: ${e}`);
        }

        if (this._signals) {
            for (const entry of this._signals.splice(0).reverse())
                this._disconnectSignalEntry(entry);
        }

        try {
            this._journal?.rollback();
        } catch (e) {
            console.error(`${LOG_PREFIX} journal rollback failed: ${e}`);
        }

        this._journal = null;
        this._ready = false;
        this._focusViaKeyboard = false;
        this._waitStartUs = 0;
        this._mediaCard = null;
        this._mediaArt = null;
        this._mediaLines = null;
        this._mediaTitleLine = null;
        this._mediaArtistLine = null;
        this._mediaPrevButton = null;
        this._mediaPlayButton = null;
        this._mediaNextButton = null;
        this._mediaPlayIcon = null;
        this._mediaSource = null;
        this._mediaPlayer = null;
        this._mediaPlayersConnected = null;
        this._overviewDashPatch = null;
        this._mediaMarqueeId = 0;
        this._quickSettingsMenu = null;
        this._animationsSettings = null;
        this._hoverControllers = null;
        this._mediaTrackKey = '';
        this._mediaArtUrl = '';
    }
}
