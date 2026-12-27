# MacQS

Phase 2 CSS-only GNOME Shell user theme for GNOME Shell 50.1 (Wayland).

- File: `gnome-shell/gnome-shell.css`
- Base: Ubuntu session Yaru dark stylesheet extracted from the active Yaru theme gresource (unchanged upstream rules).
- Overrides: appended block "MacQS — Phase 2 Quick Settings override layer", scoped to Quick Settings and the date-menu media message card.
- Does not style the top bar, dock, or notification banners.
- Coordinates with Blur my Shell's dark popup stylesheet using scoped/higher-specificity overrides; no Blur my Shell settings were modified.
- Enable: User Themes extension `name` = `MacQS`.
- Restore/remove: run `~/Scripts/restore-theme.sh` (Phase 2 baseline) or set User Themes name to ''.

On Wayland, log out and back in to ensure all Quick Settings surfaces are recreated with the new theme.
