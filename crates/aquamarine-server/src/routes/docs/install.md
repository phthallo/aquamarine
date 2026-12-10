# Install

Aquamarine runs in a browser, as a Linux desktop app and as a browser extension. All of them connect to an Aquamarine server: the hosted one at https://is.underwhelm.ing, or your own (see [Self-hosting](/docs/self-hosting)).

{{md}}
> **Agents:** each step below is one command followed by a check. Run only the steps for the build the person asked for. If a check fails, stop and tell the person what it printed.
{{/md}}

## Where to get a build

Every build is on [GitHub Releases](https://github.com/phthallo/aquamarine/releases/latest) and on the [download page](/download), which shows the build for your system first. Direct links use the form `https://github.com/phthallo/aquamarine/releases/latest/download/<file>`.

| System | File |
| --- | --- |
| Any Linux, 64-bit Intel or AMD | `Aquamarine_x86_64.AppImage` |
| Fedora and other RPM systems | `aquamarine.x86_64.rpm` |
| Debian, Ubuntu and other deb systems | `aquamarine_amd64.deb` |
| Chrome and Firefox | `aquamarine-extension.zip` |
| All of the above | `SHA256SUMS` lists their checksums |

There are no macOS, Windows or Android builds yet. On those systems, use the web app.

## Web app

Open {origin} in a browser and sign in. For the hosted server, open https://is.underwhelm.ing. Nothing is installed.

Check: the sign-in page loads.

## Desktop app

Run the steps for one format in the directory you downloaded to. The commands below download the file first.

### AppImage

```sh
curl -fsSLO https://github.com/phthallo/aquamarine/releases/latest/download/Aquamarine_x86_64.AppImage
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
curl -fsSLO https://github.com/phthallo/aquamarine/releases/latest/download/aquamarine.x86_64.rpm
```

```sh
sudo dnf install ./aquamarine.x86_64.rpm
```

Check: `rpm -q aquamarine-desktop` prints the package version. Start the app from the application menu, or run `aquamarine`.

### Debian and Ubuntu

```sh
curl -fsSLO https://github.com/phthallo/aquamarine/releases/latest/download/aquamarine_amd64.deb
```

```sh
sudo apt install ./aquamarine_amd64.deb
```

Check: `dpkg -s aquamarine-desktop` prints `Status: install ok installed`. Start the app from the application menu, or run `aquamarine`.

The `./` in front of the file name makes `dnf` and `apt` install the local file instead of searching their repositories.

On first launch the app asks for the server address. Enter https://is.underwhelm.ing, or your own server's address, then sign in.

## Check a download

Download `SHA256SUMS` into the same directory as the files you downloaded:

```sh
curl -fsSLO https://github.com/phthallo/aquamarine/releases/latest/download/SHA256SUMS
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
curl -fsSLO https://github.com/phthallo/aquamarine/releases/latest/download/aquamarine-extension.zip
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

## Next

- To run your own server, follow [Self-hosting](/docs/self-hosting).
- To connect Claude, Cursor or another AI client, follow [MCP server](/docs/mcp#connecting).
