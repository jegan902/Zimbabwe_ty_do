# Hướng dẫn triển khai production — Zimbabwe_ty_do (Digishop)

Tài liệu này là **quy trình từng bước** để đưa ứng dụng lên production: mua gì → mua ở đâu → cấu hình thế
nào → kiểm tra ra sao. Mọi lệnh đều chạy được trên Ubuntu 22.04/24.04 LTS, copy theo thứ tự từ trên xuống.

> Đọc kèm: [.env.example](.env.example) (mẫu biến môi trường), [BAO_CAO_DANH_GIA.md](BAO_CAO_DANH_GIA.md)
> (đánh giá kỹ thuật + nợ kỹ thuật), [LUONG_MUA_HANG.md](LUONG_MUA_HANG.md) (luồng nghiệp vụ).

---

## Mục lục

**Phần A — Chuẩn bị (làm trước, không cần server)**

- [A1. Production cần đúng 5 thành phần](#a1-production-cần-đúng-5-thành-phần)
- [A2. Mua gì — ở đâu — giá tham khảo](#a2-mua-gì--ở-đâu--giá-tham-khảo)
- [A3. Worksheet: điền hết thông tin trước khi thuê server](#a3-worksheet-điền-hết-thông-tin-trước-khi-thuê-server)
- [A4. Bảng biến môi trường ↔ nguồn lấy giá trị](#a4-bảng-biến-môi-trường--nguồn-lấy-giá-trị)

**Phần B — Triển khai (làm đúng thứ tự)**

| Bước | Nội dung                                      | Thời gian |
| ---- | --------------------------------------------- | --------- |
| 1    | Mua tên miền + trỏ DNS                        | 15 phút   |
| 2    | Thuê VPS + cấu hình bảo mật ban đầu           | 45 phút   |
| 3    | Cài Node.js 24 + công cụ build                | 10 phút   |
| 4    | Cài PostgreSQL 16 + tạo DB + tuning           | 30 phút   |
| 5    | Cài Redis 7 + cấu hình `noeviction`           | 15 phút   |
| 6    | Đưa mã nguồn lên server                       | 15 phút   |
| 7    | Tạo `.env` production (sinh secret từng bước) | 30 phút   |
| 8    | Build → migrate → seed lần đầu                | 30 phút   |
| 9    | Chạy nền bằng systemd                         | 15 phút   |
| 10   | nginx + TLS (Let's Encrypt)                   | 30 phút   |
| 11   | Chốt firewall + hardening                     | 15 phút   |
| 12   | SePay tự động cộng tiền (webhook HMAC)        | 30 phút   |
| 13   | SMTP + luồng quên mật khẩu                    | 20 phút   |
| 14   | Smoke test từng luồng (đăng ký → nạp → mua)   | 45 phút   |
| 15   | Uptime monitor + cảnh báo                     | 15 phút   |
| 16   | Backup định kỳ + diễn tập restore             | 45 phút   |
| 17   | Bật 2FA admin + rà quyền                      | 20 phút   |
| 18   | Go-live checklist (ký nhận)                   | 15 phút   |

**Phần C — Vận hành**

- [C1. Deploy bản mới (mỗi lần release)](#c1-deploy-bản-mới-mỗi-lần-release)
- [C2. Tham chiếu đầy đủ biến môi trường](#c2-tham-chiếu-đầy-đủ-biến-môi-trường)
- [C3. Cấu hình Postgres / Redis chi tiết](#c3-cấu-hình-postgres--redis-chi-tiết)
- [C4. Scale nhiều instance](#c4-scale-nhiều-instance)
- [C5. Vận hành định kỳ](#c5-vận-hành-định-kỳ)
- [C6. Xoay khoá & xử lý khẩn cấp](#c6-xoay-khoá--xử-lý-khẩn-cấp)
- [C7. Lỗi production thường gặp](#c7-lỗi-production-thường-gặp)
- [C8. Tài nguyên tối thiểu](#c8-tài-nguyên-tối-thiểu)
- [C9. Việc chưa làm — biết trước khi mở rộng](#c9-việc-chưa-làm--biết-trước-khi-mở-rộng)

---

# Phần A — Chuẩn bị

## A1. Production cần đúng 5 thành phần

```
            Internet
               │  80 / 443
       ┌───────▼────────┐
       │  nginx + TLS   │  ← chỉ thành phần này lộ ra ngoài
       └───────┬────────┘
               │ 127.0.0.1:3000
       ┌───────▼────────┐
       │ Next.js 16 app │  npm run start  (systemd giữ chạy)
       │  + worker sync │  worker chạy trong process qua src/instrumentation.ts
       └──┬──────────┬──┘
          │          │
   127.0.0.1   127.0.0.1
   ┌──────▼───┐ ┌────▼─────┐
   │ Postgres │ │  Redis 7 │  rate limit fail-closed + lock + queue
   │    16    │ └──────────┘
   └──────────┘
```

| #   | Thành phần                                     | Bắt buộc | Ghi chú                                                                                 |
| --- | ---------------------------------------------- | -------- | --------------------------------------------------------------------------------------- |
| 1   | **Node.js 24** + app Next.js 16 (`next start`) | Có       | CI dùng Node 24; không chạy `next dev` trên production                                  |
| 2   | **PostgreSQL 16**                              | Có       | Nơi giữ tiền, đơn, tồn kho — phải backup                                                |
| 3   | **Redis 7**                                    | Có       | Rate limit **fail-closed** + lock worker + cache; Redis chết là chặn đăng nhập/nạp tiền |
| 4   | **Reverse proxy HTTPS** (nginx/Caddy + TLS)    | Có       | Cookie phiên đặt `secure` ở production → chạy HTTP thuần sẽ **không đăng nhập được**    |
| 5   | **Uptime monitor** gọi `GET /api/health`       | Nên có   | 200 = ok, 503 = degraded/error                                                          |

### Mô hình chạy được / không chạy được

| Mô hình                                    | Hỗ trợ          | Lý do                                                                                                                       |
| ------------------------------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1 VPS/container chạy lâu dài (khuyến nghị) | ✅              | Worker đồng bộ chạy trong process; SSE fan-out trong RAM, Redis chỉ làm cầu nối giữa các instance                           |
| Nhiều container sau load balancer          | ⚠️ Một phần     | Được: realtime đã qua Redis pub/sub nên mọi instance nhận được event; vẫn **chỉ 1 instance** được bật `SYNC_WORKER_ENABLED` |
| Serverless (Vercel/Lambda)                 | ❌ Chưa phù hợp | Không giữ được timer worker, SSE trong RAM, kết nối DB pool bị đóng liên tục                                                |

> `next.config.ts` đặt `experimental.cpus: 1`: phần render của Next chạy đơn luồng. Năng lực phục vụ
> catalog chủ yếu nằm ở **pool Postgres** và **số lõi của Postgres**, không phải số lõi của Node.

---

## A2. Mua gì — ở đâu — giá tham khảo

Chuẩn bị **trước** khi thuê server, vì nhiều thứ cần chờ duyệt (webhook ngân hàng, xác minh email).

### A2.1 Bắt buộc

| Hạng mục                          | Dùng để làm gì                                                    | Nơi mua / đăng ký (link)                                                                                                                                                                                                 | Giá tham khảo                                                          |
| --------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| **Tên miền**                      | `NEXT_PUBLIC_APP_URL`, cookie `secure`, webhook SePay, link email | • PA Việt Nam — https://www.pavietnam.vn<br>• Tenten — https://tenten.vn<br>• Nhân Hòa — https://nhanhoa.com<br>• Namecheap — https://www.namecheap.com<br>• Cloudflare — https://www.cloudflare.com/products/registrar/ | .com ~250–400k/năm · .vn ~700k–1tr/năm (cần CMND/GPKD)                 |
| **VPS Linux**                     | Chạy app + Postgres + Redis trên cùng máy                         | • Vietnix — https://vietnix.vn<br>• AZDIGI — https://azdigi.com<br>• Vultr — https://www.vultr.com<br>• DigitalOcean — https://www.digitalocean.com<br>• Hetzner — https://www.hetzner.com                               | 2 vCPU / 4 GB / 80 GB SSD: ~250–500k/tháng (VN) hoặc ~$12–24 (quốc tế) |
| **Tài khoản SePay**               | Nhận chuyển khoản, tự cộng tiền vào ví, gửi webhook               | https://sepay.vn → https://my.sepay.vn<br>Tài liệu webhook: https://docs.sepay.vn                                                                                                                                        | Miễn phí mở tài khoản; phí theo gói/giao dịch của ngân hàng liên kết   |
| **Tài khoản ngân hàng nhận tiền** | Sinh VietQR + nhận chuyển khoản thật                              | Bất kỳ ngân hàng có trong danh sách BIN: https://www.vietqr.io/danh-sach-ngan-hang                                                                                                                                       | Theo biểu phí ngân hàng                                                |
| **SMTP gửi mail**                 | OTP quên mật khẩu + cảnh báo vận hành                             | • Brevo (300 mail/ngày free) — https://www.brevo.com<br>• Resend — https://resend.com<br>• SendGrid — https://sendgrid.com<br>• Gmail App Password — https://myaccount.google.com/apppasswords                           | 0đ → ~$15/tháng                                                        |
| **API nhà cung cấp nguồn hàng**   | Đồng bộ catalog + mua hộ                                          | Do đối tác cung cấp trực tiếp (QuangVinh, ShopFB2027). Cần `BASE_URL` + `API_KEY`                                                                                                                                        | Theo hợp đồng                                                          |

### A2.2 Nên có (không bắt buộc để chạy)

| Hạng mục                 | Dùng để làm gì                                              | Link                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Uptime monitor**       | Ping `/api/health` mỗi 1–5 phút, báo Telegram/Email khi 503 | • UptimeRobot — https://uptimerobot.com<br>• Better Stack — https://betterstack.com/uptime                                                           |
| **Nơi lưu backup ngoài** | Bản backup không nằm cùng VPS (VPS chết là mất hết)         | • Cloudflare R2 — https://developers.cloudflare.com/r2/<br>• Backblaze B2 — https://www.backblaze.com/cloud-storage<br>• rclone — https://rclone.org |
| **Git remote private**   | Kéo code lên server bằng deploy key                         | https://github.com (repo private) — deploy key: https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys         |
| **Ứng dụng TOTP**        | Bật 2FA cho admin                                           | Google Authenticator / Authy / 1Password                                                                                                             |

### A2.3 Chọn cấu hình VPS theo quy mô

| Quy mô               | App                  | Postgres                             | Redis              |
| -------------------- | -------------------- | ------------------------------------ | ------------------ |
| < 200 khách/ngày     | 2 vCPU / 2 GB        | 2 vCPU / 2 GB, `max_connections=100` | 256 MB             |
| ~1.000 khách/ngày    | 2 vCPU / 4 GB        | 2 vCPU / 4 GB                        | 512 MB             |
| Bán lẻ đồng thời cao | 2+ instance (xem C4) | 4 vCPU / 8 GB + PITR                 | 1 GB, `noeviction` |

Ổ đĩa: 20 GB+ cho app + log; Postgres tách volume riêng, dung lượng ≥ 3× dữ liệu dự kiến.

> **Đừng chọn gói 1 GB RAM** nếu chạy chung Postgres: `npm run build` (Next + Turbopack) rất dễ OOM killer.
> Nếu buộc phải dùng, tạo swap 2 GB ở Bước 2.

#### Gợi ý gói cụ thể trên AZDIGI (Pro VPS, giá 3 tháng, chưa VAT)

| Gói                          | Cấu hình                     | Giá/tháng | Phù hợp?                                                                                   |
| ---------------------------- | ---------------------------- | --------- | ------------------------------------------------------------------------------------------ |
| Pro VPS Platinum - 1/2       | 1–2 vCPU / 1–2 GB / 10–20 GB | 119–239k  | ❌ 1 GB OOM khi `npm run build`; 20 GB đĩa sẽ đầy vì WAL + backup                            |
| **Pro VPS - 3**              | 3 vCPU / 3 GB / 40 GB SSD    | ~323k     | ⚠️ Chạy được nếu bật swap 2 GB (mục 2.6)                                                      |
| **Pro VPS - 4**              | 4 vCPU / 4 GB / 60 GB SSD    | ~455k     | ✅ **Khuyến nghị** — khớp cấu hình ở bảng trên, dư đĩa cho backup                               |
| Pro VPS Platinum - 4         | 4 vCPU / 4 GB / 40 GB SSD    | ~455k     | ✅ Cùng giá, CPU Platinum + 200Mbps, đổi lại ít hơn 20 GB đĩa                                 |
| X-Platinum VPS / Cloud Server | NVMe RAID-10, từ 79k         | tuỳ gói   | ✅ Nếu shop bán thật: NVMe IOPS tốt hơn cho Postgres (AZDIGI tự khuyên dòng này cho TMĐT)    |

Lưu ý khi mua ở AZDIGI: VPS là **unmanaged** (bạn tự cài Node/Postgres theo tài liệu này), backup
hàng tuần của AZDIGI **không thay** backup riêng ở Bước 16, và trả chu kỳ 12 tháng rẻ hơn ~15–20%.

---

## A3. Worksheet: điền hết thông tin trước khi thuê server

Copy bảng này ra một file ngoài repo (hoặc password manager) và điền **trước** khi làm Bước 7.
Đây chính là nguyên liệu của `.env` — thiếu dòng nào là hỏng luồng tương ứng.

| #   | Thông tin                        | Lấy ở đâu                                          | Giá trị của bạn    |
| --- | -------------------------------- | -------------------------------------------------- | ------------------ |
| 1   | Domain chính                     | Nhà đăng ký tên miền                               | `________________` |
| 2   | IP công khai của VPS             | Trang quản trị VPS                                 | `________________` |
| 3   | User SSH quản trị                | Tự đặt (Bước 2) — **không dùng root**              | `________________` |
| 4   | Mật khẩu DB `shop_app`           | Tự sinh (Bước 4)                                   | `________________` |
| 5   | Mật khẩu Redis                   | Tự sinh (Bước 5)                                   | `________________` |
| 6   | `SESSION_SECRET`                 | `openssl rand -base64 48` (Bước 7)                 | `________________` |
| 7   | `ENCRYPTION_KEY`                 | `openssl rand -hex 32` (Bước 7) — **đúng 64 hex**  | `________________` |
| 8   | `ARGON2_SECRET`                  | `openssl rand -base64 32` (Bước 7) — **đặt 1 lần** | `________________` |
| 9   | `SEPAY_WEBHOOK_SECRET`           | Dashboard SePay → Webhook (Bước 12)                | `________________` |
| 10  | Mã BIN ngân hàng                 | https://www.vietqr.io/danh-sach-ngan-hang          | `________________` |
| 11  | Số tài khoản nhận tiền           | App ngân hàng                                      | `________________` |
| 12  | Tên chủ tài khoản (không dấu)    | App ngân hàng                                      | `________________` |
| 13  | SMTP host/port/user/pass/from    | Nhà cung cấp SMTP (Bước 13)                        | `________________` |
| 14  | Email admin nhận cảnh báo        | Email thật của bạn                                 | `________________` |
| 15  | `ADMIN_EMAIL` + `ADMIN_PASSWORD` | Tự đặt (mật khẩu mạnh ≥ 16 ký tự)                  | `________________` |
| 16  | `BASE_URL` + `API_KEY` NCC       | Hợp đồng với đối tác nguồn hàng                    | `________________` |
| 17  | Repo URL (private)               | GitHub/GitLab                                      | `________________` |

**Quy tắc an toàn (làm ngay từ đầu, không sửa sau):**

1. `ENCRYPTION_KEY` đặt **ngay ngày đầu**. Nếu để trống, app suy khoá từ `SESSION_SECRET` → sau này đổi
   `SESSION_SECRET` là **mất khả năng giải mã credential NCC** (sync lỗi 401).
2. `ARGON2_SECRET` cũng vậy: đổi sau khi đã có user = **mọi mật khẩu cũ không verify được**.
3. Worksheet chứa secret → **không** commit, không gửi qua chat/email thường.

---

## A4. Bảng biến môi trường ↔ nguồn lấy giá trị

Bảng ngắn để đối chiếu nhanh khi làm Bước 7 (bảng đầy đủ ở [C2](#c2-tham-chiếu-đầy-đủ-biến-môi-trường)).

| Biến                   | Sinh / lấy bằng                     | Thiếu thì sao                                            |
| ---------------------- | ----------------------------------- | -------------------------------------------------------- |
| `NODE_ENV`             | Cố định `production`                | Cookie `secure` tắt, log debug lộ ra                     |
| `DATABASE_URL`         | Từ Bước 4                           | App không khởi động được (503 DB)                        |
| `REDIS_URL`            | Từ Bước 5                           | 503 `RATE_LIMIT_UNAVAILABLE` — không đăng nhập được      |
| `SESSION_SECRET`       | `openssl rand -base64 48`           | Chặn đăng nhập (fail-closed)                             |
| `ENCRYPTION_KEY`       | `openssl rand -hex 32`              | Chạy được nhưng suy khoá từ session → rủi ro mất dữ liệu |
| `NEXT_PUBLIC_APP_URL`  | `https://<domain>` (không `/` cuối) | Link email + QR sai                                      |
| `SEPAY_WEBHOOK_SECRET` | Dashboard SePay                     | Webhook trả 503, **không cộng tiền**                     |
| `VIETQR_BANK_*`        | BIN + số TK + tên chủ TK            | QR sai ngân hàng / sai người nhận                        |
| `SMTP_*`               | Nhà cung cấp SMTP                   | Khách không đặt lại được mật khẩu                        |
| `ADMIN_EMAIL/PASSWORD` | Tự đặt, chỉ dùng lúc seed           | Seed bỏ qua bước tạo admin                               |
| `SUPPLIER_*_API_KEY`   | Hợp đồng NCC                        | Catalog rỗng, không mua được                             |

---

# Phần B — Triển khai

## Bước 1 — Mua tên miền + trỏ DNS (15 phút)

### 1.1 Mua

Mua ở một trong các nơi ở mục A2.1. Chỉ cần **1 domain** (không cần wildcard).

### 1.2 Trỏ DNS về VPS

Sau khi có IP VPS (Bước 2 — có thể mua VPS trước rồi làm bước này), vào phần quản lý DNS:

| Loại | Tên (host) | Giá trị    | TTL |
| ---- | ---------- | ---------- | --- |
| A    | `@`        | `<IP VPS>` | 300 |
| A    | `www`      | `<IP VPS>` | 300 |

- TTL để **300** trong lúc triển khai (đổi nhanh khi sai), sau khi chạy ổn mới nâng 3600.
- Nếu dùng **Cloudflare**: bật proxy (đám mây cam) thì **phải** đặt `TRUST_PROXY=true` và chắc chắn
  Cloudflare ghi `X-Forwarded-For`. Chưa quen thì để **DNS only** (đám mây xám) cho đơn giản.

### 1.3 Kiểm tra

```bash
dig +short A shop.example.com
# phải in ra đúng IP VPS
```

> Chưa có VPS thì bỏ qua 1.2, quay lại sau. Không cần chờ DNS lan truyền để làm Bước 2–8.

---

## Bước 2 — Thuê VPS + cấu hình bảo mật ban đầu (45 phút)

### 2.1 Thuê

Chọn gói theo A2.3, hệ điều hành **Ubuntu 24.04 LTS** (hoặc 22.04). Khi tạo máy:
chọn **SSH key** thay vì mật khẩu nếu nhà cung cấp cho phép.

### 2.2 Tạo SSH key trên máy local (một lần)

```bash
# Trên MÁY CỦA BẠN, không phải server
ssh-keygen -t ed25519 -C "digishop-prod" -f ~/.ssh/digishop_prod
cat ~/.ssh/digishop_prod.pub          # dán vào trang tạo VPS, hoặc ssh-copy-id
```

Link tham khảo: https://docs.github.com/en/authentication/connecting-to-github-with-ssh/generating-a-new-ssh-key-and-adding-it-to-the-ssh-agent

### 2.3 Đăng nhập lần đầu & tạo user chạy app

```bash
ssh -i ~/.ssh/digishop_prod root@<IP_VPS>
```

```bash
# Trên server: tạo user có mật khẩu (bắt buộc, vì sudo cần xác thực)
adduser shop                 # đặt mật khẩu mạnh khi được hỏi
usermod -aG sudo shop
mkdir -p /home/shop/.ssh
cp /root/.ssh/authorized_keys /home/shop/.ssh/authorized_keys
chown -R shop:shop /home/shop/.ssh
chmod 700 /home/shop/.ssh && chmod 600 /home/shop/.ssh/authorized_keys

# Kiểm tra: mở terminal thứ 2, đăng nhập bằng shop TRƯỚC khi tắt root
ssh -i ~/.ssh/digishop_prod shop@<IP_VPS>
```

### 2.4 Tắt đăng nhập root & mật khẩu

```bash
sudo tee /etc/ssh/sshd_config.d/99-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
X11Forwarding no
MaxAuthTries 3
EOF

sudo sshd -t && sudo systemctl restart ssh
```

> **Bắt buộc**: xác nhận terminal khác vẫn SSH được bằng user `shop` trước khi đóng phiên root.

### 2.5 Cập nhật hệ thống + công cụ cơ bản

```bash
sudo apt update && sudo apt -y upgrade
sudo apt -y install curl git build-essential ca-certificates ufw fail2ban \
  unattended-upgrades gnupg lsb-release htop unzip dnsutils rsync
```

`build-essential` + `python3` cần cho native module `argon2` (nếu không có prebuilt binary).

### 2.6 Timezone, swap, NTP

```bash
sudo timedatectl set-timezone Asia/Ho_Chi_Minh
timedatectl                     # kiểm tra

# Swap 2 GB (bắt buộc nếu RAM ≤ 2 GB, vì `npm run build` rất ngốn RAM)
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

### 2.7 Firewall (tạm thời)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
sudo ufw status verbose
```

### 2.8 fail2ban

```bash
sudo tee /etc/fail2ban/jail.local >/dev/null <<'EOF'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
EOF

sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

### 2.9 Tự động cập nhật bản vá bảo mật

```bash
sudo dpkg-reconfigure --priority=low unattended-upgrades   # chọn Yes
```

### 2.10 Tạo thư mục chạy app

```bash
sudo mkdir -p /srv/digishop && sudo chown shop:shop /srv/digishop
sudo mkdir -p /var/backups/digishop && sudo chown shop:shop /var/backups/digishop
```

**Kết quả Bước 2:** SSH bằng `shop`, không login được root/mật khẩu, firewall chỉ mở 22/80/443,
có swap, timezone VN, fail2ban bật.

---

## Bước 3 — Cài Node.js 24 (10 phút)

Ứng dụng build/CI trên **Node 24** (`@types/node ^24`, workflow CI `node-version: 24`). Dùng Node 24 để
tránh lệch runtime giữa CI và production.

### 3.1 Cài bằng NodeSource

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v      # phải là v24.x
npm -v
```

Nguồn: https://github.com/nodesource/distributions

### 3.2 Kiểm tra quyền ghi npm cache

```bash
sudo chown -R shop:shop /home/shop
npm config get cache
```

> Không dùng `sudo npm` — file trong `/srv/digishop` sẽ thuộc root và lần deploy sau sẽ lỗi `EACCES`.
> Nếu lỡ chạy: `sudo chown -R shop:shop /srv/digishop`.

### 3.3 Biến môi trường build (tuỳ chọn)

`npm run build` của Next có thể gửi telemetry (CI đang tắt bằng `CHECKPOINT_DISABLE=1`). Trên server
thêm vào `~/.bashrc` của user `shop` nếu muốn sạch log:

```bash
echo 'export CHECKPOINT_DISABLE=1' >> ~/.bashrc
```

---

## Bước 4 — Cài PostgreSQL 16 + tạo DB + tuning (30 phút)

### 4.1 Cài

```bash
# Ubuntu 24.04 đã có sẵn postgresql-16 trong repo chuẩn:
sudo apt -y install postgresql-16 postgresql-client-16
```

Nếu dùng Ubuntu 22.04 (repo chuẩn chỉ có bản 14), thêm PGDG:

```bash
sudo install -d /usr/share/postgresql-common/pgdg
sudo curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc -fsSL \
  https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] \
https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list
sudo apt update && sudo apt -y install postgresql-16 postgresql-client-16
```

Nguồn: https://www.postgresql.org/download/linux/ubuntu/

```bash
sudo systemctl enable --now postgresql
sudo systemctl status postgresql --no-pager
psql --version            # psql (PostgreSQL) 16.x
```

### 4.2 Tạo user + database (KHÔNG dùng superuser cho app)

Sinh mật khẩu mạnh **chỉ chữ + số** (tránh ký tự phải percent-encode trong `DATABASE_URL`):

```bash
openssl rand -hex 24      # copy giá trị này vào worksheet ô #4
```

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE shop_app LOGIN PASSWORD '<DAN_MAT_KHAU_VUA_SINH>';
CREATE DATABASE marketplace OWNER shop_app;
REVOKE ALL ON DATABASE marketplace FROM PUBLIC;
GRANT CONNECT ON DATABASE marketplace TO shop_app;
SQL
```

Kiểm tra đăng nhập bằng **đúng user đó** (đây là lỗi hay gặp nhất khi lên production):

```bash
PGPASSWORD='<DAN_MAT_KHAU>' psql -h 127.0.0.1 -U shop_app -d marketplace -c "select current_user, current_database();"
```

### 4.3 Tuning theo RAM

Tạo file override (Postgres 16 đọc `conf.d/*.conf`):

```bash
sudo tee /etc/postgresql/16/main/conf.d/10-digishop.conf >/dev/null <<'EOF'
# VPS 2 vCPU / 4 GB. Xem C3 để biết cách tính cho máy khác.
listen_addresses = 'localhost'
max_connections = 100
shared_buffers = 1GB
effective_cache_size = 3GB
work_mem = 16MB
maintenance_work_mem = 256MB
timezone = 'Asia/Ho_Chi_Minh'
log_min_duration_statement = 500ms
log_timezone = 'Asia/Ho_Chi_Minh'
EOF

sudo systemctl restart postgresql
sudo -u postgres psql -c "show max_connections; show shared_buffers;"
```

**Công thức `max_connections`:**

```
max_connections > (số instance app) × DATABASE_POOL_MAX + (worker riêng nếu có) × pool + ~10 dự phòng
```

Ví dụ 1 instance, `DATABASE_POOL_MAX=20`: 1×20 + 10 = 30 → 100 là thoải mái.

### 4.4 Kiểm tra `pg_hba.conf` dùng SCRAM

```bash
sudo grep -v '^#' /etc/postgresql/16/main/pg_hba.conf | grep -v '^$'
# dòng host phải là: host all all 127.0.0.1/32 scram-sha-256
```

Nếu là `trust`/`md5`, sửa thành `scram-sha-256` rồi `sudo systemctl reload postgresql`.
**Không** mở `0.0.0.0` cho Postgres — app và DB đi qua loopback.

### 4.5 Tạo script backup (dùng ở Bước 16)

```bash
sudo tee /usr/local/bin/digishop-db-backup.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date +%F_%H%M)
DIR=/var/backups/digishop
mkdir -p "$DIR"
# -Fc: định dạng custom, nén sẵn, restore bằng pg_restore
PGPASSWORD="$(grep -m1 '^DATABASE_URL=' /srv/digishop/.env | sed -E 's|.*://[^:]+:([^@]+)@.*|\1|')" \
  pg_dump -h 127.0.0.1 -U shop_app -d marketplace -Fc -Z 6 -f "$DIR/db_$STAMP.dump"
find "$DIR" -name 'db_*.dump' -mtime +30 -delete
EOF
sudo chmod 750 /usr/local/bin/digishop-db-backup.sh
```

> Script đọc mật khẩu từ `DATABASE_URL` trong `/srv/digishop/.env` (chỉ user `shop` đọc được).
> Đặt cron ở Bước 16 sau khi `.env` đã tồn tại.

---

## Bước 5 — Cài Redis 7 + cấu hình (15 phút)

Ứng dụng dùng Redis cho: rate limit (**fail-closed**), lock phân tán (`withLock`), cache catalog 60s,
heartbeat worker và queue BullMQ. Redis chết = không đăng nhập/nạp tiền được → phải cấu hình đúng.

### 5.1 Cài

```bash
sudo apt -y install redis-server
redis-server --version      # Redis 7.x
```

Ubuntu 24.04 có Redis 7.0. Nguồn: https://redis.io/docs/latest/operate/oss_and_stack/install/install-redis/

### 5.2 Sinh mật khẩu + cấu hình

```bash
openssl rand -hex 24        # copy vào worksheet ô #5
```

```bash
sudo cp /etc/redis/redis.conf /etc/redis/redis.conf.bak
```

Sửa trực tiếp `redis.conf` (một lệnh, an toàn khi chạy lại):

```bash
sudo sed -i \
 -e 's/^# requirepass .*/requirepass <MAT_KHAU_REDIS>/' \
 -e 's/^# maxmemory .*/maxmemory 512mb/' \
 -e 's/^# maxmemory-policy .*/maxmemory-policy noeviction/' \
 -e 's/^appendonly .*/appendonly yes/' \
 -e 's/^appendfsync .*/appendfsync everysec/' \
 -e 's/^bind .*/bind 127.0.0.1 -::1/' \
 /etc/redis/redis.conf

sudo systemctl restart redis-server
sudo systemctl enable redis-server
```

- [ ] `maxmemory-policy noeviction` — **quan trọng nhất**. Bị evict key rate limit = vô hiệu hoá giới hạn truy cập.
- [ ] `appendonly yes` để lock/heartbeat không mất khi restart.
- [ ] Không publish 6379 ra ngoài loopback.

### 5.3 Kiểm tra

```bash
redis-cli -a '<MAT_KHAU_REDIS>' --no-auth-warning ping        # PONG
redis-cli -a '<MAT_KHAU_REDIS>' --no-auth-warning config get maxmemory-policy
# phải trả: noeviction

sudo ss -lntp | grep 6379        # phải là 127.0.0.1:6379, KHÔNG phải 0.0.0.0:6379
```

`REDIS_URL` cho `.env` (Bước 7):

```
redis://:<MAT_KHAU_REDIS>@127.0.0.1:6379/0
```

> Không dùng chung Redis này với ứng dụng khác: BullMQ và app dùng cùng `REDIS_URL`, xoá key của app
> khác có thể làm mất lock/queue.

---

## Bước 6 — Đưa mã nguồn lên server (15 phút)

### 6.1 Tạo deploy key (read-only) trên server

```bash
ssh shop@<IP_VPS>
ssh-keygen -t ed25519 -C "digishop-deploy" -f ~/.ssh/github_deploy -N ""
cat ~/.ssh/github_deploy.pub
```

Dán public key vào: **GitHub repo → Settings → Deploy keys → Add deploy key** (để trống "Allow write access").
Hướng dẫn: https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys

```bash
cat >> ~/.ssh/config <<'EOF'
Host github.com
  HostName github.com
  User git
  IdentityFile ~/.ssh/github_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
ssh -T git@github.com      # "Hi <user>/<repo>! You've successfully authenticated"
```

### 6.2 Clone

```bash
cd /srv/digishop
# thư mục phải rỗng (đã tạo ở 2.10)
git clone git@github.com:<ORG>/<REPO>.git .
git log --oneline -3
```

### 6.3 Kiểm tra phiên bản runtime khớp CI

```bash
node -v          # v24.x
grep '"next"' package.json
```

> Không copy thư mục `node_modules` hay `.next` từ máy dev lên. Build lại trên server (Bước 8).

---

## Bước 7 — Tạo `.env` production (30 phút)

### 7.1 Sinh toàn bộ secret một lượt

```bash
cd /srv/digishop

echo "SESSION_SECRET=$(openssl rand -base64 48)"
echo "ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "ARGON2_SECRET=$(openssl rand -base64 32)"
echo "DB_PASSWORD=$(openssl rand -hex 24)"
echo "REDIS_PASSWORD=$(openssl rand -hex 24)"
```

Copy từng giá trị vào worksheet (ô #4–#8). **`ENCRYPTION_KEY` phải đúng 64 ký tự hex** — nếu không,
app log lỗi mỗi lần boot và suy khoá từ `SESSION_SECRET`.

### 7.2 Tạo file

```bash
cp .env.example .env
chmod 600 .env
```

> `.env.example` kết thúc bằng `NODE_ENV="development"`: **phải đổi thành `production`**. Nếu quên, cookie
> phiên không có cờ `secure` và HSTS tắt.

Rồi sửa `.env` (dùng `nano .env` hoặc `vim`). Dưới đây là **file mẫu đã điền** — thay `<...>` bằng giá trị thật:

```dotenv
# ---------- Bắt buộc ----------
NODE_ENV="production"
DATABASE_URL="postgresql://shop_app:<DB_PASSWORD>@127.0.0.1:5432/marketplace?schema=public"
REDIS_URL="redis://:<REDIS_PASSWORD>@127.0.0.1:6379/0"
SESSION_SECRET="<SESSION_SECRET>"
ENCRYPTION_KEY="<64_KÝ_TỰ_HEX>"
NEXT_PUBLIC_APP_URL="https://shop.example.com"

# ---------- Pool Postgres ----------
DATABASE_POOL_MAX="20"
DATABASE_POOL_CONNECT_TIMEOUT_MS="10000"
DATABASE_POOL_IDLE_TIMEOUT_MS="30000"

# ---------- Bảo mật ----------
TRUST_PROXY="true"
ADMIN_2FA_REQUIRED="true"
TWO_FACTOR_ISSUER="Digishop"
ARGON2_SECRET="<ARGON2_SECRET>"
SSE_MAX_STREAMS_PER_USER="3"
SSE_MAX_STREAMS_PER_IP="25"

# ---------- Worker & đối soát ----------
SYNC_WORKER_ENABLED="true"
SYNC_WORKER_TICK_MS="30000"
HEALTH_EXPECT_SYNC_WORKER="true"
ORDER_STUCK_MINUTES="10"
SYNC_MAX_DEACTIVATION_RATIO="0.3"
SYNC_MIN_CATALOG_SIZE="10"
BALANCE_REFRESH_CONCURRENCY="4"
BALANCE_REFRESH_TIMEOUT_MS="8000"
BALANCE_REFRESH_FRESHNESS_MINUTES="5"
BALANCE_REFRESH_BREAKER_MINUTES="15"
BALANCE_REFRESH_WORKER_CONCURRENCY="1"
LOG_RETENTION_DAYS="30"
SYNC_LOG_RETENTION_DAYS="90"
PAYMENT_WEBHOOK_RETENTION_DAYS="180"

# ---------- Thanh toán ----------
SEPAY_WEBHOOK_SECRET="<SEPAY_WEBHOOK_SECRET>"
SEPAY_API_KEY=""
VIETQR_BANK_BIN="970422"
VIETQR_BANK_ACCOUNT_NUMBER="<SỐ_TK>"
VIETQR_BANK_ACCOUNT_NAME="<TEN CHU TAI KHOAN>"

# ---------- Email ----------
SMTP_HOST="smtp-relay.brevo.com"
SMTP_PORT="587"
SMTP_USER="<SMTP_USER>"
SMTP_PASS="<SMTP_PASS>"
SMTP_FROM="Digishop <no-reply@shop.example.com>"
ADMIN_ALERT_EMAIL="<email cua ban>"
BALANCE_ALERT_REPEAT_MINUTES="1440"

# ---------- Seed lần đầu ----------
ADMIN_EMAIL="admin@shop.example.com"
ADMIN_PASSWORD="<MAT_KHAU_MANH_>=16_KY_TU>"
SUPPLIER_QUANGVINH_BASE_URL="<base url>"
SUPPLIER_QUANGVINH_API_KEY="<api key>"
SUPPLIER_SHOPFB2027_BASE_URL="<base url>"
SUPPLIER_SHOPFB2027_API_KEY="<api key>"

CHECKPOINT_DISABLE="1"
```

### 7.3 Kiểm tra trước khi build

```bash
# 1) Không có biến bắt buộc nào rỗng
grep -E '^(DATABASE_URL|REDIS_URL|SESSION_SECRET|ENCRYPTION_KEY|NEXT_PUBLIC_APP_URL)=' .env

# 2) ENCRYPTION_KEY đúng 64 hex
grep -E '^ENCRYPTION_KEY=' .env | cut -d= -f2 | tr -d '"' | wc -c   # phải là 65 (=64+nl)

# 3) Quyền file
ls -l .env      # -rw------- 1 shop shop

# 4) URL không có dấu / cuối
grep NEXT_PUBLIC_APP_URL .env
```

**Bẫy thường gặp:**

| Lỗi                                                             | Hậu quả                                                                            |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `TRUST_PROXY=true` khi **không** có proxy ghi `X-Forwarded-For` | Khách tự giả IP để né rate limit                                                   |
| `NEXT_PUBLIC_APP_URL` sai/`localhost`                           | Link email + QR thanh toán trỏ sai                                                 |
| `DATABASE_URL` dùng `localhost`                                 | Node có thể resolve `::1` → `P1001` khi Postgres chỉ listen IPv4; dùng `127.0.0.1` |
| Mật khẩu có `@ : / ? # %`                                       | Phải percent-encode trong URL → nên dùng hex                                       |
| `NODE_ENV` thiếu                                                | Cookie `secure` tắt, đăng nhập qua HTTPS không lưu phiên                           |

---

## Bước 8 — Build → migrate → seed lần đầu (30 phút)

> Thứ tự **bắt buộc**: cài dependency → migrate → seed → build. `next build` prerender một phần trang,
> thiếu bảng sẽ fail hoặc sinh trang lỗi.

### 8.1 Cài dependency

```bash
cd /srv/digishop
npm ci                 # postinstall tự chạy `prisma generate`
```

> `npm ci` yêu cầu `package-lock.json` khớp `package.json`. Nếu vừa sửa dependency mà chưa commit lock:
> `npm install` một lần, commit `package-lock.json`, rồi deploy lại bằng `npm ci`.

### 8.2 Áp migration

```bash
npm run db:migrate
```

Lệnh này = `prisma migrate deploy` **+** `db:check` (`prisma migrate diff --exit-code`):

- `migrate deploy` áp các file trong `prisma/migrations/` theo thứ tự.
- `db:check` **fail** nếu `schema.prisma` có field/index chưa được migrate → chặn trước khi lọt
  `P2022: column does not exist` ra production.

Nếu fail vì drift lịch sử (xem [C9](#c9-việc-chưa-làm--biết-trước-khi-mở-rộng), mục 8):

```bash
npx prisma migrate status      # xem migration nào chưa áp / bị đánh dấu
```

### 8.3 Seed lần đầu (chỉ chạy 1 lần trên DB rỗng)

```bash
npm run db:seed
```

Seed tạo: admin từ `ADMIN_EMAIL`/`ADMIN_PASSWORD` (**chỉ khi admin chưa tồn tại**, và bỏ qua ở production
nếu thiếu `ADMIN_PASSWORD`), settings, nhà cung cấp từ `SUPPLIER_*`. Chạy lại nhiều lần an toàn.

Nếu sau này cần migrate + seed liền: `npm run db:setup`.

### 8.4 Build

```bash
npm run build
```

- **Không** chạy `npm run build` khi `next dev` đang chạy (làm hỏng `.next/dev` cache).
- Nếu OOM (máy 2 GB): xác nhận swap ở 2.6 đã bật (`free -h`), hoặc tạm `NODE_OPTIONS=--max-old-space-size=1536`.

Một số dòng kỳ vọng trong log:

```
✓ Compiled successfully
Route (app)                              Size     First Load JS
...
○  (Static)   prerendered as static content
ƒ  (Dynamic)  server-rendered on demand
```

### 8.5 Chạy thử nhanh trước khi làm service

```bash
npm run start          # giữ terminal này
```

```bash
# terminal khác
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/api/health
curl -s http://127.0.0.1:3000/api/health | head -c 400
```

- `200` + `"status":"ok"` → tốt, Ctrl+C để sang Bước 9.
- `503` + `"status":"error"` → DB/Redis chưa kết nối được: kiểm tra `DATABASE_URL`/`REDIS_URL`.
- `503` + `"status":"degraded"` lúc mới khởi động là **bình thường** trong 60 giây đầu (worker chưa tick
  heartbeat). Sau 60s vẫn degraded → xem `checks.syncWorker`.

---

## Bước 9 — Chạy nền bằng systemd (15 phút)

### 9.1 Tạo unit

```bash
sudo tee /etc/systemd/system/digishop.service >/dev/null <<'EOF'
[Unit]
Description=Digishop Next.js
After=network.target postgresql.service redis-server.service
Wants=postgresql.service redis-server.service

[Service]
Type=simple
WorkingDirectory=/srv/digishop
EnvironmentFile=/srv/digishop/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm run start
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=30
User=shop
Group=shop
NoNewPrivileges=true
PrivateTmp=true
# Log JSON của pino đi thẳng vào journald
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
```

### 9.2 Bật và kiểm tra

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now digishop
sudo systemctl status digishop --no-pager
sudo journalctl -u digishop -n 50 --no-pager
```

Kỳ vọng trong log:

- Không có `ENCRYPTION_KEY chưa được cấu hình`.
- Không có `RATE_LIMIT_UNAVAILABLE`, `ECONNREFUSED 127.0.0.1:6379`.
- Có dòng `Ready in ...` / `Local: http://localhost:3000`.

### 9.3 Vì sao không dùng PM2?

PM2 cũng được, nhưng systemd có sẵn trên Ubuntu, tự log vào journald, không cần thêm daemon và không
có nguy cơ "cluster mode 2 instance vô tình bật 2 worker sync". Nếu vẫn muốn PM2:

```bash
sudo npm i -g pm2
pm2 start npm --name shop -- run start
pm2 startup && pm2 save
```

Khi đó **không** dùng `-i max` (cluster) trừ khi đã đọc [C4](#c4-scale-nhiều-instance).

---

## Bước 10 — nginx + TLS (30 phút)

### 10.1 Cài nginx + certbot

```bash
sudo apt -y install nginx
sudo apt -y install certbot python3-certbot-nginx
```

Nguồn: https://certbot.eff.org/instructions

### 10.2 Cấu hình site

```bash
sudo tee /etc/nginx/sites-available/digishop >/dev/null <<'EOF'
# Chặn request theo Host lạ (quét IP trực tiếp, bot dò domain)
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    return 444;
}

server {
    listen 80;
    listen [::]:80;
    server_name shop.example.com www.shop.example.com;

    # App tự giới hạn body: JSON 256KB, webhook 512KB, upload kho tài khoản 5MB.
    # Proxy phải mở lớn hơn 5MB, nếu không upload kho sẽ bị chặn ở 413.
    client_max_body_size 6m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";

        # SSE (/api/realtime) cần tắt buffer và timeout dài, nếu không stream bị cắt ~60s
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
EOF

sudo ln -sf /etc/nginx/sites-available/digishop /etc/nginx/sites-enabled/digishop
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

### 10.3 Phát hành chứng chỉ TLS

```bash
sudo certbot --nginx -d shop.example.com -d www.shop.example.com
# chọn: redirect HTTP → HTTPS = Yes (2)
sudo certbot renew --dry-run
```

- Certbot tự thêm khối `listen 443 ssl` + redirect 301 và tự gia hạn qua `certbot.timer`
  (`systemctl list-timers | grep certbot`).
- **Không** đặt `TRUST_PROXY=true` nếu chưa có proxy — ở đây đã có nginx nên phải `true`.
- Ứng dụng đã tự gắn CSP, HSTS (`max-age=2 năm; includeSubDomains; preload`), `X-Frame-Options: DENY`,
  `nosniff`, `Referrer-Policy`. **Không** gắn trùng ở proxy (dễ tạo 2 header HSTS/CSP khác nhau).

> HSTS `preload`: chỉ giữ khi **mọi** subdomain đều chạy HTTPS. Nếu còn subdomain HTTP nội bộ, giảm
> `Strict-Transport-Security` xuống `max-age=31536000` không `includeSubDomains` trong `src/proxy.ts`.

### 10.4 Kiểm tra

```bash
curl -I https://shop.example.com | head -20
# phải có: HTTP/2 200, strict-transport-security, content-security-policy

curl -sI http://shop.example.com | head -3
# phải là: 301 https://...
```

### 10.5 Phương án thay thế: Caddy (tự động TLS, ít cấu hình hơn)

```bash
sudo apt -y install debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt -y install caddy
```

`/etc/caddy/Caddyfile`:

```
shop.example.com, www.shop.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
}
```

`flush_interval -1` = tắt buffer, cần cho SSE. Caddy tự xin và gia hạn TLS.
Link: https://caddyserver.com/docs/install

---

## Bước 11 — Chốt firewall + hardening (15 phút)

```bash
# Chỉ 22/80/443 mở ra ngoài
sudo ufw status numbered
sudo ss -lntp | grep -E ':(3000|5432|6379)\b'
# Kỳ vọng:
#   3000 → 127.0.0.1:3000 (Next)
#   5432 → 127.0.0.1:5432 (Postgres)
#   6379 → 127.0.0.1:6379 (Redis)
```

Nếu thấy `0.0.0.0:5432` hoặc `0.0.0.0:6379`: sửa `postgresql.conf` (`listen_addresses = 'localhost'`),
`redis.conf` (`bind 127.0.0.1 -::1`) rồi restart. **Đây là lỗi bảo mật nghiêm trọng nhất** khi lên production.

Kiểm tra thêm:

```bash
# Không cho SSH bằng mật khẩu
sudo sshd -T | grep -E 'permitrootlogin|passwordauthentication'
# phải là: permitrootlogin no / passwordauthentication no

# Kiểm tra từ MÁY KHÁC: các cổng nội bộ phải bị đóng
# nc -zv <IP_VPS> 5432   → phải timeout/refused
```

Tắt dịch vụ không dùng (nếu có):

```bash
sudo systemctl disable --now apache2 2>/dev/null || true
```

---

## Bước 12 — SePay tự động cộng tiền (30 phút)

Mục tiêu: khách quét QR → chuyển khoản → SePay gọi `POST /api/webhooks/payment` → ví tự tăng trong ~5–30 giây,
không cần admin duyệt.

> Luồng này **không dùng dịch vụ/API VietQR**: VietQR chỉ là ảnh QR ghép từ URL công khai
> `img.vietqr.io`, nên không có tài khoản, API key hay hợp đồng nào cần đăng ký. Thứ duy nhất cần tài khoản
> là **SePay** (nguồn bắn webhook).

### 12.1 Tạo tài khoản & liên kết ngân hàng

1. Đăng ký tại https://sepay.vn → đăng nhập https://my.sepay.vn
2. Hoàn tất xác minh (cá nhân: CMND/CCCD; doanh nghiệp: GPKD). Chưa xác minh thường bị giới hạn số giao dịch.
3. **Thêm tài khoản ngân hàng nhận tiền**: chọn ngân hàng → nhập số tài khoản → xác thực OTP/đăng nhập
   ngân hàng theo hướng dẫn. Đây phải là **đúng** tài khoản mà `VIETQR_BANK_ACCOUNT_NUMBER` đang khai báo.
4. Bật **đọc biến động số dư** cho tài khoản đó (SePay cần quyền xem giao dịch mới bắn được webhook).
5. Chuyển thử 1.000đ vào tài khoản → kiểm tra giao dịch xuất hiện trong SePay. Không thấy giao dịch thì
   webhook cũng sẽ không bao giờ chạy.

Tài liệu: https://docs.sepay.vn · Xác thực webhook (HMAC): https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc

### 12.2 Tạo webhook xác thực HMAC-SHA256

Dashboard SePay → **Webhooks → Thêm webhook**:

| Trường            | Giá trị                                           |
| ----------------- | ------------------------------------------------- |
| URL nhận          | `https://shop.example.com/api/webhooks/payment`   |
| Phương thức       | `POST`                                            |
| Kiểu xác thực     | **HMAC-SHA256** (khuyến nghị)                     |
| Secret            | Sinh trong dashboard → copy ngay (chỉ hiện 1 lần) |
| Sự kiện           | Giao dịch **tiền vào** (inbound)                  |
| Định dạng dữ liệu | JSON                                              |

> SePay gửi `X-SePay-Signature: sha256=<hex>` + `X-SePay-Timestamp` (Unix giây) và ký trên
> `timestamp + "." + raw_body`. Code trong repo đã làm đúng công thức này — **không** chọn
> "Không xác thực" trên production.

```dotenv
# .env — tên biến CHÍNH XÁC (không có biến VIETQR_WEBHOOK_SECRET nào trong code)
SEPAY_WEBHOOK_SECRET="<secret vừa copy>"
# Chỉ dùng nếu bạn chọn kiểu xác thực API Key thay vì HMAC:
SEPAY_API_KEY=""
```

```bash
sudo systemctl restart digishop
sudo journalctl -u digishop -n 20 --no-pager | grep -i -E 'sepay|webhook' || true
```

Thiếu **cả** `SEPAY_WEBHOOK_SECRET` và `SEPAY_API_KEY` → webhook trả **503** và **không cộng tiền**
(fail-closed, cố ý thiết kế).

### 12.3 Hợp đồng dữ liệu: code đọc những gì

[payment.service.ts](src/lib/services/payment.service.ts) + [route.ts](src/app/api/webhooks/payment/route.ts):

| Trường / header             | Code dùng thế nào                                                          |
| --------------------------- | -------------------------------------------------------------------------- |
| `x-sepay-signature`         | Chữ ký HMAC, bắt buộc khi dùng `SEPAY_WEBHOOK_SECRET`                      |
| `x-sepay-timestamp`         | Ghép vào chuỗi ký: `sha256=HMAC_SHA256(secret, timestamp + "." + rawBody)` |
| `Authorization: Apikey …`   | Đường dự phòng khi xác thực bằng API Key                                   |
| `id`                        | `webhookId` — khoá chống xử lý trùng (`@@unique(gatewayName, webhookId)`)  |
| `transferType`              | Phải là `"in"`; khác `in` → bỏ qua (tiền ra)                               |
| `transferAmount` / `amount` | Số tiền **thực nhận** được cộng vào ví                                     |
| `code`                      | Dùng trực tiếp nếu khớp `^NAP[A-Z0-9]{6}$`                                 |
| `content` / `description`   | Nếu không có `code`, code tìm `NAP[A-Z0-9]{6}` trong nội dung chuyển khoản |

Nếu SePay của bạn ký theo biến thể khác (JSON đã stringify thay vì raw body), code đã chấp nhận cả hai
biến thể — nhưng **độ lệch timestamp** hoặc secret sai vẫn trả `401`.

### 12.4 Nghiệp vụ tiền — biết trước khi mở bán

| Tình huống                      | Hệ thống làm gì                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| Mã nạp tiền                     | `NAP` + 6 ký tự, bỏ ký tự dễ nhầm `I O 0 1` (vd `NAP7K2QX9`)                             |
| Hạn của lệnh nạp                | **5 phút** (`expiresAt`); hết hạn → `EXPIRED`                                            |
| Chuyển **muộn** sau khi hết hạn | Vẫn cộng đúng số tiền thực nhận + ghi log cảnh báo (không mất tiền của khách)            |
| Chuyển **sai số tiền**          | Vẫn cộng số thực nhận, webhook đánh dấu `PROCESSED_AMOUNT_MISMATCH` + gửi cảnh báo admin |
| SePay gửi lại cùng webhook      | Bỏ qua (idempotent theo `webhookId` + conditional update), không cộng 2 lần              |
| Nội dung **không có mã NAP**    | `IGNORED`, không cộng ví — tiền vẫn vào tài khoản, phải xử lý tay                        |
| Mã NAP không tồn tại            | `IGNORED` + ghi `error` để admin tra                                                     |
| Cộng ví xong                    | Phát SSE `wallet.updated` → ví trên trình duyệt tự cập nhật                              |

### 12.5 Kiểm thử

**a) Endpoint sống và đang kiểm tra chữ ký** (gửi payload không ký → phải bị từ chối):

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://shop.example.com/api/webhooks/payment \
  -H 'Content-Type: application/json' \
  -d '{"id":"test-1","transferType":"in","transferAmount":1000}'
# 401 = đúng: đang kiểm tra chữ ký
# 503 = chưa cấu hình SEPAY_WEBHOOK_SECRET / SEPAY_API_KEY
```

**b) Giao dịch thật** (làm ở Bước 14.5): tạo lệnh nạp → chuyển đúng số tiền + nội dung `NAP...` → ví tăng.

**c) Đối chiếu DB:**

```bash
sudo -u postgres psql marketplace -c '
select "paymentCode", amount, "receivedAmount", status, "verifiedAt"
from "PaymentTransaction" order by "createdAt" desc limit 5;'

sudo -u postgres psql marketplace -c '
select "webhookId", status, processed, error
from "PaymentWebhook" order by "createdAt" desc limit 5;'

sudo -u postgres psql marketplace -c '
select "transactionType", amount, "idempotencyKey"
from "WalletTransaction" order by "createdAt" desc limit 5;'
```

Kỳ vọng: `PaymentTransaction.status = VERIFIED`, có đúng 1 dòng `WalletTransaction` với
`transactionType = DEPOSIT` và `idempotencyKey = deposit-<id>`; `PaymentWebhook.processed = true`.

### 12.6 Khi tiền vào mà ví không tăng

```bash
# 1) SePay có gọi tới không? (nginx access log)
sudo tail -n 50 /var/log/nginx/access.log | grep webhooks/payment
# Không có dòng nào => webhook chưa đăng ký/URL sai/chưa bật đọc biến động số dư trong SePay

# 2) App trả gì?
sudo journalctl -u digishop --since "30 min ago" --no-pager | grep -i -E 'sepay|webhook|NAP'
```

| Triệu chứng                   | Nguyên nhân                                            | Cách sửa                                                 |
| ----------------------------- | ------------------------------------------------------ | -------------------------------------------------------- |
| `401`                         | Secret sai, ký sai biến thể, timestamp lệch giờ server | Kiểm tra lại secret; đảm bảo NTP đồng bộ (`timedatectl`) |
| `503`                         | Thiếu cả `SEPAY_WEBHOOK_SECRET` và `SEPAY_API_KEY`     | Điền secret → restart                                    |
| `200` nhưng webhook `IGNORED` | Nội dung chuyển khoản thiếu/không đúng mã `NAP...`     | Nhắc khách ghi đúng nội dung; xử lý tay giao dịch đó     |
| `200`, webhook `PENDING`      | Lỗi DB giữa transaction                                | Xem log lỗi, webhook sẽ được SePay gửi lại               |
| Không thấy request nào        | URL/HTTPS sai, tài khoản ngân hàng chưa bật đọc số dư  | Sửa trong dashboard SePay, gửi lại webhook thử           |
| Ví tăng sai do chuyển lệch    | Khách chuyển khác số tiền                              | Webhook `PROCESSED_AMOUNT_MISMATCH` + email cảnh báo     |

**Đường dự phòng khi SePay sập:** admin vào `/admin/deposits` → chọn giao dịch → **xác nhận thủ công**
(`POST /api/admin/deposits/:id/manual-verify`, đối chiếu sao kê). Lệnh này cộng ví bằng transaction +
idempotency key `manual-verify-<id>` nên bấm 2 lần không cộng trùng.

---

## Bước 13 — SMTP + luồng quên mật khẩu (20 phút)

Thiếu SMTP: ở production OTP **chỉ ghi log lỗi** (không bao giờ trả trong response API) → khách không
đặt lại được mật khẩu.

### 13.1 Chọn nhà cung cấp

| Nhà cung cấp | Link                                      | Ghi chú                                                                 |
| ------------ | ----------------------------------------- | ----------------------------------------------------------------------- |
| Brevo        | https://www.brevo.com                     | 300 mail/ngày miễn phí, dễ dùng, có SMTP relay                          |
| Resend       | https://resend.com                        | Cần verify domain, API/SMTP                                             |
| SendGrid     | https://sendgrid.com                      | Có free tier, uy tín                                                    |
| Gmail        | https://myaccount.google.com/apppasswords | Chỉ để test; dễ bị chặn/giới hạn, **không** nên dùng production lâu dài |

### 13.2 Lấy thông số SMTP (ví dụ Brevo)

1. Đăng ký → **SMTP & API → SMTP**.
2. Thêm **domain** `shop.example.com` và làm theo hướng dẫn xác minh (thêm bản ghi **SPF**, **DKIM**,
   đôi khi cả **DMARC** vào DNS). Không xác minh domain → mail vào spam hoặc bị từ chối.
3. Lấy: server `smtp-relay.brevo.com`, port `587`, login (thường là email), password là **SMTP key**.

```dotenv
SMTP_HOST="smtp-relay.brevo.com"
SMTP_PORT="587"
SMTP_USER="<login>"
SMTP_PASS="<smtp key>"
SMTP_FROM="Digishop <no-reply@shop.example.com>"
```

> `SMTP_FROM` **phải** dùng domain đã xác minh. Dùng Gmail address trong `SMTP_FROM` khi gửi qua Brevo
> sẽ bị reject (sender không thuộc domain được phép).

### 13.3 Áp dụng + kiểm tra

```bash
sudo systemctl restart digishop
```

Kiểm tra DNS đã có bản ghi:

```bash
dig +short TXT shop.example.com          # phải thấy v=spf1 ...include:...
dig +short TXT mail._domainkey.shop.example.com   # phải thấy v=DKIM1...
```

Kiểm tra thực tế: vào https://shop.example.com/forgot-password → nhập email thật → phải nhận được mail OTP
trong 1–2 phút (kiểm tra cả Spam). Nếu không nhận:

```bash
sudo journalctl -u digishop -n 100 --no-pager | grep -i -E 'smtp|mail|nodemailer'
```

Các lỗi thường gặp: `Invalid login` (sai `SMTP_PASS`), `Sender address rejected` (`SMTP_FROM` sai domain),
`Connection timeout` (firewall chặn outbound 587 → mở outbound hoặc dùng port 465/2525).

### 13.4 Cảnh báo vận hành

```dotenv
ADMIN_ALERT_EMAIL="ops@shop.example.com,owner@shop.example.com"
BALANCE_ALERT_REPEAT_MINUTES="1440"
```

Danh sách email và chu kỳ nhắc còn chỉnh được trong `/admin/suppliers → Cài đặt cảnh báo`
(**giá trị DB ưu tiên hơn env**).

---

## Bước 14 — Smoke test từng luồng (45 phút)

> Đây là bước quyết định: **không** coi là "đã deploy" khi chưa qua hết danh sách này.

### 14.1 Hạ tầng

```bash
BASE=https://shop.example.com

curl -s -o /dev/null -w "health %{http_code}\n"   $BASE/api/health
curl -s -o /dev/null -w "home   %{http_code}\n"   $BASE/
curl -s -o /dev/null -w "old    %{http_code}\n"   $BASE/products      # phải 308 → /
curl -s                $BASE/api/health | head -c 500
```

| Kiểm tra                                | Kỳ vọng                                                  |
| --------------------------------------- | -------------------------------------------------------- |
| `/api/health`                           | `200`, `"status":"ok"`                                   |
| `checks.database.ok`                    | `true`                                                   |
| `checks.redis.ok`                       | `true`                                                   |
| `checks.syncWorker.ok`                  | `true` (sau 60s đầu; `ageSeconds` < `staleAfterSeconds`) |
| `checks.catalog.suppliersWithLastError` | `0`                                                      |
| `/products`                             | `308` redirect về `/`                                    |
| `/products/<slug>`                      | `200`, hiện chi tiết + nút mua                           |

### 14.2 Tài khoản & phiên

- [ ] Đăng ký tài khoản mới → ví được tạo tự động.
- [ ] Đăng xuất → đăng nhập lại: **vẫn còn phiên** (nếu bị đá ra ngay ⇒ cookie `secure` không được lưu ⇒
      bạn đang chạy HTTP hoặc `NODE_ENV` sai).
- [ ] `/account` hiển thị thông tin + API key (nếu có dùng partner API).

### 14.3 Nạp tiền (chưa cần tiền thật)

- [ ] Vào `/wallet` → tạo lệnh nạp → QR hiện **đúng số tài khoản**, đúng ngân hàng, nội dung `NAP...`.
- [ ] Số tiền trên QR khớp số bạn nhập.
- [ ] Nếu QR sai ngân hàng ⇒ `VIETQR_BANK_BIN` sai. Sai người nhận ⇒ `VIETQR_BANK_ACCOUNT_NUMBER` sai.
      Sửa `.env` rồi `sudo systemctl restart digishop` (không cần build lại).

### 14.4 Đồng bộ catalog

- [ ] `/admin/sync` chạy sync tay → có log `SUCCESS`, số sản phẩm > 0.
- [ ] Trang chủ hiển thị sản phẩm.
- [ ] Trong `/admin/suppliers`: `lastSyncError` trống, số dư NCC hiển thị (bấm "Kiểm tra số dư").

### 14.5 Webhook + cộng tiền thật (giao dịch nhỏ)

1. Chuyển khoản **10.000đ** vào tài khoản đã cấu hình, nội dung đúng mã `NAP...` của lệnh nạp.
2. Kỳ vọng: trong ~10–30 giây, ví tăng 10.000đ, có bút toán `DEPOSIT`,
   `PaymentWebhook.processed = true`.

Nếu webhook trả 503 / ví không tăng:

```bash
sudo journalctl -u digishop -n 100 --no-pager | grep -i -E 'webhook|sepay|signature|hmac'
```

| Triệu chứng          | Nguyên nhân                                                         |
| -------------------- | ------------------------------------------------------------------- |
| 503                  | thiếu `SEPAY_WEBHOOK_SECRET` **và** `SEPAY_API_KEY`                 |
| 401                  | secret sai / SePay ký kiểu khác                                     |
| 200 nhưng không cộng | nội dung chuyển khoản không khớp mã `NAP...`, hoặc số TK không khớp |

### 14.6 Mua hàng end-to-end

- [ ] Mua 1 sản phẩm: tiền bị **giữ** → đơn `SUCCESS` → credential hiển thị cho khách.
- [ ] Admin thấy đơn trong `/admin/orders`, đúng số tiền và trạng thái.
- [ ] Nếu đơn kẹt `PROCESSING` > 10 phút: kiểm tra `ORDER_STUCK_MINUTES`, log NCC, và mục C7.

### 14.7 Admin & realtime

- [ ] Đăng nhập `/admin` → chưa enroll 2FA: API quản trị trả **403** `TWO_FACTOR_REQUIRED` (đúng thiết kế).
- [ ] Enroll 2FA ở Bước 17 → mọi API quản trị hoạt động.
- [ ] Mở catalog ở **2 tab**, admin đổi trạng thái/giá sản phẩm → cả 2 tab tự cập nhật (SSE).
      Nếu SSE ngắt sau ~60s ⇒ `proxy_buffering off` / `proxy_read_timeout 3600s` chưa đúng (Bước 10).

### 14.8 Log sạch

```bash
sudo journalctl -u digishop --since "1 hour ago" --no-pager \
  | grep -E 'ENCRYPTION_KEY|DATABASE_BUSY|RATE_LIMIT_UNAVAILABLE|P2022|ECONNREFUSED'
# Kỳ vọng: không có dòng nào
```

---

## Bước 15 — Uptime monitor + cảnh báo (15 phút)

### 15.1 Tạo monitor

Chọn một dịch vụ (miễn phí là đủ):

- UptimeRobot — https://uptimerobot.com
- Better Stack — https://betterstack.com/uptime

| Thiết lập    | Giá trị                                                         |
| ------------ | --------------------------------------------------------------- |
| URL          | `https://shop.example.com/api/health`                           |
| Phương thức  | `GET`                                                           |
| Chu kỳ       | 1–5 phút                                                        |
| Điều kiện OK | HTTP `200` và body chứa `"status":"ok"`                         |
| Cảnh báo     | Báo sau **2 lần** liên tiếp 503 (tránh báo động giả khi deploy) |
| Kênh nhận    | Email + Telegram/Slack                                          |

### 15.2 Ý nghĩa mã trả về

| Mã    | `status`   | Nghĩa                                                                                   |
| ----- | ---------- | --------------------------------------------------------------------------------------- |
| `200` | `ok`       | DB + Redis + worker heartbeat + catalog đều ổn                                          |
| `503` | `degraded` | DB/Redis sống nhưng catalog lỗi (`suppliersWithLastError > 0`) hoặc worker heartbeat cũ |
| `503` | `error`    | DB hoặc Redis không kết nối được — shop không phục vụ được                              |

Body không lộ tên NCC/số dư/lỗi chi tiết (endpoint công khai) — chỉ số liệu tổng hợp.

### 15.3 Giám sát bổ sung nên có

| Thứ cần theo dõi | Cách làm                                                                                |
| ---------------- | --------------------------------------------------------------------------------------- |
| Dung lượng đĩa   | `df -h` hằng ngày; alert khi > 80% (log Postgres phình rất nhanh)                       |
| RAM/CPU          | `htop` hoặc agent của nhà cung cấp VPS                                                  |
| Redis sống       | Đã nằm trong `/api/health`                                                              |
| Backup chạy được | Kiểm tra file mới nhất trong `/var/backups/digishop` mỗi sáng                           |
| Chứng chỉ TLS    | `certbot.timer` tự gia hạn; vẫn nên có monitor HTTPS (UptimeRobot báo khi cert hết hạn) |

---

## Bước 16 — Backup định kỳ + diễn tập restore (45 phút)

### 16.1 Cron backup

```bash
sudo crontab -u shop -e
```

Thêm:

```cron
# 02:00 mỗi ngày: dump DB (script đã tạo ở Bước 4.5)
0 2 * * * /usr/local/bin/digishop-db-backup.sh >> /var/backups/digishop/backup.log 2>&1

# 02:30 mỗi ngày: đẩy backup ra ngoài VPS (nếu dùng rclone)
30 2 * * * rclone copy /var/backups/digishop remote:digishop-backup --max-age 48h >> /var/backups/digishop/backup.log 2>&1
```

- Giữ **14–30 bản** (script đã tự xoá bản > 30 ngày).
- Nếu được, bật **WAL archiving / PITR** của Postgres để khôi phục tới từng phút.

### 16.2 Đẩy ra ngoài VPS

Backup nằm cùng máy thì VPS hỏng là mất hết. Chọn một nơi:

```bash
# rclone (hỗ trợ R2, B2, S3, Google Drive...)
curl https://rclone.org/install.sh | sudo bash
rclone config        # làm theo hướng dẫn để tạo remote tên `remote`
rclone lsd remote:
```

Link: https://rclone.org · R2: https://developers.cloudflare.com/r2/ · B2: https://www.backblaze.com/cloud-storage

### 16.3 Diễn tập restore (BẮT BUỘC một lần)

> Backup chưa restore thử thì **chưa tính là có backup**.

```bash
# 1) Tạo DB nháp
sudo -u postgres psql -c "CREATE DATABASE marketplace_restore OWNER shop_app;"

# 2) Restore
LATEST=$(ls -t /var/backups/digishop/db_*.dump | head -1)
PGPASSWORD='<DB_PASSWORD>' pg_restore -h 127.0.0.1 -U shop_app \
  -d marketplace_restore --clean --if-exists "$LATEST"

# 3) Kiểm tra số liệu then chốt
PGPASSWORD='<DB_PASSWORD>' psql -h 127.0.0.1 -U shop_app -d marketplace_restore -c '
  select
    (select count(*) from "User")      as users,
    (select count(*) from "Order")     as orders,
    (select count(*) from "Product")   as products,
    (select count(*) from "WalletTransaction") as wallet_tx;'

# 4) Dọn
sudo -u postgres psql -c "DROP DATABASE marketplace_restore;"
```

Ghi lại **thời điểm restore thử** và số liệu vào nhật ký vận hành. Lặp lại mỗi tháng.

### 16.4 Cần backup gì

| Thứ                 | Bắt buộc | Cách làm                                   |
| ------------------- | -------- | ------------------------------------------ |
| PostgreSQL          | Có       | `pg_dump -Fc` (Bước 4.5)                   |
| File `.env`         | Có       | Lưu trong password manager (KHÔNG vào git) |
| Mã nguồn            | Có       | Git remote private đã là bản sao           |
| Ảnh upload (nếu có) | Nếu dùng | rsync/rclone thư mục upload định kỳ        |
| Redis               | Không    | Chỉ chứa cache/lock/queue — dựng lại được  |

---

## Bước 17 — Bật 2FA admin + rà quyền (20 phút)

### 17.1 Enroll TOTP

1. Cài Google Authenticator / Authy / 1Password trên điện thoại.
2. Đăng nhập `/admin` → vào `/admin/security`.
3. Quét QR → nhập mã 6 số → lưu **recovery codes** ra nơi an toàn (mỗi mã dùng **một lần**).
4. Kiểm tra: gọi một API quản trị bất kỳ (ví dụ lưu cài đặt cảnh báo) → phải thành công, không còn `403`.

`ADMIN_2FA_REQUIRED` production **mặc định bật**. Admin chưa enroll vẫn đăng nhập được nhưng mọi API
quản trị trả 403 `TWO_FACTOR_REQUIRED` — đây là hành vi đúng, không phải bug.

### 17.2 Rà quyền & bí mật

- [ ] Đổi mật khẩu admin seed thành mật khẩu mạnh mới (không dùng mật khẩu trong `.env` lâu dài),
      sau đó xoá `ADMIN_PASSWORD` khỏi `.env` trên production.
- [ ] Xoá `SUPPLIER_*_API_KEY` khỏi `.env` sau khi đã nhập trong `/admin/suppliers`? — **Không bắt buộc**:
      env chỉ dùng lúc seed; credential thật lưu mã hoá trong DB. Giữ lại env là chấp nhận được nếu file
      có quyền `600`, nhưng nên xoá để giảm bề mặt lộ.
- [ ] Kiểm tra user/API key không dùng trong `/admin/users`.
- [ ] Rà `.gitleaks.toml` + chạy thử `gitleaks detect` nếu repo public.

### 17.3 Kiểm tra `ENCRYPTION_KEY` đã thật sự dùng

```bash
sudo journalctl -u digishop --since "1 hour ago" --no-pager | grep -i encryption
# Kỳ vọng: KHÔNG có dòng "ENCRYPTION_KEY chưa được cấu hình"
```

Nếu có → `.env` sai định dạng (phải đúng 64 ký tự hex). Sửa và restart **ngay**, trước khi phát sinh dữ liệu
được mã hoá bằng khoá suy ra từ `SESSION_SECRET`.

---

## Bước 18 — Go-live checklist (15 phút)

Ký nhận từng dòng, không bỏ qua:

**Hạ tầng**

- [ ] `https://<domain>` mở được, HTTP tự redirect 301 sang HTTPS.
- [ ] Cert TLS hợp lệ, `certbot renew --dry-run` pass.
- [ ] `ufw status`: chỉ 22/80/443; `ss -lntp`: 3000/5432/6379 chỉ loopback.
- [ ] SSH: root bị chặn, password auth tắt, fail2ban active.
- [ ] Swap bật (nếu RAM ≤ 2 GB), timezone `Asia/Ho_Chi_Minh`.

**Dữ liệu**

- [ ] `npm run db:migrate` pass, không có migration pending (`npx prisma migrate status`).
- [ ] Seed đã chạy, có admin + settings + NCC.
- [ ] Backup cron chạy được, đã **restore thử** thành công 1 lần.

**Ứng dụng**

- [ ] `/api/health` = 200 `ok` với đủ 4 checks.
- [ ] Đăng ký → đăng nhập → ví tự tạo.
- [ ] Tạo lệnh nạp → QR đúng ngân hàng/số TK/nội dung.
- [ ] Chuyển khoản thật nhỏ → ví tăng, có bút toán `DEPOSIT`.
- [ ] Mua 1 sản phẩm → `SUCCESS` → credential hiển thị.
- [ ] `/admin/orders` thấy đơn, `/admin/sync` chạy được.
- [ ] SSE: 2 tab cùng cập nhật khi admin đổi sản phẩm.
- [ ] Log 1 giờ gần nhất không có `ENCRYPTION_KEY`, `DATABASE_BUSY`, `RATE_LIMIT_UNAVAILABLE`, `P2022`.

**Vận hành**

- [ ] Uptime monitor trỏ `/api/health`, đã test báo động (tạm stop app → nhận cảnh báo).
- [ ] `ADMIN_ALERT_EMAIL` nhận được mail cảnh báo thử.
- [ ] 2FA admin đã enroll, recovery codes lưu ngoài máy.
- [ ] Worksheet (A3) lưu trong password manager, không nằm trong repo.
- [ ] Đã ghi lại: ngày go-live, phiên bản `git rev-parse --short HEAD`, người phụ trách.

---

# Phần C — Vận hành

## C1. Deploy bản mới (mỗi lần release)

### C1.1 Quy trình 5 lệnh

```bash
cd /srv/digishop
git pull                                   # 1) mã nguồn mới
npm ci                                     # 2) dependency (postinstall chạy prisma generate)
npm run db:migrate                         # 3) migration TRƯỚC khi chạy bản mới
npm run build                              # 4) build lại (không copy .next từ máy dev)
sudo systemctl restart digishop            # 5) khởi động bản mới
```

- **Không** chạy `npm run build` khi `next dev` đang chạy trên cùng thư mục (làm hỏng `.next/dev`).
- Restart có downtime ~2–5 giây. Cần zero-downtime thì xem [C4](#c4-scale-nhiều-instance).
- Nếu migration nặng (thêm index trên bảng lớn): chạy `CREATE INDEX CONCURRENTLY` tay, rồi
  `npx prisma migrate resolve --applied <tên_migration>`.

### C1.2 Script deploy dùng lại được

```bash
tee /srv/digishop/deploy.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd /srv/digishop

echo "==> Backup trước khi deploy"
/usr/local/bin/digishop-db-backup.sh

echo "==> Pull code"
git pull --ff-only

echo "==> Install + generate"
npm ci

echo "==> Migrate + schema drift check"
npm run db:migrate

echo "==> Build"
npm run build

echo "==> Restart"
sudo systemctl restart digishop
sleep 8

echo "==> Health"
curl -fsS http://127.0.0.1:3000/api/health | head -c 300 || {
  echo "HEALTH CHECK FAILED - xem: sudo journalctl -u digishop -n 100"; exit 1; }
EOF
chmod +x /srv/digishop/deploy.sh
```

### C1.3 Rollback

Không có migration lùi tự động. Khi bản mới hỏng:

```bash
cd /srv/digishop
git log --oneline -5
git checkout <commit_cu>
npm ci && npm run build
sudo systemctl restart digishop
```

Nếu migration đã áp và không tương thích ngược → phải restore DB từ backup (`pg_restore`) rồi checkout.
Vì vậy: **backup trước mọi deploy** (đã nằm trong `deploy.sh`).

### C1.4 Checklist sau mỗi lần deploy

- [ ] `/api/health` = 200 `ok`.
- [ ] `sudo journalctl -u digishop --since "5 min ago"` không có lỗi mới.
- [ ] Thử 1 luồng tiền (tạo lệnh nạp hoặc mua thử ở staging).

---

## C2. Tham chiếu đầy đủ biến môi trường

### C2.1 Bắt buộc — thiếu là hỏng hoặc fail-closed

| Biến                  | Giá trị production                                                | Cách sinh / ghi chú                                                                                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`            | `production`                                                      | Bật cookie `secure`, HSTS, ẩn log debug                                                                                                                                                                                               |
| `DATABASE_URL`        | `postgresql://user:pass@127.0.0.1:5432/marketplace?schema=public` | Dùng `127.0.0.1`, không dùng `localhost` (IPv6 `::1` → `P1001`)                                                                                                                                                                       |
| `REDIS_URL`           | `redis://:MAT_KHAU@127.0.0.1:6379/0`                              | Mật khẩu chỉ chữ + số để tránh percent-encode                                                                                                                                                                                         |
| `SESSION_SECRET`      | chuỗi ≥ 32 ký tự                                                  | `openssl rand -base64 48`. Thiếu → chặn đăng nhập. Đổi → toàn bộ phiên cũ bị huỷ                                                                                                                                                      |
| `ENCRYPTION_KEY`      | đúng **64 ký tự hex**                                             | `openssl rand -hex 32`. Mã hoá credential NCC + bản sao API key. Thiếu → app vẫn chạy nhưng **suy khoá từ `SESSION_SECRET`** và log lỗi mỗi lần boot; đổi `SESSION_SECRET` khi đó sẽ mất dữ liệu đã mã hoá. **Đặt ngay từ ngày đầu.** |
| `NEXT_PUBLIC_APP_URL` | `https://shop.example.com`                                        | Không có dấu `/` cuối. Sai → link email/QR trỏ sai                                                                                                                                                                                    |

### C2.2 Thanh toán

| Biến                         | Ghi chú                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `SEPAY_WEBHOOK_SECRET`       | **Bắt buộc** để verify HMAC-SHA256. Thiếu **cả** secret và API key → webhook trả **503** và **không cộng tiền** (fail-closed) |
| `SEPAY_API_KEY`              | Dùng khi SePay xác thực bằng API key thay vì chữ ký                                                                           |
| `VIETQR_BANK_BIN`            | Mặc định `970422` (MBBank). Sai BIN → khách quét ra sai ngân hàng                                                             |
| `VIETQR_BANK_ACCOUNT_NUMBER` | Số tài khoản nhận tiền. Mặc định rỗng — **phải điền**                                                                         |
| `VIETQR_BANK_ACCOUNT_NAME`   | Tên chủ tài khoản hiển thị trên QR                                                                                            |

### C2.3 Connection pool Postgres

| Biến                               | Mặc định | Production gợi ý                             |
| ---------------------------------- | -------- | -------------------------------------------- |
| `DATABASE_POOL_MAX`                | `10`     | 1 instance: 10–20. 4 instance: 8–10/instance |
| `DATABASE_POOL_CONNECT_TIMEOUT_MS` | `10000`  | Giữ 10s. `0` = chờ vô hạn = request treo     |
| `DATABASE_POOL_IDLE_TIMEOUT_MS`    | `30000`  | 30–60s                                       |

```
(số instance app) × DATABASE_POOL_MAX + (worker:sync nếu chạy riêng) × pool + ~10 dự phòng
    <  max_connections của Postgres
```

Vượt ngưỡng → request nhận `503 DATABASE_BUSY` (không treo), nhưng khách vẫn thấy lỗi. Thiếu connection
cũng làm health check fail.

### C2.4 Bảo mật

| Biến                       | Ghi chú                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY`              | `true` **chỉ khi** chạy sau nginx/Cloudflare có ghi đè `X-Forwarded-For`. Đặt sai → kẻ tấn công giả IP để né rate limit |
| `ADMIN_2FA_REQUIRED`       | Production **mặc định bật**. Admin chưa enroll vẫn đăng nhập được nhưng mọi API quản trị trả 403                        |
| `TWO_FACTOR_ISSUER`        | Tên hiện trong app Authenticator, vd `Digishop`                                                                         |
| `ARGON2_SECRET`            | Pepper cho mật khẩu. **Đặt ngay từ đầu** — đổi sau đó sẽ làm mọi mật khẩu cũ không verify được                          |
| `SSE_MAX_STREAMS_PER_USER` | Mặc định `3`                                                                                                            |
| `SSE_MAX_STREAMS_PER_IP`   | Mặc định `25`. Tăng nếu nhiều khách chung IP NAT (quán net, văn phòng)                                                  |

### C2.5 Worker & đối soát

| Biến                                 | Mặc định | Ghi chú                                                                                |
| ------------------------------------ | -------- | -------------------------------------------------------------------------------------- |
| `SYNC_WORKER_ENABLED`                | `true`   | **Chỉ một** process được `true`. Scale nhiều instance → `false` ở các instance còn lại |
| `SYNC_WORKER_TICK_MS`                | `30000`  | Nhịp quét                                                                              |
| `HEALTH_EXPECT_SYNC_WORKER`          | `true`   | Đặt `false` nếu không chạy worker (health sẽ không báo lỗi thiếu heartbeat)            |
| `ORDER_STUCK_MINUTES`                | `10`     | Ngưỡng đơn bị coi là kẹt → cảnh báo admin                                              |
| `SYNC_MAX_DEACTIVATION_RATIO`        | `0.3`    | Chống "sync làm trống gian hàng"                                                       |
| `SYNC_MIN_CATALOG_SIZE`              | `10`     | Catalog nhỏ hơn ngưỡng này bỏ qua kiểm tra tỉ lệ                                       |
| `BALANCE_REFRESH_CONCURRENCY`        | `4`      | Số NCC gọi song song khi "Kiểm tra số dư" (tối đa 10)                                  |
| `BALANCE_REFRESH_TIMEOUT_MS`         | `8000`   | Timeout mỗi lời gọi profile NCC                                                        |
| `BALANCE_REFRESH_FRESHNESS_MINUTES`  | `5`      | Bỏ qua NCC vừa kiểm tra trong X phút                                                   |
| `BALANCE_REFRESH_BREAKER_MINUTES`    | `15`     | Bỏ qua NCC đang ERROR trong X phút                                                     |
| `BALANCE_REFRESH_WORKER_CONCURRENCY` | `1`      | Số job song song trong worker BullMQ                                                   |
| `LOG_RETENTION_DAYS`                 | `30`     | `SupplierApiLog`                                                                       |
| `SYNC_LOG_RETENTION_DAYS`            | `90`     | `SupplierSyncLog` đã kết thúc                                                          |
| `PAYMENT_WEBHOOK_RETENTION_DAYS`     | `180`    | `PaymentWebhook` đã xử lý                                                              |

### C2.6 Email / cảnh báo

| Biến                                                            | Ghi chú                                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Thiếu cấu hình: dev in OTP ra console, production **chỉ ghi log lỗi** → khách không đặt lại được mật khẩu. Bắt buộc nếu mở "Quên mật khẩu" |
| `ADMIN_ALERT_EMAIL`                                             | Email nhận cảnh báo vận hành, nhiều địa chỉ cách nhau dấu phẩy                                                                             |
| `BALANCE_ALERT_REPEAT_MINUTES`                                  | Mặc định `1440` (1 ngày)                                                                                                                   |

> Danh sách email cảnh báo và chu kỳ nhắc còn chỉnh được trong `/admin/suppliers → Cài đặt cảnh báo`
> (giá trị DB ưu tiên hơn env).

### C2.7 Chỉ dùng lần đầu (seed)

| Biến                                        | Ghi chú                                               |
| ------------------------------------------- | ----------------------------------------------------- |
| `ADMIN_EMAIL`                               | Tài khoản admin do seed tạo, **chỉ khi chưa tồn tại** |
| `ADMIN_PASSWORD`                            | Thiếu ở production → seed **bỏ qua** bước tạo admin   |
| `SUPPLIER_QUANGVINH_BASE_URL` / `_API_KEY`  | Seed NCC; sau đó sửa được trong `/admin/suppliers`    |
| `SUPPLIER_SHOPFB2027_BASE_URL` / `_API_KEY` | Như trên                                              |

### C2.8 Tuỳ chọn

| Biến                   | Ghi chú                                   |
| ---------------------- | ----------------------------------------- |
| `CHECKPOINT_DISABLE=1` | Tắt telemetry của Next CLI (CI đang dùng) |

---

## C3. Cấu hình Postgres / Redis chi tiết

### C3.1 Tham số Postgres theo RAM

| Tham số                | 2 GB  | 4 GB    | 8 GB  |
| ---------------------- | ----- | ------- | ----- |
| `shared_buffers`       | 512MB | 1GB     | 2GB   |
| `effective_cache_size` | 1.5GB | 3GB     | 6GB   |
| `work_mem`             | 8MB   | 16MB    | 32MB  |
| `maintenance_work_mem` | 128MB | 256MB   | 512MB |
| `max_connections`      | 100   | 100–150 | 200   |

Thêm `timezone = 'Asia/Ho_Chi_Minh'` và `log_min_duration_statement = 500ms` để bắt truy vấn chậm.

### C3.2 Redis — cấu hình tối thiểu an toàn

```
requirepass <mật khẩu mạnh>
bind 127.0.0.1 -::1
maxmemory 512mb
maxmemory-policy noeviction     # KHÔNG dùng allkeys-lru: mất key rate limit/lock là mất an toàn
appendonly yes
appendfsync everysec
```

- [ ] Nếu Redis chết: đăng nhập, nạp tiền, đặt hàng đều trả `503 RATE_LIMIT_UNAVAILABLE` (cố ý fail-closed).
      Vì vậy phải giám sát Redis như giám sát DB.
- [ ] Không dùng chung Redis với ứng dụng khác.
- [ ] `maxmemory` đầy + `noeviction` → ghi sẽ lỗi. Theo dõi `used_memory` (`redis-cli info memory`).

### C3.3 Tìm kiếm khi catalog lớn

Truy vấn tìm kiếm dùng `ILIKE` (leading wildcard nên B-tree không dùng được). Đã có sẵn trigram:

- `schema.prisma`: `@@index([name(ops: raw("gin_trgm_ops"))], type: Gin)` trên `Product`.
- Migration `20261210100000_product_name_trgm_index`: `CREATE EXTENSION IF NOT EXISTS pg_trgm` +
  `CREATE INDEX "Product_name_idx" ON "Product" USING GIN ("name" gin_trgm_ops)`.

Với DB đã có dữ liệu lớn, tạo index ngoài giờ cao điểm bằng `CONCURRENTLY` (chạy tay một lần, sau đó
`schema.prisma` vẫn coi index là của mình nên `db:check` không báo lệch):

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Product_name_idx"
  ON "Product" USING gin (name gin_trgm_ops);
```

### C3.4 PgBouncer (tuỳ chọn)

Nếu đặt PgBouncer trước Postgres: dùng **transaction pooling** và kiểm tra kỹ chế độ prepared statement
với `pg` (test lại toàn bộ luồng tiền trên staging trước khi lên thật).

---

## C4. Scale nhiều instance

| Việc                | Cách làm                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker đồng bộ      | Chỉ **1** instance `SYNC_WORKER_ENABLED=true`; hoặc tắt hết và chạy riêng `npm run worker:sync`                                                                                 |
| `DATABASE_POOL_MAX` | Chia nhỏ theo công thức ở C2.3                                                                                                                                                  |
| Realtime SSE        | Đa instance: event publish lên Redis channel `realtime:events`, mỗi process relay event của process khác. Redis tắt → realtime chỉ trong 1 process                              |
| Bộ đếm SSE          | Trong Redis (`sse:streams:user:*`, `sse:streams:ip:*`, TTL 300s + heartbeat gia hạn) → giới hạn là thật, không nhân theo số instance. Redis chưa sẵn sàng thì tạm đếm trong RAM |
| Migration           | Chạy 1 lần duy nhất, trước khi rollout                                                                                                                                          |
| Session             | Token HMAC tự chứa → instance nào cũng xác thực được (không cần sticky session)                                                                                                 |

**Cấu hình 2 instance sau nginx (ví dụ):**

| Instance | `SYNC_WORKER_ENABLED` | `HEALTH_EXPECT_SYNC_WORKER` | `DATABASE_POOL_MAX` |
| -------- | --------------------- | --------------------------- | ------------------- |
| app-1    | `true`                | `true`                      | `8`                 |
| app-2    | `false`               | `false`                     | `8`                 |

`max_connections` ≥ 2×8 + 10 = 26 → 100 an toàn. Nginx `upstream` round-robin 2 cổng 3000/3001.

---

## C5. Vận hành định kỳ

| Chu kỳ             | Việc                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Hằng ngày          | Xem `/api/health`, log lỗi, số đơn kẹt (`PROCESSING`/`RECONCILIATION`), cảnh báo số dư NCC    |
| Hằng tuần          | Kiểm tra `PaymentWebhook` chưa `processed`, đối soát tiền vào ngân hàng vs ví                 |
| Hằng tháng         | `npm audit --omit=dev --audit-level=high`; rà user/API key không dùng; thử **restore backup** |
| Khi đổi secret     | Xem C6                                                                                        |
| Trước mùa cao điểm | Đo lại pool theo C2.3, kiểm tra index (`pg_stat_user_indexes`), bật `pg_trgm` nếu catalog lớn |

### C5.1 Log

- Logger là `pino` ghi JSON ra stdout → thu bằng `journald` / Docker log driver / agent.
- Không ghi log ra file trong container; không log payload webhook thô ở mức `info`.
- Lệnh hay dùng:

```bash
sudo journalctl -u digishop -f                          # theo dõi realtime
sudo journalctl -u digishop --since "1 hour ago" -p err  # chỉ lỗi
sudo journalctl -u digishop --since today | grep -c '"level":50'
```

### C5.2 Kiểm tra sức khoẻ DB định kỳ

```bash
# Bảng phình to / index không dùng
sudo -u postgres psql marketplace -c "
select relname, n_live_tup, pg_size_pretty(pg_total_relation_size(relid)) as size
from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 10;"

# Truy vấn chậm
sudo -u postgres psql marketplace -c "
select calls, mean_exec_time::int ms, query
from pg_stat_statements order by mean_exec_time desc limit 10;"
```

---

## C6. Xoay khoá & xử lý khẩn cấp

| Tình huống                           | Lệnh / cách xử lý                                                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Đổi `ENCRYPTION_KEY` (đã có dữ liệu) | `OLD_ENCRYPTION_KEY=<khoá cũ> npm run db:reencrypt-secrets` (hoặc `OLD_KEY_FROM_SESSION_SECRET=true`). Bỏ bước này → sync NCC lỗi 401, partner mất quyền đọc lại key |
| Đổi `SESSION_SECRET`                 | Hợp lệ nhưng **đăng xuất toàn bộ** người dùng (token HMAC cũ hết hiệu lực)                                                                                           |
| Đổi `ARGON2_SECRET`                  | ❌ Không làm sau khi đã có user — mọi mật khẩu cũ không verify được                                                                                                  |
| Đổi mật khẩu Redis                   | Sửa `requirepass` + `REDIS_URL` → `systemctl restart redis-server digishop`. Redis restart làm mất lock đang giữ (job có thể chạy lại)                               |
| Admin mất thiết bị 2FA               | `npm run admin:reset-2fa -- admin@example.com` (chạy trên server, thu hồi toàn bộ session)                                                                           |
| Nghi lộ API key partner              | Admin thu hồi/cấp lại trong `/admin/users` hoặc user tự regenerate ở `/account`                                                                                      |
| Redis sập                            | Khôi phục Redis trước — mọi thao tác cần rate limit sẽ trả 503 cho tới khi Redis sống lại                                                                            |
| Quá tải DB                           | Tăng `DATABASE_POOL_MAX` **trong giới hạn** `max_connections`, hoặc thêm index; kiểm tra log `P2024/P2028`                                                           |
| Rò rỉ secret trong git               | Rotate secret, `gitleaks detect`, cân nhắc rewrite history; xem `.gitleaks.toml`                                                                                     |

---

## C7. Lỗi production thường gặp

| Triệu chứng                                                    | Nguyên nhân thường gặp                                                      | Cách sửa                                                                               |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Đăng nhập xong vẫn như khách                                   | Chạy HTTP nhưng `NODE_ENV=production` → cookie `secure` bị bỏ               | Bắt buộc HTTPS                                                                         |
| `503 RATE_LIMIT_UNAVAILABLE`                                   | Redis chết / sai mật khẩu / `maxmemory-policy` evict key                    | Sửa Redis, kiểm tra `REDIS_URL`                                                        |
| `503 DATABASE_BUSY`                                            | Pool cạn do `DATABASE_POOL_MAX` quá nhỏ hoặc transaction giữ connection lâu | Xem công thức C2.3, kiểm tra truy vấn chậm                                             |
| Webhook trả 503, ví không tăng                                 | Thiếu `SEPAY_WEBHOOK_SECRET` / `SEPAY_API_KEY`                              | Điền secret, khởi động lại (fail-closed là cố ý)                                       |
| `/api/health` 503 nhưng site vẫn chạy                          | `catalog.suppliersWithLastError > 0` hoặc worker heartbeat cũ               | Xem `/admin/sync`, chạy lại sync                                                       |
| Ảnh/QR VietQR sai ngân hàng                                    | `VIETQR_BANK_BIN` / số tài khoản sai                                        | Sửa env, không cần build lại                                                           |
| `PrismaClientInitializationError` / 503 `DATABASE_UNAVAILABLE` | `DATABASE_URL` sai, DB chưa lên, user thiếu quyền                           | Kết nối thử bằng đúng user đó                                                          |
| SSE tự ngắt sau ~60s                                           | Proxy buffer/timeout                                                        | Bật `proxy_buffering off`, `proxy_read_timeout 3600s`                                  |
| Build xong vào web lỗi 500 hàng loạt                           | Quên `npm run db:migrate`                                                   | Chạy migration rồi restart                                                             |
| `P2022: The column ... does not exist`                         | Bản deploy có `schema.prisma` mới nhưng thiếu migration                     | Viết migration + `npm run db:migrate`, đừng `db push`                                  |
| Upload kho tài khoản trả **413**                               | `client_max_body_size` của proxy nhỏ hơn 5MB                                | Đặt ≥ `6m` (Bước 10.2)                                                                 |
| `npm ci` lỗi `EACCES`                                          | Đã từng chạy `sudo npm`                                                     | `sudo chown -R shop:shop /srv/digishop`                                                |
| Build bị `Killed` (OOM)                                        | VPS 1–2 GB, không có swap                                                   | Bật swap (Bước 2.6) hoặc build trên máy khác rồi rsync `.next` **cùng phiên bản Node** |
| `.env` đổi nhưng app không nhận                                | systemd đọc `EnvironmentFile` lúc start                                     | `sudo systemctl restart digishop`                                                      |
| App chạy nhưng port 3000 không lên                             | Service cũ còn giữ cổng                                                     | `sudo ss -lntp \| grep 3000`, `systemctl status digishop`                              |

---

## C8. Tài nguyên tối thiểu

| Quy mô               | App                  | Postgres                             | Redis              |
| -------------------- | -------------------- | ------------------------------------ | ------------------ |
| < 200 khách/ngày     | 2 vCPU / 2 GB        | 2 vCPU / 2 GB, `max_connections=100` | 256 MB             |
| ~1.000 khách/ngày    | 2 vCPU / 4 GB        | 2 vCPU / 4 GB                        | 512 MB             |
| Bán lẻ đồng thời cao | 2+ instance (xem C4) | 4 vCPU / 8 GB + PITR                 | 1 GB, `noeviction` |

Ổ đĩa: 20 GB+ cho app + log; Postgres tách volume riêng, dung lượng ≥ 3× dữ liệu dự kiến.

---

## C9. Việc chưa làm — biết trước khi mở rộng

1. ~~**Đa instance realtime**~~ → **đã làm**: Redis pub/sub channel `realtime:events` + bộ đếm stream
   trong Redis (`sse:streams:*`). Redis tắt thì tự lùi về 1 process, không làm sập SSE.
2. ~~**Tìm kiếm**~~ → **đã làm**: `pg_trgm` + GIN `Product_name_idx` (xem C3.3).
3. ~~**Cache danh sách sản phẩm**~~ → **đã làm**: trang 1 cache 30s, chỉ khi không search và không phải
   view admin; mọi write sản phẩm/sync/category vẫn xoá theo prefix `cache:products:list`.
4. **Sync NCC**: upsert từng sản phẩm (N+1) — nên chuyển sang lô khi catalog lớn.
5. **CSP**: còn `'unsafe-inline'` cho script (cần nonce để bỏ).
6. **Xác thực email** và **tuổi thọ phiên tuyệt đối** (hiện chỉ trượt hạn 30 ngày).
7. **`npm audit`**: còn 3 cảnh báo `high` trong `effect` (chỉ dùng bởi `@prisma/config`, công cụ CLI,
   không nằm trong bundle runtime) — theo dõi bản Prisma 7.x kế tiếp.
8. ~~**Drift migration**~~ → **đã xử lý**: migration `20261127093000_user_api_key_ip_whitelist` drop
   `username/avatar/phone` + thêm `apiKey/ipWhitelist`; `npm run db:check` trên DB dev hiện báo
   _No difference detected_. Production dựng mới chỉ cần `npm run db:migrate`.
9. **Hoàn tiền**: admin đã có nút + API `POST /api/admin/orders/[id]/refund` (bắt buộc
   `Idempotency-Key`, hoàn một phần hoặc toàn bộ, cộng ví + ghi sổ cái + audit trong cùng transaction).
   Chưa mở luồng khách tự gửi yêu cầu hoàn tiền.
