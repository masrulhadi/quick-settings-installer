# quick-settings-installer

Installer mandiri (user-level) untuk **Quick Settings / Control Center bergaya macOS**
pada Ubuntu 26.04 + GNOME Shell 50.1 (Wayland). Dirancang untuk dijalankan di **OS yang
baru selesai di-install** (belum ada apa-apa) maupun di desktop yang sudah terpakai —
idempoten, tanpa sudo, dan bisa di-rollback.

## Apa yang dipasang

| Komponen | Sumber | Tujuan live |
|---|---|---|
| `macos-control-center@local` | `source/macos-control-center@local` (GJS + CSS + 26 SVG) | `~/.local/share/gnome-shell/extensions/macos-control-center@local` |
| Theme `MacQS` | `source/MacQS` (CSS shell 5.278 baris) | `~/.local/share/themes/MacQS` |
| `blur-my-shell@aunetx` v80 | EGO pk 80151 (SHA-256 diverifikasi saat unduh) | `~/.local/share/gnome-shell/extensions/blur-my-shell@aunetx` |
| `user-theme@gnome-shell-extensions.gcampax.github.com` 50.4 | EGO pk 75092 (SHA-256 diverifikasi saat unduh) | `~/.local/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com` |
| dconf profile | `config/dconf-profile.json` | `enabled-extensions` (di-*merge*), `user-theme/name`, `color-scheme`, `accent-color`, `gtk-theme`, `wm/theme`, 4 key radius/style `blur-my-shell/popup` |

Hasil akhir meniru Control Center **macOS 26 (Tahoe)**: grid 4×4 berisi pil kaca
Wi-Fi/Bluetooth/AirDrop, kartu media MPRIS vertikal 2×2, tile bulat Airplane/Night
Light/Dark Style/Screenshot, pil Focus, lalu kartu kapsul Display dan Sound (track putih
tanpa knob), baris bulat Settings/Lock/Power, dan pill Edit Controls.

## Pemakaian

```bash
cd ~/Projects/quick-settings-installer

./install.sh --dry-run     # lihat semua aksi tanpa mengubah apa pun
./install.sh               # pasang (user-level, tanpa sudo)
# LOGOUT lalu LOGIN manual (GNOME Shell 50.1 Wayland meng-cache modul ESM;
# disable→enable tidak cukup)
./uninstall.sh             # kembalikan ke kondisi sebelum install.sh
./uninstall.sh --dry-run   # simulasi rollback
```

Setelah logout/login: tekan tombol sistem di pojok kanan atas (atau superkey lalu klik
area status) untuk melihat Control Center baru.

### Opsional: dependensi sistem

`./system/install-deps.sh` (satu-satunya script yang memakai `sudo`) memasang paket apt
dari `config/bootstrap.json` (`gnome-shell-extension-manager`, `yaru-theme-gtk`,
`yaru-theme-icon`, `fonts-noto-core`). Di Ubuntu Desktop standar semuanya sudah ada; script
akan bilang "already installed".

## Desain untuk OS baru

- **Tidak butuh backup awal.** Di mesin kosong, snapshot pre-install memang kosong/absen;
  `install.sh` mencatat ketiadaan tiap target (`0\t<path>` di `backup/targets.tsv`) dan
  nilai default dconf, jadi `uninstall.sh` cukup menghapus target yang baru dibuat dan
  me-reset key yang tadinya default.
- **Kalau target sudah ada** (mis. Anda menjalankan ulang di mesin yang sudah dimodifikasi),
  `install.sh` tidak menimpa cadangan mesin lama; ia mencatat target sebagai pre-existing
  (`1\t<path>`) sehingga `uninstall.sh` tidak akan menghapusnya.
- **`enabled-extensions` di-merge, tidak diganti.** UUID yang sudah ada dipertahankan;
  hanya 3 UUID modul ini yang ditambahkan jika belum ada. `uninstall.sh` hanya menarik
  kembali UUID yang ditambahkan install (berdasarkan snapshot membership), bukan
  mengosongkan daftar.
- **Key personal tidak pernah disentuh**: `favorite-apps`, `app-picker-layout`,
  keyboard shortcut, wallpaper, dsb. tidak ada di profile.
- **Jaringan saat install**: dua arsip pihak ketiga diunduh dari URL rilis EGO yang dipin,
  diverifikasi SHA-256 sebelum diekstrak (checksum salah → abort tanpa instalasi sebagian),
  lalu disimpan di cache `~/.cache/quick-settings-installer/` agar run berikutnya offline.
- **Tidak pernah** logout/reboot/lock/suspend/restart GNOME Shell; tidak pernah `sudo`.
- **Aman untuk sesi lama**: dconf hanya ditulis jika database user dconf
  (`$XDG_CONFIG_HOME/dconf/user`) benar-benar ada; tanpa itu script menolak menulis
  daripada jatuh ke database sistem.

## Struktur repo

```text
quick-settings-installer/
├── install.sh                     # installer user-level (idempoten)
├── uninstall.sh                   # rollback ke snapshot pre-install
├── config/
│   ├── dconf-profile.json         # key dconf + nilai
│   ├── thirdparty.json            # URL + SHA-256 arsip pihak ketiga
│   └── bootstrap.json             # paket apt opsional
├── source/
│   ├── macos-control-center@local/  # extension.js (3.049 baris), stylesheet.css, metadata.json, icons/*
│   └── MacQS/                       # gnome-shell/gnome-shell.css, README.md
├── system/
│   └── install-deps.sh            # opsional, memakai sudo
└── tools/
    └── helper.py                  # unduh/verifikasi/ekstrak, snapshot & apply dconf, restore
```

State/log installer ada di `~/.local/state/quick-settings-installer/` (backup + log
per run). Cache arsip di `~/.cache/quick-settings-installer/`.

## Batasan yang diketahui

- **AirDrop tile** membuka aplikasi LocalSend (`localsend_app.desktop`); bila LocalSend
  tidak terpasang, tile menampilkan "Not installed" dan tidak error. Installer ini tidak
  memasang LocalSend (bukan bagian Quick Settings).
- **MacQS** diambil dari file live mesin referensi; bagian base layer-nya adalah turunan
  stylesheet Yaru dark — atribusi/lisensi upstream perlu ditinjau sebelum distribusi
  publik.
- **Blur my Shell** di sini dipasang hanya untuk blur/radius popup; key `applications`,
  `dash-to-dock`, `overview`, `appfolder`, `panel` tidak diatur oleh profile (default
  extension). Itu sengaja: kita hanya mengatur yang memengaruhi tampilan Quick Settings.
- `macos-control-center@local` adalah salinan terbaru dari `src/` proyek
  `my-ubuntu-setup` (3.049 baris, dengan perbaikan lifecycle Phase 1/2); file live di
  mesin referensi sedikit lebih lama (2.854 baris). Jalankan `make deploy` di
  `my-ubuntu-setup` bila ingin menyamakan live.
