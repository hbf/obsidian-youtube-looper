# YouTube Looper

An Obsidian plugin for collecting and looping excerpts from YouTube videos. It works on desktop and iOS, with a hosted HTTPS player page for iOS embeds.

## Use

Create a clip link by adding `ytl=1` and the options you want to a YouTube URL:

```text
https://youtu.be/VIDEO_ID?t=12&end=20&loop=1&mute=1&speed=0.5&ytl=1
```

The link remains a normal YouTube link when the plugin is unavailable; YouTube honors its `t` start time. In Obsidian, Markdown clip links show a thumbnail and open in a player overlay. Plain YouTube URLs and ordinary YouTube links have a small `+` button that converts them into clip links with `ytl=1`. Use the pencil button to set start and end positions, change playback options, then update the source link or copy a new Markdown clip link. The **Use Title** and **Use Time** checkboxes control the generated link label; in-place edits can be undone with Obsidian's Undo command.

The command **YouTube Looper: New clip from YouTube URL** opens the editor for a pasted YouTube URL. Supported URL forms are `youtu.be`, `youtube.com/watch?v=`, `/shorts/`, and `/embed/`.

## Install

Copy `main.js`, `manifest.json`, and `styles.css` into `.obsidian/plugins/youtube-looper/` in your vault, then enable **YouTube Looper** under Community plugins.

## iOS player hosting

The iOS Obsidian WebView uses a `capacitor://localhost` origin, which YouTube rejects for embedded playback. `docs/player/index.html` is the small static HTTPS page that supplies the required web origin. The plugin loads it only on iOS and talks to it with `postMessage`; it does not send playback data to a server other than the YouTube player.

GitHub Pages serves the `docs/` directory at <https://hbf.github.io/obsidian-youtube-looper/>. Desktop uses YouTube's IFrame API directly.

YouTube playback inside iOS browsers can remain stuck buffering even when the same video plays in the YouTube app. If that happens, manually scrub the YouTube timeline slightly, then tap its Play button directly. This needs a direct user gesture; the plugin cannot trigger the same recovery programmatically. The plugin displays this workaround in the player.

## Development

The plugin is plain JavaScript and has no build step or external Obsidian dependencies. Run `node --test` to verify link detection, conversion, URL preservation, and generated labels. Copy the three plugin files to a test vault to try changes. The hosted page is served from `docs/` on GitHub Pages.
