# YouTube Looper

An Obsidian plugin for collecting and looping excerpts from YouTube videos. It works on desktop and iOS, with a hosted HTTPS player page for iOS embeds.

## Use

Create a clip link by adding `ytl=1` and the options you want to a YouTube URL:

```text
https://youtu.be/VIDEO_ID?t=12&end=20&loop=1&mute=1&speed=0.5&ytl=1
```

The link remains a normal YouTube link when the plugin is unavailable; YouTube honors its `t` start time. In Obsidian, the plugin shows a thumbnail and opens the clip in a player overlay. Use the pencil button to set start and end positions, change loop and mute, and copy a Markdown clip link.

The command **YouTube Looper: New clip from YouTube URL** opens the editor for a pasted YouTube URL. Supported URL forms are `youtu.be`, `youtube.com/watch?v=`, `/shorts/`, and `/embed/`.

## Install

Copy `main.js`, `manifest.json`, and `styles.css` into `.obsidian/plugins/youtube-looper/` in your vault, then enable **YouTube Looper** under Community plugins.

## iOS player hosting

The iOS Obsidian WebView uses a `capacitor://localhost` origin, which YouTube rejects for embedded playback. `docs/player/index.html` is the small static HTTPS page that supplies the required web origin. The plugin loads it only on iOS and talks to it with `postMessage`; it does not send playback data to a server other than the YouTube player.

Publish the repository's `docs/` directory with GitHub Pages, then set `HOSTED_PAGE` in `main.js` to the resulting `/player/` URL. Until that URL is published, iOS playback through this plugin will not work. Desktop uses YouTube's IFrame API directly.

## Development

The plugin is plain JavaScript and has no build step or external Obsidian dependencies. Copy the three plugin files to a test vault to try changes. The hosted page can be tested by serving `docs/` over HTTPS.
