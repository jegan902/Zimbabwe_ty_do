# Hướng dẫn cài đặt cho người mới clone repo

Tài liệu này dành cho dev vừa `git clone` dự án Digishop về máy và muốn chạy được local từ đầu.
Làm theo đúng thứ tự dưới đây là đủ; các phần nâng cao (deploy, nghiệp vụ) nằm ở mục **Tài liệu liên quan**.

---

## 1. Yêu cầu môi trường

| Thành phần     | Yêu cầu                                                                        |
| -------------- | ------------------------------------------------------------------------------ |
| Node.js        | **20+** (CI đang chạy Node **24**, nên dùng 22/24 để tránh lệch)               |
| npm            | đi kèm Node                                                                    |
| Docker Desktop | Bắt buộc nếu muốn dùng Postgres 16 + Redis 7 có sẵn trong `docker-compose.yml` |
| Git            | để clone repo                                                                  |
| Hệ điều hành   | macOS / Linux; Windows nên dùng **WSL2**                                       |

Kiểm tra nhanh:

```bash
node -v        # >= 20
npm -v
docker -v
docker compose version
```

Nếu đã có Postgres 16 và Redis 7 chạy sẵn trên máy (không dùng Docker) thì bỏ qua bước Docker,
chỉ cần sửa `DATABASE_URL` / `REDIS_URL` cho khớp.

---

## 2. Clone và cài dependency

```bash
git clone <repo-url> Zimbabwe_ty_do
cd Zimbabwe_ty_do
npm install
```

`npm install` tự chạy `prisma generate` qua `postinstall`. Nếu bước này lỗi, chạy lại:

```bash
npx prisma generate
```

---

## 3. Tạo file `.env`

```bash
cp .env.example .env
```

`.env` đã nằm trong `.gitignore` — **không bao giờ commit file này** (CI có gitleaks quét secret).

Các biến **tối thiểu** phải điền để chạy được:

```dotenv
# Khớp với docker-compose.yml (user/mật khẩu mặc định của môi trường dev)
# DÙNG 127.0.0.1, KHÔNG dùng localhost — xem giải thích ngay bên dưới.
DATABASE_URL="postgresql://marketplace:marketplace_dev_password@127.0.0.1:5432/marketplace?schema=public"
REDIS_URL="redis://127.0.0.1:6379"

# Sinh bằng: openssl rand -base64 48   (tối thiểu 32 ký tự)
SESSION_SECRET="<chuỗi-ngẫu-nhiên>"
# Sinh bằng: openssl rand -hex 32      (đúng 64 ký tự hex)
ENCRYPTION_KEY="<64-ký-tự-hex>"

NEXT_PUBLIC_APP_URL="http://localhost:3000"

# Tài khoản admin do seed tạo (chỉ tạo khi email chưa tồn tại)
ADMIN_EMAIL="admin@digishop.com"
ADMIN_PASSWORD="<mật-khẩu-tự-đặt>"

# BẮT BUỘC để seed chạy được (xem lưu ý bên dưới)
SUPPLIER_SHOPFB2027_BASE_URL="https://quangvinhmedia.store/api"
SUPPLIER_SHOPFB2027_API_KEY="<api-key-nhà-cung-cấp>"
```

> **Vì sao phải dùng `127.0.0.1` thay vì `localhost`**
> `docker-compose.yml` chỉ publish cổng ra loopback **IPv4** (`127.0.0.1:5432`, `127.0.0.1:6379`).
> Trên macOS (và nhiều máy Linux), `localhost` resolve ra **cả `::1` (IPv6) và `127.0.0.1`**, và Node có thể
> thử `::1` trước. Khi đó Prisma báo `P1001: Can't reach database server at localhost:5432` **dù container
> vẫn healthy** (`docker compose ps` vẫn xanh). Ghi thẳng `127.0.0.1` là hết hẳn lỗi này.

> **Lưu ý quan trọng về seed**
> `prisma/seed.ts` đọc cặp biến **`SUPPLIER_SHOPFB2027_*`** (không phải `SUPPLIER_QUANGVINH_*`) và
> **ném lỗi** nếu thiếu `SUPPLIER_SHOPFB2027_API_KEY`. Không có key nhà cung cấp thì vẫn migrate được
> nhưng **không seed được**: hãy xin key từ người quản lý dự án, hoặc tạm chạy `npm run db:migrate`
> rồi thêm nhà cung cấp thủ công trong `/admin/suppliers`.

Các biến tùy chọn nên biết (chi tiết trong `.env.example`):

- `SMTP_*`: gửi OTP / email cảnh báo. Thiếu cấu hình thì ở dev OTP **in ra console**.
- `SEPAY_*`, `VIETQR_*`: nạp tiền tự động qua webhook / sinh VietQR.
- `TRUST_PROXY=true`: chỉ bật khi chạy sau nginx/CDN có ghi đè `X-Forwarded-For`.
- `ADMIN_2FA_REQUIRED`: mặc định bật ở production, tắt ở dev.
- `SYNC_WORKER_ENABLED=true`: worker đồng bộ chạy chung process Next (mặc định trong file mẫu).

---

## 4. Khởi động Postgres + Redis

```bash
docker compose up -d --wait          # --wait: chờ healthcheck xong mới trả về
docker compose ps
docker compose exec postgres pg_isready -U marketplace
```

Cả `postgres` và `redis` phải ở trạng thái `healthy`. Hai cổng chỉ publish ra `127.0.0.1` (đúng thiết kế),
tức là máy khác trong LAN không kết nối được — nên `DATABASE_URL` / `REDIS_URL` phải dùng `127.0.0.1`.

> Đừng chạy migrate ngay sau `docker compose up -d` (không có `--wait`): container vừa start nhưng Postgres
> chưa nhận connection sẽ gây `P1001`. Nếu nghi ngờ, kiểm tra nhanh: `nc -vz 127.0.0.1 5432`.

---

## 5. Migrate + seed dữ liệu

```bash
npm run db:setup     # = prisma migrate deploy + kiểm tra lệch schema + seed
```

Seed sẽ:

1. Upsert nhà cung cấp từ biến `SUPPLIER_SHOPFB2027_*`.
2. Bật auto-sync mỗi 300 giây.
3. Tạo tài khoản admin từ `ADMIN_EMAIL` / `ADMIN_PASSWORD` (chỉ khi chưa tồn tại).
4. Mirror toàn bộ catalog từ API nhà cung cấp lần đầu.

Bước 4 cần mạng ra Internet. Nếu lỗi mạng, seed vẫn tạo xong supplier + admin và chỉ cảnh báo;
chạy lại đồng bộ sau bằng `npm run db:sync`.

Trên macOS có thể bấm đúp `scripts/setup-local-db.command` để làm gọn bước 4 + 5.

---

## 6. Chạy dev server

```bash
npm run dev
```

Mở:

- Storefront: http://localhost:3000
- Quản trị: http://localhost:3000/admin (đăng nhập bằng `ADMIN_EMAIL` / `ADMIN_PASSWORD`)
- Health check: http://localhost:3000/api/health

Nếu chưa đặt `ADMIN_PASSWORD`, seed dùng mặc định **`admin@digishop.com` / `Admin@123456`** cho môi
trường dev. Ở `NODE_ENV=production`, seed **bỏ qua** việc tạo admin khi thiếu mật khẩu.

Worker đồng bộ catalog và quét cảnh báo số dư **tự chạy cùng process Next** (qua `src/instrumentation.ts`),
nên **không cần mở terminal thứ hai** khi chỉ phát triển tính năng.

---

## 7. Kiểm tra sau khi cài

```bash
curl -s http://localhost:3000/api/health | head -40
npm run typecheck
npm test
npm run lint
```

`/api/health` trả `200` + `"status": "ok"` khi DB, Redis và heartbeat worker đều ổn.
`503` + `degraded` thường là worker chưa kịp tick (đợi ~30–60s, xem `SYNC_WORKER_TICK_MS`), còn
`503` + `error` là DB/Redis chưa chạy.

---

## 8. Lệnh thường dùng

| Lệnh                                              | Việc                                                       |
| ------------------------------------------------- | ---------------------------------------------------------- |
| `npm run dev`                                     | Dev server + worker đồng bộ chạy nền                       |
| `npm run build` / `npm start`                     | Build và chạy production local                             |
| `npm run db:migrate`                              | Áp migration có sẵn rồi **kiểm tra schema không lệch DB**  |
| `npm run db:check`                                | Chỉ kiểm tra lệch schema (fail nếu `schema.prisma` ≠ DB)   |
| `npm run db:seed`                                 | Seed supplier + admin + sync catalog lần đầu               |
| `npm run db:setup`                                | `db:migrate` + `db:seed`                                   |
| `npm run db:sync`                                 | Đồng bộ lại catalog của mọi supplier `ACTIVE`              |
| `npm run worker:sync`                             | Chạy worker tách riêng (không bắt buộc khi dev)            |
| `npm run db:reencrypt-secrets`                    | Re-encrypt credential sau khi đổi `ENCRYPTION_KEY`         |
| `npm run admin:reset-2fa`                         | Admin mất điện thoại + mã dự phòng: `-- admin@example.com` |
| `npm run typecheck` / `npm test` / `npm run lint` | Kiểm tra như CI                                            |

Tạo migration mới (khi sửa `prisma/schema.prisma`):

```bash
npx prisma migrate dev --name <ten_migration>
npx prisma generate
# sau đó RESTART `npm run dev` để nạp Prisma client mới
```

Lưu ý: `npm run db:migrate` chỉ **deploy** migration đã có, không tạo migration mới.

> **Bắt buộc: sửa `model` là phải tạo migration.** Nếu chỉ sửa `prisma/schema.prisma` rồi chạy
> `prisma generate`, client sẽ biết field mới còn DB thì không có cột đó ⇒ mọi query của model đó chết với
> `P2022: The column <Model>.<field> does not exist in the current database`.
> Để chặn từ gốc:
>
> - `npm run db:migrate` và `npm run db:setup` kết thúc bằng `npm run db:check`
>   (`prisma migrate diff --exit-code`): lệch schema là **fail ngay** kèm câu SQL chênh lệch.
> - CI chạy đúng chuỗi này trong job `verify`, nên PR quên migration sẽ **đỏ** trước khi merge.
> - Không dùng `prisma db push` cho dự án này (bỏ qua lịch sử migration rồi gây lệch về sau).

---

## 9. Sự cố thường gặp

| Hiện tượng                                                                 | Nguyên nhân / Cách xử lý                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Can't reach database server at localhost:5432` (P1001)                    | (1) Container chưa sẵn sàng: `docker compose up -d --wait`, kiểm tra `docker compose ps` phải `healthy`, `nc -vz 127.0.0.1 5432`. (2) Vẫn lỗi khi container đã `healthy`: `DATABASE_URL` đang dùng `localhost` ⇒ Node thử IPv6 `::1` (compose chỉ bind IPv4) — đổi sang `127.0.0.1` rồi restart `npm run dev`.                    |
| `P2022: The column ... does not exist in the current database`             | `schema.prisma` lệch DB (sửa model mà quên tạo migration). Chạy `npm run db:check` để xem SQL chênh lệch, tạo migration bằng `npx prisma migrate dev --name <ten>`, rồi `npx prisma generate` + restart dev. Riêng bảng `User` đã được đối soát ở migration `20261127093000_user_api_key_ip_whitelist` (`apiKey`, `ipWhitelist`). |
| `npm run db:migrate` / CI fail ở bước kiểm tra lệch schema                 | Có field/index trong `schema.prisma` chưa được migrate. Tạo migration rồi commit cả thư mục `prisma/migrations/...` — đừng chỉ commit `schema.prisma`.                                                                                                                                                                            |
| `password authentication failed for user "marketplace"`                    | `DATABASE_URL` không khớp mật khẩu trong `docker-compose.yml` (`marketplace_dev_password`).                                                                                                                                                                                                                                       |
| Seed báo `Missing SUPPLIER_QUANGVINH_API_KEY`                              | Thực ra thiếu **`SUPPLIER_SHOPFB2027_API_KEY`**; điền vào `.env` rồi chạy lại `npm run db:seed`.                                                                                                                                                                                                                                  |
| Catalog trống dù seed xong                                                 | Lần sync đầu lỗi mạng/key: sửa rồi chạy `npm run db:sync`, hoặc vào `/admin/sync`.                                                                                                                                                                                                                                                |
| `503 RATE_LIMIT_UNAVAILABLE` trên mọi request                              | Redis chưa chạy (rate limit fail-closed): `docker compose up -d redis`.                                                                                                                                                                                                                                                           |
| Log `Balance refresh worker error` / `connect ECONNREFUSED 127.0.0.1:6379` | Redis chưa chạy khi app boot. Khởi động `docker compose up -d`, rồi **restart** `npm run dev` — client Redis dùng chung bỏ cuộc sau 3 lần retry (`retryStrategy` trả `null`) nên không tự nối lại.                                                                                                                                |
| `/api/health` báo `redis: "Connection is closed."`                         | Cùng nguyên nhân trên: connection đã đóng vĩnh viễn, phải restart process app (không tự hồi).                                                                                                                                                                                                                                     |
| Prisma báo thiếu model/field mới hoặc lỗi type                             | Client stale: `npx prisma generate` rồi **restart** `npm run dev`.                                                                                                                                                                                                                                                                |
| Dev server lỗi lạ sau khi vừa `next build` / đổi migration                 | Cache Turbopack hỏng: dừng dev, xoá `.next`, chạy lại `npm run dev`.                                                                                                                                                                                                                                                              |
| Cổng 3000/5432/6379 bị chiếm                                               | Đổi cổng app: `npm run dev -- -p 3001` (nhớ cập nhật `NEXT_PUBLIC_APP_URL`); cổng DB/Redis thì sửa `docker-compose.yml`.                                                                                                                                                                                                          |
| Đăng nhập admin bị chặn `TWO_FACTOR_REQUIRED`                              | Đang ở production hoặc `ADMIN_2FA_REQUIRED=true`: bật 2FA tại `/admin/security`, hoặc reset bằng `npm run admin:reset-2fa`.                                                                                                                                                                                                       |
| Health trả `degraded` do worker chết                                       | Đợi thêm, kiểm tra `SYNC_WORKER_ENABLED`; nếu deploy không chạy worker thì đặt `HEALTH_EXPECT_SYNC_WORKER=false`.                                                                                                                                                                                                                 |

---

## 10. Cấu trúc thư mục nhanh

```
prisma/            schema + migrations + seed
scripts/           migrate api key, reencrypt, reset 2FA, worker, sync
src/app/           App Router (storefront, admin, api, api-docs)
src/components/    UI (ui/, portal/, admin/, layout/, auth/)
src/lib/           auth, security, services, suppliers, wallet, queues, realtime...
src/instrumentation.ts   khởi động worker + kiểm tra ENCRYPTION_KEY khi boot
src/proxy.ts       header bảo mật + chặn /admin khi chưa có session
```

---

## 11. Tài liệu liên quan

- [README.md](README.md) — kiến trúc catalog, danh sách lệnh, chống lạm dụng, 2FA, health check.
- [LUONG_MUA_HANG.md](LUONG_MUA_HANG.md) — luồng mua hàng & ví.
- [HUONG_DAN_TRIEN_KHAI_PRODUCTION.md](HUONG_DAN_TRIEN_KHAI_PRODUCTION.md) — checklist deploy production.
- [writing-block.md](writing-block.md) — tài liệu nghiệp vụ chi tiết.
- `.env.example` — mô tả từng biến môi trường.

---

## 12. Checklist nhanh (copy–paste)

```bash
git clone <repo-url> && cd Zimbabwe_ty_do
npm install
cp .env.example .env
# sửa .env: DATABASE_URL (dùng 127.0.0.1), SESSION_SECRET, ENCRYPTION_KEY, ADMIN_PASSWORD, SUPPLIER_SHOPFB2027_API_KEY
docker compose up -d --wait
npm run db:setup
npm run dev
# mở http://localhost:3000 và http://localhost:3000/admin
```
