# GuardFolder

[![CI](https://github.com/LyVuDue/GuardFolder/actions/workflows/ci.yml/badge.svg)](https://github.com/LyVuDue/GuardFolder/actions/workflows/ci.yml)

GuardFolder là ứng dụng ATTT cục bộ để kiểm tra tính toàn vẹn file (FIM), phát hiện giả mạo bản chuẩn bằng chữ ký **HMAC-SHA256**, đặt bẫy **Canary Honeypot** chống Ransomware và lưu nhật ký điều tra số nối chuỗi băm (**Hash-Chained Audit Trail**).

![GuardFolder Architecture](docs/architecture.drawio.png)

## Mở ứng dụng

1. Cần Node.js 18 trở lên (`node --version`).
2. Nhấp đúp `Mo_GuardFolder.cmd` trong `D:\DuAn_CNTT_ATTT\GuardFolder`. Trình duyệt sẽ tự mở giao diện.
3. Giữ cửa sổ dòng lệnh mở khi sử dụng. Đóng cửa sổ đó để dừng ứng dụng.

Nếu trình duyệt không tự mở, sao chép địa chỉ `http://127.0.0.1:...` được in trong cửa sổ dòng lệnh vào thanh địa chỉ trình duyệt.

## Cách dùng

1. Dán đường dẫn hoặc bấm **Duyệt thư mục**.
2. Bấm **Tạo bản chuẩn**. GuardFolder đọc file, tính SHA-256 và lưu bản chuẩn trong `data/baselines` cạnh chương trình.
3. Sau khi thư mục có thay đổi, bấm **Quét thay đổi** để xem file mới, đã sửa và đã xóa.
4. Có thể tìm kiếm, lọc kết quả, xuất JSON hoặc CSV.
5. Khi bạn đã kiểm tra và chấp nhận các thay đổi, bấm **Cập nhật bản chuẩn**. Bản chuẩn cũ vẫn còn trong `data/baselines`.

Danh sách thư mục và bản chuẩn nằm trong `data` trên ổ D. Báo cáo chỉ được tạo khi bạn bấm xuất. Giao diện chỉ lắng nghe tại `127.0.0.1` trên máy này.

## Dòng lệnh

Bản CLI vẫn dùng được:

```powershell
node .\guardfolder.js init "D:\DuAnCanTheoDoi" .\du-an-baseline.json
node .\guardfolder.js check "D:\DuAnCanTheoDoi" .\du-an-baseline.json
```

CLI và giao diện dùng hai kiểu lưu baseline riêng. Mã thoát CLI: `0` không đổi, `2` có thay đổi, `3` lỗi. Thêm `--json` vào lệnh `check` để xuất JSON.

## Giới hạn

- Bỏ qua liên kết tượng trưng, file đặc biệt và các mẫu liệt kê trong tệp `.guardignore`. Nếu một file đổi ngay trong lúc đọc, chương trình báo lỗi để bạn quét lại.
- Chỉ phát hiện khác biệt nội dung. Nó không xác định ai sửa file hoặc thay đổi đó có độc hại không.
- Người có quyền sửa cả chương trình và dữ liệu baseline có thể làm kết quả mất tin cậy. Muốn dùng trong môi trường nghiêm túc, cần bảo vệ thư mục `data` bằng quyền truy cập phù hợp.

## Kiểm thử

Chạy `node --test` trong thư mục chương trình.


## Nâng cấp GuardFolder v2.0
- **Chữ ký chống giả mạo HMAC-SHA256 (`security-v2.js`):** Tự động sinh khóa bí mật cục bộ (`data/hmac.key`) và ký toàn bộ tệp bản chuẩn; phát hiện ngay nếu kẻ tấn công chỉnh sửa file `baseline.json`.
- **Lịch sử Snapshot & loại trừ `.guardignore`:** Hiển thị danh sách các bản chuẩn đã lưu kèm trạng thái xác thực chữ ký HMAC-SHA256 (`/api/history`), hỗ trợ tệp `.guardignore` loại trừ thư mục tạm (`*.tmp`, `cache`, `node_modules`).
- **Giám sát thời gian thực (`fs.watch`):** Theo dõi thay đổi file theo thời gian thực ngay trên giao diện Web (`/api/watch/start`, `/api/watch/stop`, `/api/watch/status`).
- **Cảnh báo Telegram Bot & Xuất HTML/JSON/CSV:** Gửi thông báo tức thời qua Telegram Bot API và xuất báo cáo kiểm toán ra HTML, JSON hoặc CSV.
