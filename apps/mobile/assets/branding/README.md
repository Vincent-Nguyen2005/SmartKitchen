# SmartKitchen branding

`logo.svg` is the source: an original mark (a minimal chef hat with a leaf cut out of it, theme primary `#2F6B5F`,
no text). Everything else here is generated from it:

```sh
node apps/mobile/scripts/branding/generate.mjs
```

| File | Used for |
|---|---|
| `icon.png` (1024²) | App icon (`icon` in `app.config.ts`): the mark on the theme background `#F4F7F2` |
| `adaptive-icon.png` (1024², transparent) | Android adaptive icon foreground (background colour `#F4F7F2`) |
| `monochrome-icon.png` (1024², white on transparent) | Android 13+ themed icon |
| `splash-icon.png` (1024², transparent) | Splash (`expo-splash-screen` plugin, 200 dp wide on `#F4F7F2`) |
| `favicon.png` (64²) | Web |
| `previews/` | For review only: icon in square / round masks, adaptive and themed looks, a phone-sized splash |

**Using another logo:** replace `logo.svg` (or delete it and add `logo.png`): the mark alone on a transparent square
canvas, centred, with margin around it. Then run the script again. The in-app `<AppLogo>` (`src/components/AppLogo.tsx`)
draws the original mark from `src/components/brandMark.ts`; update that file too if the logo changes.
