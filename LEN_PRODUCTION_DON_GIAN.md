# Lên production đơn giản — Digishop

> Dành cho người mới: đọc 5 phút là hiểu phải mua gì, đăng ký ở đâu, làm bước nào trước.
> Toàn bộ 9 bước dưới đây làm trong **1 ngày** (~6 giờ). Chi tiết từng lệnh nằm ở
> [HUONG_DAN_TRIEN_KHAI_PRODUCTION.md](HUONG_DAN_TRIEN_KHAI_PRODUCTION.md) (Bước 1–18) — file này chỉ tóm gọn.

---

## 0. Hệ thống chạy ở đâu?

```
Khách mở https://shop-cua-ban.com
        │
        ▼
   [ VPS 1 máy ]  ── nginx (HTTPS) ──► Next.js (cổng 3000)
        │                                   │
        │                                   ├─► Postgres  (dữ liệu: đơn, ví, sản phẩm)
        │                                   └─► Redis     (session, hàng đợi, realtime)
        │
        └─► SePay (ngân hàng) gọi webhook về khi khách chuyển khoản
        └─► SMTP gửi OTP quên mật khẩu / email cảnh báo
        └─► API nhà cung cấp: lấy sản phẩm + mua hộ  (hoặc "Kho nội bộ" tự nhập tay)
```

Một VPS là đủ cho < 1.000 khách/ngày. Chưa cần thuê nhiều máy, chưa cần Kubernetes.

---

## 1. Mua gì — đăng ký ở đâu

### Bắt buộc

| #   | Cần gì                  | Để làm gì                                  | Mua / đăng ký ở đâu                                                                                                                                                               | Giá tham khảo                          |
| --- | ----------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1   | **Tên miền**            | Địa chỉ website + HTTPS + webhook          | [Tenten](https://tenten.vn) · [PA Việt Nam](https://www.pavietnam.vn) · [Nhân Hòa](https://nhanhoa.com) · [Namecheap](https://www.namecheap.com)                                  | .com ~250–400k/năm · .vn ~700k–1tr/năm |
| 2   | **VPS Linux**           | Chạy app + Postgres + Redis                | [Vietnix](https://vietnix.vn) · [AZDIGI](https://azdigi.com) · [Vultr](https://www.vultr.com) · [DigitalOcean](https://www.digitalocean.com) · [Hetzner](https://www.hetzner.com) | 2 vCPU / 4 GB / 80 GB: ~250–500k/tháng |
| 3   | **Tài khoản SePay**     | Tự cộng tiền vào ví khi khách chuyển khoản | [sepay.vn](https://sepay.vn) → [my.sepay.vn](https://my.sepay.vn)                                                                                                                 | Miễn phí mở tài khoản                  |
| 4   | **Tài khoản ngân hàng** | Nhận tiền thật + sinh mã VietQR            | Ngân hàng bất kỳ có trong [danh sách BIN](https://www.vietqr.io/danh-sach-ngan-hang)                                                                                              | Theo phí ngân hàng                     |
| 5   | **SMTP gửi email**      | OTP quên mật khẩu, email cảnh báo          | [Brevo](https://www.brevo.com) (300 mail/ngày free) · [Resend](https://resend.com) · [Gmail App Password](https://myaccount.google.com/apppasswords)                              | 0đ → ~$15/tháng                        |
| 6   | **API nhà cung cấp**    | Có hàng để bán (tự động đồng bộ + mua hộ)  | Do đối tác cấp trực tiếp (QuangVinh, ShopFB2027). Cần `BASE_URL` + `API_KEY`                                                                                                      | Theo hợp đồng                          |

> Không có đối tác nào vẫn chạy được: dùng **Kho nội bộ** (`/admin/stock`) tự nhập tài khoản/tồn kho tay.

### Nên có (miễn phí, thêm 15 phút)

| Cần gì                 | Để làm gì                                  | Đăng ký                                                                                                          |
| ---------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| UptimeRobot            | Ping `/api/health` mỗi 5 phút, báo khi sập | [uptimerobot.com](https://uptimerobot.com)                                                                       |
| GitHub private repo    | Kéo code lên server, không lộ source       | [github.com](https://github.com)                                                                                 |
| Cloudflare / Backblaze | Chứa bản backup ngoài VPS                  | [Cloudflare R2](https://developers.cloudflare.com/r2/) · [Backblaze B2](https://www.backblaze.com/cloud-storage) |
| Google Authenticator   | Bật 2FA cho admin                          | App Store / CH Play                                                                                              |

### Chi phí tháng đầu (ước tính)

| Khoản                         | Tiền                          |
| ----------------------------- | ----------------------------- |
| VPS 2 vCPU / 4 GB             | 250.000 – 500.000đ            |
| Tên miền .com (chia 12 tháng) | ~25.000đ                      |
| SePay + SMTP + UptimeRobot    | 0đ                            |
| **Tổng**                      | **~300.000 – 550.000đ/tháng** |

---

## 2. Chín bước để lên sóng

Thứ tự quan trọng — làm sai thứ tự sẽ phải cài lại.

### Bước 1 — Mua tên miền + trỏ DNS (15 phút)

1. Mua tên miền ở nhà đăng ký phía trên.
2. Vào phần quản lý DNS, thêm 2 bản ghi A:
   - `@` → IP của VPS
   - `www` → IP của VPS
3. Xong khi: `ping shop-cua-ban.com` ra đúng IP VPS (có thể chờ 5–30 phút).

### Bước 2 — Thuê VPS + vào được SSH (20 phút)

1. Chọn **Ubuntu 24.04**, 2 vCPU / 4 GB RAM / 80 GB SSD. **Đừng chọn gói 1 GB RAM** (build sẽ hết RAM).
2. Nhà cung cấp gửi IP + mật khẩu root qua email.
3. Trên máy bạn:

```bash
ssh root@<IP_VPS>
adduser shop                 # tạo user chạy app, đặt mật khẩu
usermod -aG sudo shop
```

4. Mở terminal thứ 2, đăng nhập `ssh shop@<IP_VPS>` được rồi mới tắt đăng nhập root.
5. Xong khi: `sudo -v` chạy được bằng user `shop`.

> Phần tắt root, SSH key, firewall (ufw), fail2ban, swap: xem **Bước 2** trong hướng dẫn chi tiết — nên làm để không bị quét phá.

### Bước 3 — Cài Node 24 + Docker (20 phút)

**Cách nhanh nhất — dùng Docker cho Postgres + Redis:**

```bash
sudo apt update && sudo apt install -y docker.io docker-compose-plugin
sudo usermod -aG docker shop        # đăng xuất rồi đăng nhập lại
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs
node -v                             # phải ra v24.x
```

Xong khi: `node -v` = v24.x và `docker ps` chạy được (không cần sudo).

> Muốn cài Postgres 16 + Redis 7 trực tiếp bằng apt (bản chuẩn, có tuning + mật khẩu Redis): làm **Bước 3–5** trong hướng dẫn chi tiết.

### Bước 4 — Đưa code lên + chạy Postgres/Redis (25 phút)

```bash
sudo mkdir -p /srv/digishop && sudo chown shop:shop /srv/digishop
git clone <repo-private-cua-ban> /srv/digishop
cd /srv/digishop
```

Bật 2 service phụ (Postgres + Redis) ở chế độ nền. **Làm đúng thứ tự**: đổi mật khẩu DB trước, bật sau.

```bash
openssl rand -hex 24          # ĐÂY là mật khẩu Postgres — lưu lại để dùng ở Bước 5
# sửa POSTGRES_PASSWORD trong docker-compose.yml thành mật khẩu vừa sinh
nano docker-compose.yml
docker compose up -d
docker compose ps            # postgres và redis phải "Up (healthy)"
```

> Đã lỡ chạy `docker compose up` với mật khẩu dev rồi? Volume đã khởi tạo thì đổi biến không có tác dụng.
> Máy mới chưa có dữ liệu thật thì xoá volume làm lại cho sạch: `docker compose down -v && docker compose up -d`.
> **Lệnh `-v` xoá toàn bộ dữ liệu Postgres — chỉ dùng khi mới cài, chưa có đơn/sản phẩm thật.**

Cài thư viện:

```bash
npm ci
```

Xong khi: `node_modules/` có thật, không có lỗi `prisma generate`.

### Bước 5 — Tạo file `.env` (20 phút)

```bash
cp .env.example .env
openssl rand -base64 48       # dán vào SESSION_SECRET
openssl rand -hex 32          # dán vào ENCRYPTION_KEY (đúng 64 ký tự hex)
openssl rand -base64 32       # dán vào ARGON2_SECRET
```

Mở `.env` và điền tối thiểu:

| Biến                             | Giá trị                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `NODE_ENV`                       | `production`                                                                                   |
| `DATABASE_URL`                   | `postgresql://marketplace:<mật-khẩu-đã-đặt-ở-Bước-4>@127.0.0.1:5432/marketplace?schema=public` |
| `REDIS_URL`                      | `redis://127.0.0.1:6379`                                                                       |
| `SESSION_SECRET`                 | chuỗi vừa sinh                                                                                 |
| `ENCRYPTION_KEY`                 | 64 ký tự hex vừa sinh — **đặt 1 lần, không đổi sau**                                           |
| `ARGON2_SECRET`                  | chuỗi vừa sinh — đổi sau là mọi mật khẩu cũ hỏng                                               |
| `NEXT_PUBLIC_APP_URL`            | `https://shop-cua-ban.com` (không có `/` cuối)                                                 |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | tài khoản admin, mật khẩu ≥ 16 ký tự                                                           |
| `SYNC_WORKER_ENABLED`            | `true` (chỉ bật ở **một** máy)                                                                 |

Hai lưu ý dễ sai:

- Dùng `127.0.0.1`, **không dùng `localhost`** trong `DATABASE_URL`/`REDIS_URL` (lỗi `P1001` rất hay gặp).
- Mật khẩu trong `DATABASE_URL` phải **khớp đúng** `POSTGRES_PASSWORD` đã đặt ở Bước 4.

Các biến còn lại: điền `SEPAY_*`, `VIETQR_*`, `SMTP_*` ở Bước 8. `SUPPLIER_*` chỉ cần khi muốn seed sẵn nhà cung cấp — không điền cũng được, thêm tay qua `/admin/suppliers` ở Bước 9.

### Bước 6 — Tạo DB + tài khoản admin (10 phút)

Đúng thứ tự: migrate → seed → build.

```bash
npm run db:migrate          # tạo bảng
npm run db:seed             # tạo admin + dữ liệu mẫu (đọc ADMIN_EMAIL/PASSWORD trong .env)
npm run build               # build production (cần ≥ 2 GB RAM)
```

Xong khi: cả 3 lệnh exit 0, log seed có dòng tạo admin.

### Bước 7 — Chạy nền + gắn tên miền HTTPS (45 phút)

1. Chạy app bằng systemd (tự khởi động lại khi crash / reboot). Nội dung unit lấy đúng ở **Bước 9** của hướng dẫn chi tiết, rồi:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now digishop
sudo systemctl status digishop --no-pager
curl -I http://127.0.0.1:3000        # phải trả 200 (hoặc 3xx chuyển trang)
```

2. nginx làm cổng 80/443 → chuyển vào cổng 3000 (**Bước 10** có file cấu hình mẫu):

```bash
sudo apt -y install nginx certbot python3-certbot-nginx
# tạo /etc/nginx/sites-available/digishop với server_name shop-cua-ban.com;
sudo rm -f /etc/nginx/sites-enabled/default      # tránh trang "Welcome to nginx" chen ngang
sudo ln -s /etc/nginx/sites-available/digishop /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d shop-cua-ban.com -d www.shop-cua-ban.com
```

Xong khi: mở `https://shop-cua-ban.com` thấy trang chủ, ổ khoá xanh, `https://shop-cua-ban.com/api/health` trả `{"status":"ok"}`.

### Bước 8 — Nối tiền và email (45 phút)

**SePay (nhận chuyển khoản):**

1. Đăng ký [sepay.vn](https://sepay.vn), liên kết tài khoản ngân hàng ở Bước 1.
2. Dashboard → **Webhooks → Thêm webhook**:
   - URL nhận: `https://shop-cua-ban.com/api/webhooks/payment`
   - Kiểu xác thực: HMAC-SHA256
3. Copy secret vào `.env`:

```bash
SEPAY_WEBHOOK_SECRET="<secret-vua-copy>"
VIETQR_BANK_BIN="970422"              # MB Bank; tra BIN ngân hàng bạn dùng ở vietqr.io/danh-sach-ngan-hang
VIETQR_BANK_ACCOUNT_NUMBER="<số tài khoản>"
VIETQR_BANK_ACCOUNT_NAME="<TEN CHU TAI KHOAN KHONG DAU>"
```

4. `sudo systemctl restart digishop`. Xong khi chuyển thử 10.000đ vào tài khoản, ví trong web tự tăng sau ~30 giây.

> **Gói FREE của SePay có đủ không?** Đủ để chạy: gói Free 0đ có webhook + API và toàn bộ tính năng, giới hạn **50 giao dịch tiền vào/tháng** (khoảng 1–2 đơn/ngày). Vượt 50 giao dịch SePay vẫn gửi webhook, chỉ tính phí phần vượt; muốn rẻ hơn thì nâng gói trả phí (từ ~120.000đ/tháng cho 180 giao dịch, trả năm giảm tới 20%).
> Chỉ những giao dịch **tiền vào** mới bị đếm — hiển thị QR, tạo link nạp tiền không tốn giao dịch; mỗi lần bạn test chuyển 10.000đ là 1 giao dịch.
> Không chọn được HMAC-SHA256 (tuỳ tài khoản) thì chọn **API Key** và đặt `SEPAY_API_KEY="..."` — code nhận cả hai kiểu, ưu tiên HMAC, fallback header `Authorization: Apikey ...`.

**SMTP (email OTP):**

```bash
SMTP_HOST="smtp-relay.brevo.com"
SMTP_PORT="587"
SMTP_USER="..."
SMTP_PASS="..."
SMTP_FROM="no-reply@shop-cua-ban.com"
```

Xong khi: vào `/forgot-password`, nhập email admin, nhận được mail OTP.

### Bước 9 — Thêm hàng, thử mua thật, chốt an toàn (60 phút)

1. Đăng nhập `/admin`.
2. **Có đối tác?** `/admin/suppliers` → thêm nhà cung cấp (`BASE_URL` + `API_KEY`) → bấm **Đồng bộ ngay**.
   **Không có?** `/admin/stock` → thêm sản phẩm + nhập tài khoản/tồn kho tay ("Kho nội bộ", không cần đăng ký gì).
3. Mở `/admin/sync` kiểm tra: trạng thái **Đang BẬT tự động** (NCC thật) hoặc **Cục bộ · không hẹn giờ** (Kho nội bộ).
4. **Thử mua thật 1 đơn rẻ nhất**: tạo tài khoản khách → nạp 10.000đ (quét QR) → mua 1 sản phẩm → xem tài khoản có hiện ra không. Luồng chi tiết: [LUONG_MUA_HANG.md](LUONG_MUA_HANG.md).
5. Bật 2FA: `/admin/security` → quét QR bằng Google Authenticator. (Production mặc định **bắt buộc** 2FA với mọi API quản trị.)
6. Bật monitor: UptimeRobot trỏ `https://shop-cua-ban.com/api/health`.
7. Đặt lịch backup mỗi ngày: `pg_dump` rồi copy ra ngoài VPS (**Bước 16**).

Xong khi: có 1 đơn thật chạy hết luồng, 2FA bật, health xanh, backup chạy 1 lần thành công.

---

## 3. Checklist go-live (đánh dấu trước khi cho khách vào)

- [ ] `https://<domain>` mở được, ổ khoá xanh, `www` cũng vào được.
- [ ] `/api/health` trả 200 (DB + Redis + worker đều sống).
- [ ] Đăng nhập `/admin` được, 2FA bật.
- [ ] `ADMIN_PASSWORD` mạnh và không nằm trong file `.env` của máy khác.
- [ ] Chuyển khoản thử → ví tự tăng.
- [ ] Mua thử 1 đơn → nhận được tài khoản, đơn ở trạng thái hoàn tất.
- [ ] `/forgot-password` gửi được mail OTP.
- [ ] Sản phẩm hiển thị ở trang bán (không bị ẩn, còn tồn, danh mục đang bật).
- [ ] Đã có lịch backup DB và đã thử restore 1 lần (không chỉ tạo file).
- [ ] `SESSION_SECRET`, `ENCRYPTION_KEY`, `ARGON2_SECRET` đã lưu ở password manager.

---

## 4. Lỗi hay gặp (thứ tự xuất hiện thường như sau)

| Triệu chứng                                        | Nguyên nhân hay gặp                                                          | Cách sửa nhanh                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `Can't reach database server (P1001)`              | Viết `localhost` thay vì `127.0.0.1`, hoặc sai mật khẩu trong `DATABASE_URL` | Sửa URL, `docker compose ps` xem postgres healthy                         |
| Trang trắng / 502 sau khi cài nginx                | App chưa chạy hoặc sai cổng                                                  | `systemctl status digishop`, `curl -I http://127.0.0.1:3000`              |
| Đăng nhập không được, log `RATE_LIMIT_UNAVAILABLE` | Redis chưa chạy hoặc thiếu `REDIS_URL`                                       | `docker compose ps`, kiểm tra `.env`                                      |
| Chuyển khoản mà ví không tăng                      | Sai `SEPAY_WEBHOOK_SECRET`, webhook trả 503                                  | Xem log `journalctl -u digishop`, đối chiếu secret Dashboard SePay        |
| `npm run build` bị kill (Out of memory)            | RAM 1 GB                                                                     | Thêm swap 2 GB hoặc nâng gói 2 GB+                                        |
| `password authentication failed` khi migrate       | `DATABASE_URL` không khớp `POSTGRES_PASSWORD` đã khởi tạo volume             | Mật khẩu chỉ có hiệu lực lần `up` đầu; máy mới thì `down -v` rồi `up` lại |
| Đổi `SESSION_SECRET` xong mất kết nối NCC          | `ENCRYPTION_KEY` để trống nên suy từ session                                 | Luôn đặt `ENCRYPTION_KEY` ngay ngày đầu                                   |

---

## 5. Đọc thêm

| Muốn hiểu                                          | Đọc file                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Từng lệnh chi tiết, hardening, backup, tuning      | [HUONG_DAN_TRIEN_KHAI_PRODUCTION.md](HUONG_DAN_TRIEN_KHAI_PRODUCTION.md)                |
| Chạy thử trên máy cá nhân trước khi thuê VPS       | [HUONG_DAN_CAI_DAT.md](HUONG_DAN_CAI_DAT.md)                                            |
| Luồng mua hàng, tiền đi qua đâu, khi nào hoàn tiền | [LUONG_MUA_HANG.md](LUONG_MUA_HANG.md)                                                  |
| Danh sách biến môi trường + ý nghĩa                | [.env.example](.env.example)                                                            |
| Kiến trúc, quyết định thiết kế                     | [PROJECT_ANALYSIS.md](PROJECT_ANALYSIS.md) · [BAO_CAO_DANH_GIA.md](BAO_CAO_DANH_GIA.md) |
