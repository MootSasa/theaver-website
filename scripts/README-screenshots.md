# Theaver Website Screenshot Pipeline

This directory contains the reproducible pipeline that captures real production screens from the `frontend` Flutter app and publishes `@1x`/`@2x` `.webp` and `.avif` screenshots into `website/public/screenshots/`.

## Regenerate All Screenshots After App UI Changes

From `website/` (inside WSL zsh):

```zsh
npm run capture:scenes
```

What this single command does:

1. **Captures Mini App WebView HTML (`499×550 @2x`)** using headless Chromium CDP from `scripts/scene-assets/miniapp/hangout-poll.html` for all `en`/`ru` × `light`/`dark` combinations.
2. **Boots real `frontend` widgets in Flutter** via `frontend/test/tools/export_marketing_scenes_test.dart` and `real_marketing_scenes_harness.dart`, seeding in-memory Drift SQLite tables, `ChatInstantCache`, `ProfileInstantCache`, `CallStateProvider`, `MiniAppSession`, and local assets from `scripts/scene-assets/`:
   - `hero-desktop` (`1200×750` -> `2400×1500`): real `TilingWorkspaceScaffold` with pinned `MainScreen` (`320px`) + `PrivateChatScreen` (`440px`) + `GroupChatScreen` (`438px`)
   - `chats-mobile` (`390×780` -> `780×1560`): mobile `MainScreen`
   - `calls-stream` (`880×550` -> `1760×1100`): `GroupCallScreen` (`1080p60` stream stage + 5 participants + Glass dock)
   - `bots-miniapp` (`880×550` -> `1760×1100`): `@pulse_events_bot` `PrivateChatScreen` + `MiniAppWebViewSheet`
   - `theme-glass` (`880×550` -> `1760×1100`): 2-pane split with `GlassMode.full`
   - `theme-classic` (`880×550` -> `1760×1100`): identical 2-pane split with `GlassMode.disabled`
3. **Slices hero panes & encodes assets** via `sharp`:
   - Extracts `hero-pane-chats` (`320×750`), `hero-pane-dialog` (`441×750`), and `hero-pane-inspector` (`439×750`) directly from `hero-desktop`.
   - Encodes all 9 scenes × 2 locales × 2 themes × `@1x`/`@2x` × WebP/AVIF (144 localized files + 24 root compatibility files) into `website/public/screenshots/`.
   - Exports 13 cropped WebP assets + 2 seamless `720×720` (`science_1.svg` / `space_1.svg`) wallpaper tiles into `website/public/screenshots/resizer-assets/` for the interactive two-chat tiling demo (`InteractivePaneResizer.astro`).

## Re-encode Existing Raw PNGs Only

If you already rendered PNGs into `/tmp/theaver_raw_scenes` (or custom `EXPORT_SCENES_DIR`) and only want to re-slice/re-encode without running Flutter:

```zsh
npm run capture:scenes:encode
```

## Reusable Scene Assets (`scripts/scene-assets/`)

- `avatars/` — `512×512` PNG user, group, channel, and bot avatars loaded via `file://` URIs.
- `media/` — inline chat photo (`960×640`), shared profile gallery tiles (`600×600`), and `1080p60` game stream frame (`1600×900`).
- `miniapp/hangout-poll.html` — responsive localized HTML Mini App fixture (`?locale=en|ru&theme=light|dark`).
