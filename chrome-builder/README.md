# NovaFlow Chrome Extension — Windows Builder

The NovaFlow repository is already a Chrome Manifest V3 extension. This helper downloads and builds the original source (from the `master` branch), without changing the extension's WhatsApp Web functionality.

## Usage

1. Install [Node.js LTS](https://nodejs.org).
2. Download this repository or extract it to a Windows folder.
3. Open the `chrome-builder` folder and run `BUILD-NOVAFLOW.cmd`.
4. Wait for **SUCCESS**, then open `chrome://extensions`.
5. Enable **Developer mode**, choose **Load unpacked**, and select `chrome-builder/NovaFlow-unpacked`.
6. Open WhatsApp Web, sign in and use NovaFlow's **Connect** action.

The builder also produces `NovaFlow-Chrome-Extension-v1.0.0.zip` with `manifest.json` at the ZIP root for packaging. The generated output and temporary workspace must not be committed.

The script needs an internet connection. It uses `npm ci` to honor `package-lock.json`, verifies the Manifest V3 output, and does not require administrator permissions. Run scripts only after reviewing them.

**Note:** This script downloads the latest `master` source at build time. For a reproducible release, pin the source to a commit SHA instead.

Do not use NovaFlow for unsolicited messaging or nonconsensual collection of group information.
