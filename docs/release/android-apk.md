# Build APK Android cho buổi demo (EAS Build)

APK của `apps/mobile` gọi thẳng server production `https://smartkitchen-demo.eastasia.cloudapp.azure.com`, build trên cloud của Expo (EAS Build).

**Cấu hình nằm ở:**
- `apps/mobile/app.config.ts`: nguồn cấu hình duy nhất (không còn `app.json`);
- `apps/mobile/eas.json`: profile `preview` (APK, cài trực tiếp) và `production` (AAB cho Play Store, chưa dùng).

| Thông tin | Giá trị |
|---|---|
| Tên app | SmartKitchen |
| Package Android | `com.smartkitchen.mobile` (**không bao giờ đổi**: đổi là thành app khác, máy đã cài không cập nhật được) |
| Version | `1.0.0`; `versionCode` do EAS tự tăng mỗi lần build (`appVersionSource: remote`) |
| API | `EXPO_PUBLIC_API_BASE_URL` trong `eas.json` (không phải bí mật). `.env.local` trên PC **không** được gửi lên EAS |

**Bí mật, không bao giờ commit, gửi qua chat hay dán vào issue:**
- **FCM service-account key (JSON):** ai có file này có thể gửi push tới mọi máy cài app;
- **keystore Android và mật khẩu của nó:** mất nó thì không phát hành bản cập nhật cho máy đã cài được.

`google-services.json` không phải bí mật nhưng cũng không commit. `.gitignore` đã chặn sẵn các file này: `google-services.json`, `*firebase-adminsdk*.json`, `*service-account*.json`, `*.jks`, `*.keystore`, `credentials.json`, `*.apk`, `*.aab`.

Mọi lệnh dưới đây chạy trong PowerShell, tại thư mục `D:\Github\SmartKitchen\apps\mobile`.

## a. Đăng nhập Expo (Huy tự làm)

```powershell
cd D:\Github\SmartKitchen\apps\mobile
npx eas-cli@latest login
npx eas-cli@latest whoami
```

- **Kiểm tra:** `whoami` in ra tên tài khoản Expo của bạn.
- **Lưu ý:** tự gõ mật khẩu vào terminal; không đưa mật khẩu hay token Expo cho ai, kể cả Claude.
- **Nếu lỗi:** `Not logged in` thì chạy lại `login`. Tài khoản đăng nhập bằng Google/GitHub: đặt mật khẩu ở expo.dev › Account settings, hoặc dùng `npx eas-cli@latest login --sso`.

## b. Tạo hoặc liên kết project EAS

**Đã làm (30/11/2026):** project `@nguyenvanhuy/smartkitchen`, ID `dc719180-4987-456e-92bd-fe54e86d235b`. ID đã được điền vào 3 chỗ:
1. `app.config.ts`: `const EAS_PROJECT_ID` (thành `extra.eas.projectId`) và `owner: "nguyenvanhuy"`;
2. `eas.json` › `build.preview.env.EXPO_PUBLIC_EAS_PROJECT_ID`;
3. `eas.json` › `build.production.env.EXPO_PUBLIC_EAS_PROJECT_ID`.

App dùng biến `EXPO_PUBLIC_EAS_PROJECT_ID` để xin Expo push token. ID không phải bí mật.

Làm lại từ đầu (project mới hoặc tài khoản khác):

```powershell
npx eas-cli@latest init --account <tài khoản> --non-interactive
```

- Vì `app.config.ts` là cấu hình động, `eas init` **không tự ghi** được projectId. Lệnh in ra ID rồi kết thúc bằng `project:init command failed`; như vậy là bình thường. Điền ID đó vào 3 chỗ ở trên và sửa `owner`.
- **Kiểm tra:**
  - `npx eas-cli@latest project:info` in ra `fullName @nguyenvanhuy/smartkitchen` và đúng ID;
  - `npx expo config --type public` có `extra.eas.projectId`;
  - `npx eas-cli@latest config --platform android --profile preview --non-interactive` không báo lỗi.
- **Nếu lỗi:**
  - `eas.json is not valid`: đọc dòng chi tiết bên dưới. Ví dụ: một biến trong `env` **không được để chuỗi rỗng**; xóa khóa đó thay vì để `""`.
  - Project đã tồn tại trên expo.dev: dùng `npx eas-cli@latest init --id <ID> --non-interactive`.
  - Slug khác: slug trong `app.config.ts` là `smartkitchen`, project trên expo.dev phải cùng slug.

## c. Firebase (cần cho push trên APK)

Bản APK độc lập nhận push qua Firebase Cloud Messaging (FCM). Expo Go thì không cần bước này.

### c1. Tạo project và app Android

1. Vào https://console.firebase.google.com › **Add project** › tên `SmartKitchen`. Google Analytics: tắt cũng được.
2. Trong project: **Add app › Android**.
   - Android package name: `com.smartkitchen.mobile` (đúng từng ký tự).
   - App nickname tùy ý. SHA-1: bỏ trống (push không cần).
3. Bấm **Download google-services.json**. Lưu vào `D:\Github\SmartKitchen\apps\mobile\google-services.json` (git bỏ qua file này). Bỏ qua các bước "Add Firebase SDK": Expo tự lo.

### c2. Đưa `google-services.json` lên EAS (không commit)

```powershell
npx eas-cli@latest env:set --name GOOGLE_SERVICES_JSON --type file --value .\google-services.json --visibility sensitive --environment preview --environment production
```

Khi build, EAS đặt biến `GOOGLE_SERVICES_JSON` thành đường dẫn tới file đã upload. `app.config.ts` dùng nó cho `android.googleServicesFile`.

- **Kiểm tra:**
  - `npx eas-cli@latest env:list preview` có dòng `GOOGLE_SERVICES_JSON` (kiểu file).
  - `git status` **không** liệt kê `google-services.json`.
- **Nếu lỗi:** biến đã có thì chạy lại cùng lệnh (`env:set` ghi đè). Thiếu biến này thì build vẫn thành công, nhưng app báo lỗi khi xin push token và không nhận được push.

### c3. Khóa FCM V1 (service account) cho Expo — BÍ MẬT

1. Firebase console › ⚙ **Project settings › Service accounts › Generate new private key › Generate key**. Một file JSON được tải về.
2. Chuyển file đó ra **ngoài repo**, ví dụ `%USERPROFILE%\secrets\smartkitchen\fcm-service-account.json`. Đừng để trong `D:\Github\SmartKitchen`.
3. Upload lên EAS:

   ```powershell
   npx eas-cli@latest credentials -p android
   ```

   Chọn: build profile `preview` › **Google Service Account** › **Manage your Google Service Account Key for Push Notifications (FCM V1)** › **Set up a Google Service Account Key for Push Notifications (FCM V1)** › **Upload a new service account key**. Nhập đường dẫn file ở bước 2.

- **Kiểm tra:** chạy lại `npx eas-cli@latest credentials -p android` (profile `preview`). Mục **Push Notifications (FCM V1)** hiện email dạng `firebase-adminsdk-...@<project>.iam.gserviceaccount.com`. Trên expo.dev › project › **Credentials › Android** cũng thấy mục này.
- **Nếu lỗi:**
  - Push về sau báo `InvalidCredentials` hoặc lỗi FCM: kiểm tra Firebase console › Project settings › **Cloud Messaging** thấy "Firebase Cloud Messaging API (V1): Enabled".
  - Khóa và package phải cùng project Firebase với `google-services.json`.
- Upload xong thì có thể xóa file JSON ở máy, hoặc giữ ở thư mục bí mật ngoài repo. Không gửi cho ai.

## d. Keystore Android (để EAS tạo và giữ)

Keystore ký APK. Mọi bản cập nhật phải ký cùng keystore thì mới cài đè lên bản cũ được. Tạo **trước** lần build đầu tiên, vì build `--non-interactive` không tự tạo được:

```powershell
npx eas-cli@latest credentials -p android
```

Chọn: profile `preview` › **Keystore: Manage everything needed to build your project** › **Set up a new keystore** › **Generate new keystore**. EAS tạo và lưu keystore trên server Expo. Profile `production` dùng chung keystore vì cùng package.

**Tải bản sao lưu (nên làm ngay):**
1. Cùng menu, chọn **Keystore › Download existing keystore**. Lệnh in ra mật khẩu keystore và key, rồi lưu file `.jks` vào thư mục hiện tại.
2. Chuyển ngay file `.jks` ra ngoài repo, ví dụ `%USERPROFILE%\secrets\smartkitchen\`.
3. Lưu các mật khẩu vào trình quản lý mật khẩu.

- **Kiểm tra:**
  - `credentials -p android` hiện **Keystore** có `Type JKS`, `Key Alias` và các fingerprint SHA-1/SHA-256.
  - `git status` không có file `.jks`.
- **Nếu lỗi:** lỡ tải file vào trong repo thì git đã bỏ qua `*.jks`, nhưng vẫn phải chuyển nó ra ngoài.

## e. Build, tải và cài APK

```powershell
npx eas-cli@latest build -p android --profile preview
```

- **Theo dõi:**
  - Terminal in link `https://expo.dev/accounts/<tài khoản>/projects/smartkitchen/builds/<id>`; mở link để xem log từng bước.
  - Hoặc thêm `--no-wait` để terminal không phải chờ, rồi xem ở expo.dev › project › **Builds**.
  - Có thể xem danh sách bằng `npx eas-cli@latest build:list --platform android --limit 5`.
  - Gói free có hàng đợi: chờ vài phút tới hơn 1 giờ, build khoảng 15–30 phút.
- **Tải:** trang build có nút **Install** (link và mã QR) và **Download** (file `.apk`).
- **Cài trên điện thoại Android:**
  1. Mở link hoặc quét QR trên điện thoại, rồi tải `.apk`.
  2. Mở file. Lần đầu Android hỏi: cho phép trình duyệt hoặc trình quản lý file **"Cài ứng dụng không rõ nguồn gốc"** (Settings › Apps › Special access › Install unknown apps).
  3. Play Protect cảnh báo thì chọn **Vẫn cài đặt** (bản build nội bộ, không qua Play Store).
- **Chia sẻ cho tester:** gửi link trang build hoặc ảnh QR. Build `distribution: internal` có trang cài đặt cho người có link. Bản sau ký cùng keystore nên tester cài đè, không mất đăng nhập.
- **Kiểm tra:**
  - Build `finished`; trong log, bước "Read app config" có `com.smartkitchen.mobile`.
  - Trên điện thoại: icon SmartKitchen (nón đầu bếp có lá), splash nền `#F4F7F2`.
- **Nếu lỗi:**
  - `Generating a new Keystore is not supported in --non-interactive mode`: làm bước d.
  - Lỗi ở bước "Install dependencies": mở log. Repo là monorepo pnpm; EAS cài cả workspace bằng `pnpm@9.15.4` (corepack). Chạy lại một lần với `--clear-cache`.
  - Lỗi `File google-services.json is missing`: biến `GOOGLE_SERVICES_JSON` chưa có trong môi trường `preview` (bước c2).
  - App mở lên báo không kết nối được: thử `https://smartkitchen-demo.eastasia.cloudapp.azure.com/health` trên trình duyệt của chính điện thoại đó.

## f. Phía server

- `PUSH_PROVIDER=expo` đã đặt trong `~/SmartKitchen/.env` trên VM (deploy Azure, bước 5). Kiểm tra mà không in giá trị: `grep -c '^PUSH_PROVIDER=expo$' ~/SmartKitchen/.env` in ra `1`.
- `EXPO_ACCESS_TOKEN` **chỉ cần** khi bật "Enhanced Security for Push Notifications" của project trên expo.dev (mặc định tắt). Nếu bật:
  1. tạo access token ở expo.dev › Account settings › **Access tokens**;
  2. thêm `EXPO_ACCESS_TOKEN=...` vào `.env` trên server bằng `nano` (không dán vào chat);
  3. chạy `sk up -d notification-service`.
- Không cần sửa code server: server gửi push không kèm `channelId`, Expo giao vào kênh `default`. App tạo kênh này ("Thông báo", mức quan trọng cao) trước khi xin quyền.

## g. Checklist test trên APK đã cài

Dùng tài khoản thật trên server production.

| # | Hạng mục | Kỳ vọng |
|---|---|---|
| 1 | Icon, tên, splash | Icon nón đầu bếp; tên "SmartKitchen"; splash logo trên nền xanh nhạt; Android 13+ có themed icon |
| 2 | Đăng nhập / quên mật khẩu | Đăng nhập được; email OTP và đặt lại mật khẩu tới hộp thư |
| 3 | Quyền thông báo | Lần đầu đăng nhập Android 13+ hỏi quyền thông báo; đồng ý thì server có device token (Thông báo không báo lỗi) |
| 4 | Kho | Danh sách, thêm, sửa, xóa, sắp xếp; ảnh món hiển thị |
| 5 | Camera và ảnh | Lần đầu hỏi quyền camera (lời nhắc tiếng Việt); chụp ảnh, chọn ảnh từ thư viện; quét mã vạch, quét QR gia đình |
| 6 | Nhận diện ảnh | Chụp thực phẩm, có gợi ý tên món (lần đầu có thể chậm vài giây) |
| 7 | Thực đơn / Lịch | Xem, tạo thực đơn tuần; "Tuần này còn thiếu" |
| 8 | Đi chợ | Giỏ hàng; Đặt hàng hỏi quyền vị trí (chỉ khi dùng); bản đồ chọn địa chỉ hiện tile |
| 9 | Đơn hàng và giao hàng | Đặt đơn; tài khoản shipper nhận đơn, bản đồ shipper; giao kèm ảnh; người đặt thấy "Đã giao" |
| 10 | Push khi app mở (foreground) | Thông báo mới hiện trong danh sách Thông báo (xem ghi chú bên dưới) |
| 11 | Push khi app chạy nền | Banner hiện với icon trắng trên thanh trạng thái, màu `#2F6B5F`; bấm mở đúng màn hình |
| 12 | Push khi app bị tắt hẳn | Vẫn nhận banner; bấm vào mở app tới Lịch / Đơn hàng |
| 13 | Hẹn giờ nấu (Cooking mode) | Hết giờ: rung + thông báo có âm thanh |
| 14 | Mạng chậm / mất mạng | Bật chế độ máy bay: thông báo lỗi tiếng Việt, có "Thử lại"; bật lại thì tải được, app không crash |
| 15 | Xoay màn hình | App giữ dọc (portrait) |

Ghi chú mục 10: khi app đang mở, Android không tự hiện banner cho push. App chỉ hiện banner khi đang ở Cooking mode.

**Push thử nhanh:** Expo Push Tool https://expo.dev/notifications. Dán Expo push token của máy (`ExponentPushToken[...]`, lấy trong bảng `device_tokens`, chỉ đếm/xem cho máy của mình), rồi gửi thử.

## Cập nhật app sau này

1. Merge code vào `main`.
2. Chạy `npx eas-cli@latest build -p android --profile preview`. `versionCode` tự tăng.
3. Gửi link mới; tester cài đè.

Đổi URL server thì sửa `EXPO_PUBLIC_API_BASE_URL` trong `eas.json` rồi build lại: biến được đóng gói lúc build, không đổi được sau khi cài.
