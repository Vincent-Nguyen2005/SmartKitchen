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
| `store/icon-512.png` (512², 32-bit with alpha) | Google Play hi-res icon (same look as `icon.png`) |
| `store/feature-1024x500.png` (24-bit, no alpha) + `.jpg` (quality 90) | Google Play feature graphic: the mark, "SmartKitchen" and the tagline "Quản lý bếp gia đình thông minh" on `#F4F7F2`. Text uses a system font (Segoe UI on Windows, else Arial / sans-serif) |
| `previews/` | For review only (`store-listing.png`: the feature graphic and the rounded hi-res icon); icon in square / round masks, adaptive and themed looks, a phone-sized splash |

**Using another logo:** replace `logo.svg` (or delete it and add `logo.png`): the mark alone on a transparent square
canvas, centred, with margin around it. Then run the script again. The in-app `<AppLogo>` (`src/components/AppLogo.tsx`)
draws the original mark from `src/components/brandMark.ts`; update that file too if the logo changes.
