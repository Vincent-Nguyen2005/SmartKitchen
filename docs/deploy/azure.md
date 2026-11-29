# Triển khai SmartKitchen lên Azure VM (demo khoảng 1 tháng)

Runbook từng bước, chạy lệnh bằng copy-paste. Mọi lệnh trên server do **Huy tự chạy** từ Windows PowerShell qua `ssh` / `scp`. Không đưa mật khẩu, khóa hay giá trị `.env` vào chat, issue hay commit.

**Máy chủ:** Ubuntu 24.04 x86_64, 2 vCPU, 7,7 GiB RAM, 61 GB disk, user `azureuser`, chỉ đăng nhập bằng SSH key. Azure NSG đã mở inbound 22/80/443.
**Quy ước:** `<HOST>` là tên DNS công khai của VM (Azure DNS label, trỏ tới IP tĩnh), ví dụ `smartkitchen-demo.southeastasia.cloudapp.azure.com`. Thay `<HOST>` bằng tên thật khi chạy lệnh.

**Kiến trúc trên VM:** cả 23 container của `docker-compose.yml` cộng thêm **Caddy** qua file override `docker-compose.azure.yml`.
- Chỉ Caddy mở cổng 80/443 ra ngoài. Caddy tự lấy chứng chỉ Let's Encrypt và chuyển `https://<HOST>` tới gateway.
- Gateway không mở cổng nào trên host. Database và các service cũng không.
- Mọi container tự khởi động lại sau khi lỗi hoặc khi VM reboot.

> `docker-compose.prod.yml` là stack self-host khác (Tailscale, image dựng sẵn). **Không** dùng chung với file Azure.

Lệnh compose đầy đủ trên server (dùng ở mọi nơi bên dưới):

```bash
docker compose -p smartkitchen -f ~/SmartKitchen/docker-compose.yml -f ~/SmartKitchen/docker-compose.azure.yml <lệnh>
```

Để gõ ngắn hơn, thêm alias `sk` một lần (bước 3 cũng có):

```bash
echo "alias sk='docker compose -p smartkitchen -f ~/SmartKitchen/docker-compose.yml -f ~/SmartKitchen/docker-compose.azure.yml'" >> ~/.bashrc && source ~/.bashrc
```

**Quy tắc an toàn:** không bao giờ chạy `docker compose down -v` (xóa toàn bộ dữ liệu). Chỉ dùng project `smartkitchen`.

## Thứ tự các bước

1. SSH vào server
2. Bảo mật server (cập nhật, tường lửa, fail2ban, SSH chỉ dùng key, múi giờ, swap)
3. Cài Docker
4. Lấy code (deploy key GitHub)
5. Tạo `.env` production
6. Build image (chưa chạy)
7. Chuyển dữ liệu từ PC (backup → scp → restore → so sánh số dòng)
8. Kiểm tra HTTPS
9. Chuyển hẳn sang server (cut-over): tắt jobs/ngrok trên PC, đổi URL trong app
10. Vận hành: backup hằng ngày, trạng thái, cập nhật, log, khởi động lại service
11. RAM
12. Chi phí và an toàn

Nếu **không** chuyển dữ liệu (server bắt đầu trống): làm bước 6 không có `NO_UP=1` rồi bỏ qua bước 7.

---

## 1. SSH vào server

Trên PC (PowerShell):

```powershell
ssh azureuser@<HOST>
```

- **Kiểm tra:** dấu nhắc `azureuser@...:~$`.
- **Nếu lỗi:**
  - `Permission denied (publickey)`: dùng đúng private key, ví dụ `ssh -i $env:USERPROFILE\.ssh\<khoa> azureuser@<HOST>`.
  - Timeout: VM đang Stopped, hoặc NSG chưa mở cổng 22.

## 2. Bảo mật server

### 2a. Cập nhật hệ thống và bật tự cập nhật bảo mật

```bash
sudo apt update && sudo apt -y upgrade
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
```

- **Kiểm tra:** `systemctl is-enabled unattended-upgrades` in ra `enabled`.
- **Nếu lỗi:** `Could not get lock`: đợi vài phút vì cloud-init vẫn đang cập nhật, rồi chạy lại. Nếu có dòng `*** System restart required ***`: chạy `sudo reboot` và SSH lại.

### 2b. Tường lửa ufw (chỉ OpenSSH, 80, 443)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
sudo ufw status verbose
```

- **Kiểm tra:** `Status: active`, chỉ có `22/tcp (OpenSSH)`, `80/tcp`, `443/tcp`.
- **Lưu ý:** cổng do Docker publish đi qua iptables của Docker, không qua ufw. Vì vậy cấu hình Azure chỉ cho Caddy publish 80/443, còn database và service không publish gì. `check-infra` kiểm tra điều này.
- **Nếu lỗi:** nếu lỡ khóa SSH, mở Azure Portal › VM › **Serial console** rồi chạy `sudo ufw allow OpenSSH`.

### 2c. fail2ban cho sshd

```bash
sudo apt install -y fail2ban python3-systemd
sudo tee /etc/fail2ban/jail.local > /dev/null <<'EOF'
[sshd]
enabled  = true
backend  = systemd
maxretry = 5
findtime = 10m
bantime  = 1h
EOF
# Ubuntu 24.04: unit SSH tên là ssh.service; bộ lọc gốc khớp sshd.service (không có log nào) nên sẽ không chặn được ai.
sudo tee /etc/fail2ban/filter.d/sshd.local > /dev/null <<'EOF'
[Init]
journalmatch = _SYSTEMD_UNIT=ssh.service + _COMM=sshd
EOF
sudo systemctl enable --now fail2ban
sudo systemctl restart fail2ban
```

- **Kiểm tra:** `sudo fail2ban-client status sshd` có dòng `Journal matches: _SYSTEMD_UNIT=ssh.service + _COMM=sshd` (nếu thấy `sshd.service` thì jail không thấy lần đăng nhập sai nào) và `Currently banned` (thường là 0).
- **Nếu lỗi:** xem `sudo journalctl -u fail2ban -n 50`. Lỗi `backend` thường do thiếu gói `python3-systemd`.

### 2d. Tắt đăng nhập SSH bằng mật khẩu (chỉ dùng key)

**Giữ nguyên cửa sổ SSH đang mở** cho tới khi thử đăng nhập lại thành công ở một cửa sổ mới.

```bash
sudo tee /etc/ssh/sshd_config.d/00-smartkitchen.conf > /dev/null <<'EOF'
# File 00-* được đọc trước 50-cloud-init.conf; với sshd, giá trị đọc đầu tiên được dùng.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
EOF
sudo sshd -t && sudo systemctl reload ssh
sudo sshd -T | grep -E '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|pubkeyauthentication) '
```

- **Kiểm tra:** in ra `passwordauthentication no`, `kbdinteractiveauthentication no`, `permitrootlogin no`, `pubkeyauthentication yes`. Mở một cửa sổ PowerShell **mới** và chạy `ssh azureuser@<HOST>`: phải vào được bằng key.
- **Nếu lỗi:** `sshd -t` báo lỗi cú pháp: sửa file rồi chạy lại, đừng reload. Nếu bị khóa ngoài: Azure Portal › VM › **Reset password** › chọn "Reset SSH public key", hoặc dùng Serial console.

### 2e. Múi giờ

```bash
sudo timedatectl set-timezone Asia/Ho_Chi_Minh
timedatectl
```

- **Kiểm tra:** `Time zone: Asia/Ho_Chi_Minh (+07, +0700)`. Ứng dụng tự tính ngày Việt Nam, múi giờ này chỉ để log và cron dễ đọc. Cron 03:00 ở bước 10 sẽ chạy theo giờ Việt Nam.

### 2f. Swap 2 GB (chỉ để an toàn, ví dụ khi build image)

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf
sudo sysctl --system > /dev/null
free -h
```

- **Kiểm tra:** `free -h` có dòng `Swap: 2.0Gi`.
- **Nếu lỗi:** `fallocate failed`: dùng `sudo dd if=/dev/zero of=/swapfile bs=1M count=2048` thay cho dòng đầu.

## 3. Cài Docker Engine và compose plugin (apt repo chính thức của Docker)

```bash
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker azureuser

# Xoay vòng log của container (tối đa 3 file × 10 MB mỗi container)
sudo tee /etc/docker/daemon.json > /dev/null <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
EOF
sudo systemctl restart docker
```

Thoát SSH (`exit`) rồi SSH lại để nhóm `docker` có hiệu lực. Sau đó thêm alias `sk`:

```bash
echo "alias sk='docker compose -p smartkitchen -f ~/SmartKitchen/docker-compose.yml -f ~/SmartKitchen/docker-compose.azure.yml'" >> ~/.bashrc && source ~/.bashrc
```

- **Kiểm tra:**
  - `docker run --rm hello-world` chạy được mà không cần `sudo`;
  - `docker compose version` từ **2.24.4** trở lên (file Azure dùng `!override`);
  - `docker info --format '{{.LoggingDriver}}'` in ra `json-file`.
- **Nếu lỗi:**
  - `permission denied ... docker.sock`: chưa SSH lại sau lệnh `usermod`.
  - `daemon.json` sai cú pháp làm Docker không khởi động được: xem `sudo journalctl -u docker -n 30`, sửa file, rồi chạy `sudo systemctl restart docker`.

## 4. Lấy code bằng deploy key GitHub (chỉ đọc)

Cách này dùng được cho cả repo private lẫn public. Khóa chỉ nằm trên server và chỉ có quyền đọc repo.

Trên server:

```bash
ssh-keygen -t ed25519 -C "smartkitchen-azure-deploy" -f ~/.ssh/github_deploy -N ""
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/github_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
cat ~/.ssh/github_deploy.pub
```

Dòng cuối in ra **public key** (an toàn để copy). Trên GitHub, vào repo › **Settings › Deploy keys › Add deploy key**:
- Title: `azure-demo`;
- dán public key;
- **không** tick "Allow write access";
- bấm Add key.

Sau đó trên server:

```bash
ssh -T git@github.com
git clone git@github.com:Vincent-Nguyen2005/SmartKitchen.git ~/SmartKitchen
cd ~/SmartKitchen && git log -1 --oneline
```

- **Kiểm tra:**
  - Lần đầu `ssh -T` hỏi fingerprint. Fingerprint ED25519 của GitHub là `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU` (đối chiếu ở docs.github.com › "GitHub's SSH key fingerprints"); khớp thì gõ `yes`.
  - Sau đó in ra `Hi Vincent-Nguyen2005/SmartKitchen! You've successfully authenticated, but GitHub does not provide shell access.`
  - `git log -1` hiện commit mới nhất của `main`.
- **Nếu lỗi:** `Permission denied (publickey)`: deploy key chưa được thêm vào đúng repo, hoặc `~/.ssh/config` sai đường dẫn khóa.

## 5. `.env` production

Trên PC, PowerShell, tại thư mục repo (`D:\Github\SmartKitchen`), copy `.env` lên server:

```powershell
scp .\.env azureuser@<HOST>:~/SmartKitchen/.env
ssh azureuser@<HOST> "chmod 600 ~/SmartKitchen/.env"
```

Trên server, sửa các giá trị chỉ dùng cho production. Danh sách đầy đủ kèm giải thích nằm trong `~/SmartKitchen/.env.production.example`; file đó chỉ có tên khóa và chú thích, không có bí mật.

```bash
cd ~/SmartKitchen
cat .env.production.example
nano .env
```

Thêm hoặc sửa các dòng sau trong `.env`:

| Khóa | Giá trị trên server |
|---|---|
| `PUBLIC_HOST` | `<HOST>` (không có `https://`) |
| `PAYMENT_PUBLIC_BASE_URL` | `https://<HOST>` |
| `CORS_ORIGINS` | `https://<HOST>` |
| `NOTIFICATION_ENABLE_JOBS` | `true` |
| `AUTH_ENABLE_JOBS` | `true` |
| `PUSH_PROVIDER` | `expo` |
| `EXPO_ACCESS_TOKEN` | chỉ khi project Expo bật push security |
| `MAP_TILE_CONTACT` | URL hoặc địa chỉ liên hệ (mặc định là repo GitHub) |

Các bí mật đã có sẵn trong `.env` vừa copy: `POSTGRES_PASSWORD`, `JWT_SECRET`, `INTERNAL_API_KEY`, `PURCHASE_SYNC_API_KEY`, `SMTP_*`, `ADMIN_*`, `GEMINI_*`, `MOMO_*`, `VNPAY_*`. Giữ nguyên.

- **Kiểm tra:**
  - `ls -l .env` cho thấy quyền `-rw-------`;
  - `grep -c '^PUBLIC_HOST=' .env` in ra `1`;
  - `git status --short` không liệt kê `.env` (file này bị git bỏ qua).
- **Nếu lỗi:** compose báo `required variable ... is missing`: khóa đó chưa có trong `.env`.
- **Không bao giờ** commit `.env`, gửi nội dung của nó qua chat hay dán vào issue.

## 6. Build image (từng image một)

```bash
cd ~/SmartKitchen
NO_UP=1 bash scripts/deploy/build-sequential.sh
```

`NO_UP=1` chỉ build mà không khởi động, vì bước 7 sẽ restore dữ liệu trước. Nếu không chuyển dữ liệu, bỏ `NO_UP=1`: script sẽ build, chạy `up -d`, đợi tất cả container healthy, rồi in bảng trạng thái.

- **Kiểm tra:** cuối output có `Built in ...s.`. Lần đầu mất khoảng 20–40 phút; script build lần lượt từng image để 2 vCPU / 7,7 GiB không hết RAM.
- **Nếu lỗi:**
  - `ECONNRESET` hoặc timeout khi `npm install`: chạy lại riêng service đó, ví dụ `NO_UP=1 bash scripts/deploy/build-sequential.sh menu-service`.
  - Hết RAM (`Killed`): kiểm tra swap ở bước 2f; mặc định script đã build từng image một (`BUILD_PARALLEL=1`).
  - Hết disk: `docker builder prune -f`.

## 7. Chuyển dữ liệu từ PC

### 7a. Backup trên PC (Windows, project `smartkitchen` đang chạy)

Nên làm **ngay trước khi cut-over** để không mất dữ liệu ghi sau thời điểm backup. Có thể dừng riêng gateway trên PC để không ai ghi thêm, bằng `docker compose -p smartkitchen stop gateway`. Database vẫn chạy để dump.

```powershell
cd D:\Github\SmartKitchen
powershell -ExecutionPolicy Bypass -File scripts\deploy\backup-pc.ps1
```

Script tạo thư mục `%USERPROFILE%\smartkitchen-backups\<yyyyMMdd-HHmmss>` (nằm ngoài repo):
- `<db>.dump` cho 11 database (pg_dump `-Fc`);
- `inventory-uploads.tar.gz`: ảnh đại diện, ảnh Kho, ảnh giao hàng;
- `admin-uploads.tar.gz`: ảnh nguyên liệu và món ăn;
- `counts.txt`: số dòng của từng bảng.

Không có cache bản đồ. Script chỉ in số bảng, số dòng và dung lượng, và **không dừng hay sửa** stack đang chạy.

- **Kiểm tra:** 11 dòng database, 2 dòng volume, `Done: 14 files`.
- **Nếu lỗi:** `Container for '...' is not running`: khởi động stack local trước (`docker compose -p smartkitchen up -d`).

### 7b. Copy lên server

```powershell
ssh azureuser@<HOST> "mkdir -p ~/smartkitchen-restore && chmod 700 ~/smartkitchen-restore"
scp -r "$env:USERPROFILE\smartkitchen-backups\<yyyyMMdd-HHmmss>" azureuser@<HOST>:~/smartkitchen-restore/
```

- **Kiểm tra:** trên server `ls ~/smartkitchen-restore/<yyyyMMdd-HHmmss>` có 14 file.

### 7c. Restore trên server

```bash
cd ~/SmartKitchen
bash scripts/deploy/restore-server.sh --dry-run ~/smartkitchen-restore/<yyyyMMdd-HHmmss>   # chỉ liệt kê, không đổi gì
bash scripts/deploy/restore-server.sh ~/smartkitchen-restore/<yyyyMMdd-HHmmss>             # gõ RESTORE để xác nhận
```

Script lần lượt:
1. tạo container (chưa có volume thì tạo volume);
2. dừng mọi thứ **trừ** Postgres;
3. với từng database: drop, tạo lại rỗng, rồi `pg_restore`;
4. thay nội dung 2 volume ảnh;
5. khởi động cả stack (mỗi service chạy `prisma migrate deploy` lúc start như thường lệ) và đợi tất cả healthy.

- **Kiểm tra:** 11 dòng `restored <db>: N tables`, 2 dòng `restored <volume>: N files`, `All healthy.`, bảng trạng thái toàn `(healthy)`.
- **Nếu lỗi:**
  - `missing: ...`: thiếu file trong thư mục backup; không có gì bị thay đổi.
  - `pg_restore` báo lỗi: script dừng ngay. Sửa nguyên nhân rồi chạy lại; mỗi lần chạy đều drop rồi restore lại từ đầu.

### 7d. So sánh số dòng PC ↔ server (chỉ đếm, không in dữ liệu)

```bash
bash scripts/deploy/restore-server.sh --verify ~/smartkitchen-restore/<yyyyMMdd-HHmmss>
```

- **Kiểm tra:** `69 tables compared, 0 difference(s).`, hoặc vài khác biệt nhỏ ở bảng ghi liên tục như `service_health_logs` hay `Session` (server đã chạy thêm sau khi restore).
- **Nếu lỗi:** một bảng chênh lớn hoặc ghi `server missing`: chạy lại 7c với đúng thư mục backup.
- Xong thì xóa bản copy trên server: `rm -rf ~/smartkitchen-restore`. Backup trên PC vẫn còn.

## 8. Kiểm tra HTTPS

```bash
cd ~/SmartKitchen
sk up -d caddy        # nếu stack chưa chạy (bước 6/7 đã chạy up -d thì bỏ qua)
sk logs --tail=50 caddy
```

Trên PC (PowerShell):

```powershell
nslookup <HOST>
curl.exe -sI http://<HOST>/health
curl.exe -s https://<HOST>/health
curl.exe -s https://<HOST>/api/health
```

- **Kiểm tra:**
  - `nslookup` trả về IP tĩnh của VM;
  - `http://` trả `308 Permanent Redirect` sang `https://`;
  - `/health` trả `{"status":"OK",...}`;
  - `/api/health` trả `"status":"OK"`, với mọi service là `UP`;
  - log Caddy có `certificate obtained successfully`.
- **Nếu lỗi:**
  - Caddy báo `challenge failed` hoặc `timeout`: cổng 80 chưa mở (NSG hoặc ufw), hoặc DNS chưa trỏ đúng.
  - Let's Encrypt giới hạn khoảng 5 lần thất bại mỗi giờ: **đừng** restart Caddy liên tục; sửa nguyên nhân, đợi rồi chạy `sk restart caddy`.
  - Volume `caddy_data` giữ chứng chỉ: không xóa volume này.

## 9. Cut-over (QUAN TRỌNG)

Sau khi server chạy ổn, **tắt jobs nền trên PC**, nếu không thông báo, push và email sẽ chạy hai lần: một lần từ PC, một lần từ server. Chọn **một** trong hai cách:

1. **Dừng hẳn stack trên PC** (khuyên dùng, dữ liệu vẫn giữ):

   ```powershell
   docker compose -p smartkitchen stop
   ```

2. **Để stack PC chạy nhưng tắt jobs:** trong `.env` của PC đặt `NOTIFICATION_ENABLE_JOBS=false` và `AUTH_ENABLE_JOBS=false`, rồi chạy:

   ```powershell
   docker compose -p smartkitchen up -d notification-service auth-service
   ```

Sau đó:
- **Dừng ngrok trên PC:** Ctrl+C trong cửa sổ ngrok, hoặc `Stop-Process -Name ngrok`.
- **App để test:** trong `apps/mobile/.env.local` đặt `EXPO_PUBLIC_API_BASE_URL=https://<HOST>`, hoặc chạy `.\dev-mobile.ps1 -GatewayUrl https://<HOST>`; script này ghi `.env.local` và kiểm tra `/health`. Sau đó khởi động lại Expo với `--clear`.
- **Kiểm tra:** đăng nhập trên app, mở Kho, Đi chợ, bản đồ shipper (tile qua `https://<HOST>/api/map-tiles/...`) và Thông báo.
- **Nếu lỗi:** app báo không kết nối được: kiểm tra `curl.exe -s https://<HOST>/health` từ chính mạng của điện thoại.

## 10. Vận hành

### Backup hằng ngày (03:00, giữ 7 ngày)

```bash
mkdir -p ~/backups && chmod 700 ~/backups
crontab -e
```

Thêm đúng một dòng:

```
0 3 * * * /bin/bash /home/azureuser/SmartKitchen/scripts/deploy/backup-cron.sh >> /home/azureuser/backups/backup.log 2>&1
```

- **Kiểm tra:** chạy thử ngay `bash ~/SmartKitchen/scripts/deploy/backup-cron.sh`. Có thư mục mới trong `~/backups` với 11 file `.dump`, 2 file `.tar.gz` và `counts.txt`. Sáng hôm sau xem `tail ~/backups/backup.log`.
- **Khôi phục** từ một bản backup trên server: dùng cùng script ở bước 7c, `bash scripts/deploy/restore-server.sh ~/backups/<thư mục>`.
- **Copy backup về PC** khi cần: `scp -r azureuser@<HOST>:~/backups/<thư mục> "$env:USERPROFILE\smartkitchen-backups\"`.

### Trạng thái

```bash
bash ~/SmartKitchen/scripts/deploy/status.sh
```

Script in: container và health, RAM tổng, 8 container dùng RAM nhiều nhất, disk (cảnh báo khi trên 80 %), dung lượng Docker, bản backup gần nhất.

### Cập nhật sau khi merge code mới vào `main`

```bash
cd ~/SmartKitchen
git pull --ff-only
bash scripts/deploy/build-sequential.sh                      # build lại tất cả, up -d, đợi healthy
bash scripts/deploy/build-sequential.sh menu-service gateway # hoặc chỉ những service có thay đổi
```

Migration database chạy tự động khi service khởi động.
- **Nếu lỗi:** `git pull` báo conflict: trên server không được sửa file đã commit. Chạy `git status`; nếu chắc chắn không cần giữ thay đổi nào thì `git checkout -- <file>`.

### Log và khởi động lại một service

```bash
sk logs -f --tail=200 gateway            # log một service (Ctrl+C để thoát)
sk logs --since=30m auth-service
sk restart menu-service                  # khởi động lại một service
sk ps                                    # trạng thái
sk up -d                                 # đưa mọi thứ về đúng cấu hình (không mất dữ liệu)
```

Không dùng `sk down -v`. `sk stop` dừng stack mà vẫn giữ dữ liệu.

## 11. RAM

Đo trên PC bằng `docker stats` khi stack đang chạy không tải (11/2026). Ước lượng lúc tải dựa trên lần load test QA.

| Container | Lúc không tải (đo) | Khi có tải (ước lượng) |
|---|---|---|
| 11 Postgres (auth, family, inventory, nutrition, meal-diary, recipe, menu, shopping-list, payment, notification, admin) | 18–38 MiB mỗi cái, tổng khoảng 290 MiB | khoảng 500 MiB |
| inventory-service | 157 MiB | 300–700 MiB khi chạy nhận diện ảnh (mô hình `@huggingface/transformers` được nạp khi dùng) |
| admin-service | 76 MiB | khoảng 150 MiB |
| family-service | 72 MiB | khoảng 120 MiB |
| notification-service | 70 MiB | khoảng 120 MiB |
| recipe-service | 60 MiB | khoảng 100 MiB |
| nutrition, gateway, meal-diary, shopping-list, payment, auth, menu | 44–55 MiB mỗi cái | 80–150 MiB (gateway và shopping-list cao nhất khi tải) |
| caddy | khoảng 20 MiB (ước lượng) | khoảng 50 MiB |
| **Tổng container** | **khoảng 1,1 GiB** | **khoảng 2–2,5 GiB** |
| Ubuntu + Docker + chỗ dự phòng | khoảng 0,6 GiB | khoảng 0,8 GiB |

Kết luận: 7,7 GiB là đủ, còn dư hơn 4 GiB, nên không cần `mem_limit` hay tinh chỉnh Postgres. Nguy cơ hết RAM thực sự là lúc **build** (mỗi image cần khoảng 1–1,5 GiB khi chạy `npm install` và `tsc`). Vì vậy `build-sequential.sh` build lần lượt từng image, và swap 2 GB dùng làm dự phòng.

## 12. Chi phí và an toàn

- **Chi phí:** Azure for Students có **100 USD credit**; VM này khoảng **85 USD/tháng**, vừa đủ cho khoảng 1 tháng demo. Theo dõi ở Azure Portal › **Cost Management** hoặc trang "Azure for Students".
- **Khi không demo (vài ngày):** Portal › VM › **Stop**. Trạng thái phải là **Stopped (deallocated)** thì mới thôi bị tính phí CPU/RAM. Disk và IP tĩnh vẫn tính phí nhỏ.
  - Bật lại: **Start**. Toàn bộ container tự chạy lại (`restart: unless-stopped`), và Caddy giữ chứng chỉ trong `caddy_data`.
  - Dùng CLI: `az vm deallocate -g <RESOURCE_GROUP> -n <VM_NAME>` và `az vm start -g <RESOURCE_GROUP> -n <VM_NAME>`.
- **Trong thời gian demo:** **không** bật Auto-shutdown, vì VM tắt giữa buổi demo sẽ làm app mất kết nối, push 07:00 không chạy và backup 03:00 bị bỏ.
- **Sau khi demo xong:**
  1. Copy bản backup mới nhất về PC (bước 10).
  2. Xóa cả resource group để không còn phát sinh phí: Portal › Resource groups › chọn group › **Delete resource group**, hoặc `az group delete -n <RESOURCE_GROUP>`. Thao tác này **không hoàn tác được**.
  3. Xóa deploy key trên GitHub (Settings › Deploy keys).
- **Bí mật:**
  - `.env` chỉ nằm ở `~/SmartKitchen/.env` (quyền 600) và trên PC;
  - backup trong `~/backups` có dữ liệu người dùng (quyền 700), không chia sẻ;
  - không commit, không dán vào chat hay issue.
