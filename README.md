# My System dotfiles

My `~/.config` for a fast, simple Arch Linux desktop. Few moving parts, small scripts that are easy to edit by hand. Colors for the whole desktop are generated from the wallpaper.

## Core

The parts the setup is built around. Everything else (browser, editor, AUR helper, apps) is your choice.

- Compositor: MangoWM (Wayland, dwm-like tiling), bar: Mangobar
- Terminal: foot (server mode, `footclient`), shell: zsh
- Launcher: fuzzel, with `fuzzel-settings` as the settings menu
- Wallpaper: `awww`, with colors from `wallcolors`

## Install

On a fresh Arch install, as a normal user with sudo:

```sh
git clone https://github.com/TR11S/dotfiles.git /tmp/dotfiles
/tmp/dotfiles/setup/install.sh      # menu, summary, y/n, then apply
```

The script puts the repo in `~/.config`, installs the packages the configs need (`setup/arch/packages.txt`), links `bin/*` into `~/.local/bin` and sets up the system files and services. Re-run one step later with `~/.config/setup/install.sh <step>`. Before running it, edit the personal settings at the top of `setup/install.sh` (timezone, locale, keymap, services) and the keyboard layout in `mango/config.conf`.

Reboot afterwards, then pick a wallpaper with `SUPER+,` → wallpaper. The colors follow.

## Most important keybinds

| keys | action |
|---|---|
| `SUPER+Return` | terminal |
| `SUPER+Space` | launcher |
| `SUPER+,` | settings menu (wifi, sound, brightness, wallpaper, power, ...) |
| `SUPER+q` | close window |
| `SUPER+h/j/k/l` | focus window (add `SHIFT` to move it) |
| `SUPER+1..9` | go to workspace (add `SHIFT` to send the window there) |
| `SUPER+f` | fullscreen |
| `SUPER+SHIFT+Space` | toggle floating |
| `SUPER+n` | switch layout |
| `SUPER+Esc` | lock screen |
| `SUPER+SHIFT+r` | reload mango config |

The full list is in `mango/config.conf`.

## My scripts

In `bin/`, symlinked into `~/.local/bin`. Each starts with a header that explains its usage.

- `wallcolors`: generates the palette from the wallpaper and writes it into the app configs. Don't hand-edit generated colors.
- `fuzzel-settings`: the settings menu behind `SUPER+,`.
- `edit`: find a file in `$HOME` with fzf and open it.
- `pick`: go through the files in a folder one by one and run a command on the ones you confirm.
- `reminder`: desktop reminders as systemd timers.
- `battery-notify`: low-battery notification.
- `ask`, `tok`: quick LLM question from the shell, token counter.

## Conventions

- `.gitignore` is an allowlist: add `!/appname/` there before tracking a new config dir.
- Generated files (`colors.ini`, `colors.css`, ...) are not tracked.
- API keys go in `~/.secrets` (mode 600, sourced by the shell, not in the repo).
- If a change needs a new package, `/etc` file or service, update `setup/` too. The header of `setup/install.sh` explains how.

## My Pi Agent setup

My [pi](https://pi.dev) agent config is in `pi/`: a base prompt, one file per role, and a few small extensions.  See [`pi/README.md`](pi/README.md).
