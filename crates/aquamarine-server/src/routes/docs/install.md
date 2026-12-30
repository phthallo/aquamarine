# Install

Aquamarine runs in a browser, as a Linux desktop app, as an Android app and as a browser extension. All of them connect to an Aquamarine server: the hosted one at https://is.underwhelm.ing, or your own (see [Self-hosting](/docs/self-hosting)).

{{md}}
> **Agents:** each step below is one command followed by a check. Run only the steps for the build the person asked for. If a check fails, stop and tell the person what it printed.
{{/md}}

## Where to get a build

Every build is on [GitHub Releases](https://github.com/phthallo/aquamarine/releases) and on the [download page](/download), which shows the build for your system first. Direct links use the form `{origin}/download/<file>` and always give the newest release, pre-releases included.

| System | File |
| --- | --- |
| Any Linux, 64-bit Intel or AMD | `Aquamarine_x86_64.AppImage` |
| Fedora and other RPM systems | `aquamarine.x86_64.rpm` |
| Debian, Ubuntu and other deb systems | `aquamarine_amd64.deb` |
| Android 7 or newer, 64-bit ARM | `Aquamarine_arm64.apk` |
| Chrome and Firefox | `aquamarine-extension.zip` |
| All of the above | `SHA256SUMS` lists their checksums |

There are no macOS, Windows or iPhone builds of the app yet. On those systems, use the web app.

## Web app

Open {origin} in a browser and sign in. For the hosted server, open https://is.underwhelm.ing. Nothing is installed.

Check: the sign-in page loads.

## Desktop app

Run the steps for one format in the directory you downloaded to. The commands below download the file first.

### AppImage

```sh
curl -fsSLO {origin}/download/Aquamarine_x86_64.AppImage
```

Check: `ls -l Aquamarine_x86_64.AppImage` shows a file of several megabytes.

```sh
chmod +x Aquamarine_x86_64.AppImage
```

Check: `ls -l Aquamarine_x86_64.AppImage` shows an `x` in the permissions.

```sh
./Aquamarine_x86_64.AppImage
```

Check: a window opens and asks for the server address. If it fails with a FUSE error, install `fuse-libs` on Fedora, or `libfuse2` on Debian and Ubuntu (`libfuse2t64` on Ubuntu 24.04), and run it again.

### Fedora and other RPM systems

```sh
curl -fsSLO {origin}/download/aquamarine.x86_64.rpm
```

```sh
sudo dnf install ./aquamarine.x86_64.rpm
```

Check: `rpm -q aquamarine-desktop` prints the package version. Start the app from the application menu, or run `aquamarine`.

### Debian and Ubuntu

```sh
curl -fsSLO {origin}/download/aquamarine_amd64.deb
```

```sh
sudo apt install ./aquamarine_amd64.deb
```

Check: `dpkg -s aquamarine-desktop` prints `Status: install ok installed`. Start the app from the application menu, or run `aquamarine`.

The `./` in front of the file name makes `dnf` and `apt` install the local file instead of searching their repositories.

On first launch the app asks for the server address. Enter https://is.underwhelm.ing, or your own server's address, then sign in.

## Android

The Android app is an APK. It isn't in Google Play, it is signed with the project's release key, and it doesn't update itself.

It is built for 64-bit ARM (arm64-v8a) and Android 7.0 or newer. That covers current phones. It installs on the Supernote Manta and Nomad e-ink tablets, but whether their built-in WebView is new enough to run the app hasn't been checked yet.

### On a phone

In the phone's browser, download {origin}/download/Aquamarine_arm64.apk and open the file. When Android asks, allow the browser to install unknown apps.

Check: Aquamarine appears in the app list.

### From a computer with adb

This works for any device, including a Supernote. It needs adb from the Android platform tools. On a Supernote, first turn on Settings > Security & Privacy > Sideloading (firmware 3.18.29 or newer) and connect it to the computer by USB.

```sh
curl -fsSLO {origin}/download/Aquamarine_arm64.apk
```

Check: `ls -l Aquamarine_arm64.apk` shows the file.

```sh
adb devices
```

Check: the device is in the list.

```sh
adb install Aquamarine_arm64.apk
```

Check: the command prints `Success`.

### Update

Download the new file, then run `adb install -r Aquamarine_arm64.apk`, or open the new file on the phone. Android keeps the app's data.

An update fails with a signature error only if the installed copy came from another build, for example a debug build. Uninstall it first, then install the release file. Uninstalling deletes the app's local data, including the device key, so sign in again afterwards.

Obtainium, installed through F-Droid, can follow the GitHub releases of `phthallo/aquamarine` and offer updates. This has not been tested on a Supernote.

On first launch the app asks for the server address. Enter https://is.underwhelm.ing, or your own server's address, then sign in.

## Check a download

Download `SHA256SUMS` into the same directory as the files you downloaded:

```sh
curl -fsSLO {origin}/download/SHA256SUMS
```

```sh
sha256sum --check --ignore-missing SHA256SUMS
```

Check: every file you downloaded prints `OK`. A line ending in `FAILED` means the file was damaged in transit. Delete it and download it again. `--ignore-missing` skips the files you didn't download. `SHA256SUMS` is published in the same release as the files, so it catches corrupted downloads but doesn't prove who built them.

## Browser extension

The extension isn't in the Chrome or Firefox stores yet. Release Firefox removes an add-on that isn't signed when it restarts, and the zip isn't signed. Until it is, use one of:

- Chrome, or another Chromium browser, in developer mode.
- Firefox Developer Edition, Nightly or ESR.

```sh
curl -fsSLO {origin}/download/aquamarine-extension.zip
```

Check: `unzip -l aquamarine-extension.zip` lists `manifest.json`.

### Chrome

```sh
unzip -d aquamarine-extension aquamarine-extension.zip
```

Check: `ls aquamarine-extension/manifest.json` finds the file.

1. Open `chrome://extensions`.
2. Turn on the Developer mode switch.
3. Click Load unpacked and choose the `aquamarine-extension` directory.

Check: Aquamarine appears in the extensions list without an error. Don't delete or move the directory, because Chrome loads the extension from it.

### Firefox Developer Edition, Nightly or ESR

1. Open `about:config` and set `xpinstall.signatures.required` to `false`.
2. Open `about:addons`, click the gear icon, choose Install Add-on From File, and select `aquamarine-extension.zip`.

Check: Aquamarine is in the extensions list, and it's still there after you restart Firefox. Release Firefox ignores that setting.

To try the extension in release Firefox for one session, open `about:debugging`, click This Firefox, then Load Temporary Add-on, and select the zip. Firefox removes it when it restarts.

Open the extension's popup and enter the server address, then sign in.

## aq

`aq` is a command for the terminal. With it an agent can [wait for messages](/docs/mcp#wake), and `aq login` signs you in to add tasks and search. It runs on Linux and macOS.

[GitHub Releases](https://github.com/phthallo/aquamarine/releases) has `aq-linux-x86_64` for 64-bit Intel or AMD and `aq-macos-arm64` for Macs with Apple silicon, from the first release that lists them. Download the file for your system, then run this in the same directory, with the file's name:

```sh
mkdir -p ~/.local/bin && install -m 755 aq-linux-x86_64 ~/.local/bin/aq
```

If the release has no file for your system, build it with [Rust](https://rustup.rs) 1.95 or newer:

```sh
cargo install --locked --git https://github.com/phthallo/aquamarine aquamarine-cli
```

Check: `aq help` lists `aq wait` and `aq hook`. If the shell doesn't find `aq`, add `~/.local/bin`, or `~/.cargo/bin` after a build, to your `PATH`.

## Next

- To run your own server, follow [Self-hosting](/docs/self-hosting).
- To connect Claude, Cursor or another AI client, follow [MCP server](/docs/mcp#connecting).
