# Shipper app

Accounts with the `SHIPPER` role (created by an admin in Quản trị › Người giao hàng) see only this shell (`App.tsx` + `navigation/appShell.ts`): no Kho, Đi chợ, Nấu ăn, Gia đình, capture bar, onboarding or health wizard.

| File | What it does |
|---|---|
| `ShipperHome.tsx` | No header block: the shared TopTab bar (icon above the label, active underline) with Đơn chờ · Đang giao · Lịch sử · Hồ sơ. "Hồ sơ" opens the profile sheet and keeps the list tab. **Đơn chờ**: waiting orders, nearest first when the phone's location is allowed, else oldest first; refreshed every 30 s while shown. **Đang giao**: mine. **Lịch sử**: mine, delivered or failed, last 30 days. Cards show short address, distance, item count, "Thu 675.000đ" and the order time. Pull-to-refresh, skeletons, empty and error states |
| `ShipperOrderDetail.tsx` | Map with the pin (OpenStreetMap in a WebView), full address, receiver with "Gọi" (tel:), note, the receipt (quantity with unit word, unit price after discount, original price struck through, line total) and "Tổng tiền cần thu". Actions: "Nhận đơn" (shows "Đơn đã có người nhận" when someone was faster), "Đã giao" with "Xác nhận đã giao và thu …?", "Không giao được" with a reason (Không liên lạc được / Sai địa chỉ / Khách từ chối nhận / Khác + text) |
| `components/MapFrame.tsx` | The Leaflet / OpenStreetMap page: react-native-webview on phones, an `iframe` on web (the WebView package is native-only); also used by the checkout map picker (two-way messages, web accepts only its own iframe's coordinate messages) |
| `ShipperRouteMap.tsx` | Tapping the small map opens it full screen. It shows the customer's pin and the shipper's position (location asked there), and draws the driving route from the public OSRM demo server (`router.project-osrm.org`) with distance and ETA ("5,2 km · 12 phút"). If routing fails it draws a dashed straight line with the straight-line distance. "Vị trí của tôi" reloads both. A small "Mở bằng ứng dụng bản đồ" link at the bottom opens the phone's map app, only when tapped; nothing opens another app on its own. The route loads once on open and again on "Vị trí của tôi"; there is no live tracking. **The OSRM demo server is for development / demo use only**: use a self-hosted OSRM or a commercial routing API in production |
| Top bar "Hồ sơ" → `ShipperProfileSheet.tsx` | Same header as users (`ProfileHeader`: avatar with Chụp ảnh / Chọn ảnh, name saved by itself; avatar upload needs no family), phone, email, "<n> đơn đã giao", "Đăng xuất" with a confirm. The phone number is editable and saved by itself like the name (Vietnamese mobile number, stored as 0xxxxxxxxx, "Số điện thoại đã được sử dụng" when another account has it). Customers see the new number on their SHIPPING orders and admins in Giao hàng right away (profiles are read fresh, not cached) |
| Bottom bar (shared `CaptureBar`) | **Chụp ảnh** · **Bản đồ** (centre, round, prominent) · **Tiền thu**. Rendered after the list inside the safe area, so it never covers content |
| `DeliveryPhotoSheet.tsx` | "Chụp ảnh giao hàng" (optional proof of delivery): from the bar (straight to my active order) or the order detail. Camera or library, not cropped, resized on the phone to ≤ 1024 px JPEG. A new photo replaces the old one while SHIPPING. Only admins see it (Quản trị › Đơn hàng › "Ảnh giao hàng", tap to enlarge) |
| `ShipperMap.tsx` | Full-screen OpenStreetMap: my SHIPPING orders (orange), nearby waiting orders (grey), my position (blue dot, only when location is on). The position is fetched on open and on "Vị trí của tôi"; no tracking, no system dialog by itself. Tapping a pin shows a card (address, COD amount, distance) with "Mở đơn" and, for waiting orders, "Nhận đơn". The position is never stored, and admins never see it |
| `ShipperCash.tsx` | "Tiền thu": cash collected on delivery and handed over to the company (shippers are employees; it is never called income). "Tiền đã thu hôm nay" with the amount and "<n> đơn đã giao"; Hôm nay / 7 ngày / Tháng này with ‹ › (Vietnam days, by delivery time); delivered orders (time, receiver, amount). Same totals as that shipper's row in Quản trị › Doanh thu |
| Calls | "Gọi" (big green button) and "Nhắn tin" (sms: with "Shipper SmartKitchen đang giao đơn hàng của bạn.") in the order detail; a "Gọi" button on SHIPPING cards. Both open the phone's own apps with one tap (no in-app calling) |
| `shipper.ts` | Types and pure helpers (texts, distance, links, map pages, OSRM URL / parsing / straight-line fallback), covered by `shipper.test.ts` |
| `shipperApi.ts` | shopping-list-service `/api/shopping-list/shipper/orders*` |

A locked account is refused by the server (403) and can no longer sign in ("Tài khoản đã bị khóa").

## Location (calm, `services/location.ts`)

- **Off:** every one-shot position first checks that device location is on (`hasServicesEnabledAsync`). If it's off, nothing is requested and no system dialog appears. Instead our banner shows "Định vị đang tắt — bật định vị để xem vị trí của bạn"; its "Bật định vị" asks the system once (Android `enableNetworkProviderAsync`), and only when tapped.
- **Request:** then the permission, then one position at `Accuracy.Balanced` with `mayShowUserSettingsDialog: false`, so Android's "improve location accuracy" (Google) prompt never pops up. No tracking.
- **Without a position** (declined, denied or off): the map shows only the customer's pin and the address. The "Đơn chờ" list stays oldest first.
- The decision rules live in `services/locationState.ts` (tested). The same helper is used by the checkout ("Dùng vị trí hiện tại", map picker).

## One active delivery

A shipper delivers one order at a time. Waiting orders still show in Đơn chờ and on the map, but while an order is being delivered "Nhận đơn" is disabled (order detail, map pin card) with "Giao xong đơn hiện tại để nhận đơn mới", which Đơn chờ cards also show. The server refuses it too (409 "Bạn đang giao một đơn khác").
