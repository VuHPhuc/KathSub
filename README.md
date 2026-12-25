<div align="center">

# 🎬 KathSub — Studio NLE Video Subtitle Editor

<p align="center">
  <strong>Phần mềm làm phụ đề và lồng tiếng cho cả loạt video: nhận dạng bằng AI Whisper, dịch, lồng tiếng, gắn phụ đề vào hình. Kèm công cụ cắt, nén video và tạo ảnh GIF.</strong>
</p>

[![Release](https://img.shields.io/github/v/release/VuHPhuc/KathSub?color=f97316&label=Phi%C3%AAn%20b%E1%BA%A3n)](https://github.com/VuHPhuc/KathSub/releases)
[![Platform](https://img.shields.io/badge/Nền%20tảng-Windows%2010%20%7C%2011-blue.svg)](https://github.com/VuHPhuc/KathSub)
[![License](https://img.shields.io/badge/Giấy%20phép-MIT-green.svg)](LICENSE)

---

</div>

## 📥 Tải về & Cài đặt (Download)

Bạn có thể tải các bản phát hành chính thức trực tiếp tại mục [**Releases**](https://github.com/VuHPhuc/KathSub/releases) trên GitHub:

| Tên tệp | Loại | Mô tả |
| :--- | :---: | :--- |
| [**KathSub-Setup-1.6.1.exe**](https://github.com/VuHPhuc/KathSub/releases) | **Bộ cài đặt (Installer)** | Tự động cài đặt vào máy, tạo biểu tượng ngoài màn hình Desktop và menu Start. Khuyên dùng cho người dùng phổ thông. |
| [**KathSub Portable 1.6.1.exe**](https://github.com/VuHPhuc/KathSub/releases) | **Bản Portable (Chạy ngay)** | Chỉ cần nhấp đúp là mở phần mềm ngay, không cần cài đặt, có thể chép vào USB mang đi mọi nơi. |

> **Lưu ý trên máy tính cục bộ:** Các file `.exe` cài đặt cũng đã được đóng gói sẵn trong thư mục cục bộ tại:  
> `d:\code\KathSub\release\`

---

## ✨ Tính năng nổi bật

### 1. 🎨 Một màn hình làm trọn quy trình
- Giao diện màu be. Bên trái là các bước nhận dạng & dịch, phụ đề có sẵn, lồng tiếng và **hàng đợi**; ở giữa là video, timeline và thiết lập xuất; bên phải là danh sách phụ đề.
- **Hàng đợi nhiều video:** thêm hoặc kéo thả nhiều file, bấm **Bắt đầu xử lý** một lần, app làm lần lượt: nhận dạng → dịch → lồng tiếng → xuất. Bật **Dừng để kiểm tra** nếu muốn sửa phụ đề trước khi lồng tiếng và xuất.
- Mỗi video giữ riêng phụ đề, lịch sử hoàn tác và thiết lập xuất; nút **Áp tất cả** chép thiết lập xuất sang mọi video.
- **Lồng tiếng** bằng giọng của Windows, giọng offline (MMS) hoặc OpenAI, có chỉnh tốc độ đọc và cách khớp thời gian; âm gốc và lồng tiếng có âm lượng riêng.

### 2. 🎞️ Timeline có dải khung hình
- Track video hiện **khung hình thật** của video kèm sóng âm ở mép dưới; bên dưới là các track phụ đề, nhãn dán và lồng tiếng.
- Mở video ra là thấy trọn chiều dài; `Ctrl + lăn chuột` hoặc thanh trượt để thu phóng, lăn chuột để cuộn.
- Thanh công cụ: hoàn tác, khung ngang 16:9 / dọc 9:16, phóng đầy khung, căn giữa, **lật ngang, lật dọc, xoay, cắt viền** và **tốc độ video** (0.5× – 2×). Khung xem trước hiện đúng như file xuất.
- Cắt phụ đề (phím `S`), kéo hai đầu để chỉnh mốc thời gian, tự hít vào mép clip khi kéo.

### 3. 🎯 Trình xem thử (Preview Overlay) Kéo thả Tức thì
- Kéo thả tự do vị trí phụ đề ngay trên màn hình phát video.
- Thay đổi cỡ chữ, độ dày nét viền, màu sắc, khung nền và thấy ngay kết quả thực tế (WYSIWYG).
- **5 font đi kèm app** (Montserrat, Be Vietnam Pro, Oswald, Roboto, Playfair Display), dùng không cần mạng; bản xem trước và video xuất ra dùng chung một bộ file nên chữ Việt/Latin giống nhau. Chữ Trung, Nhật, Hàn không có trong 5 font này nên dùng font của Windows, nét chữ hai bên có thể khác.
- Tính năng **Hút dính (Magnet Snap)** giúp căn chỉnh phụ đề vào giữa hoặc mép khung hình chuẩn xác.
- **Phát chậm / nhanh** từ 0.1× đến 2× (phím `[` chậm hơn, `]` nhanh hơn) để căn thời gian những câu thoại nhanh.
- Ghi nhớ thiết lập người dùng: font/kiểu phụ đề gần nhất, âm lượng, tốc độ phát và các lựa chọn nhận dạng/dịch được giữ lại sau khi tắt app.

### 4. 🤖 Nhận diện giọng nói đa ngôn ngữ bằng AI Whisper
- Tự động nhận dạng và tách lời thoại từ video / audio sang văn bản kèm mốc thời gian chính xác (timestamp).
- Chạy offline 100% trong tiến trình chính (Node/Electron), bảo vệ quyền riêng tư và hoạt động mượt mà không cần GPU rời.
- Hỗ trợ đa dạng ngôn ngữ: **Tiếng Việt (`vi`)**, **Tiếng Anh (`en`)**, **Tiếng Nhật (`ja`)**, **Tiếng Hàn (`ko`)**, **Tiếng Trung (`zh`)**.
- Tùy chọn kích thước mô hình linh hoạt: `tiny`, `base`, `small`, `medium` và **`large-v3-turbo`** (mặc định, chính xác nhất).
- Mô hình **Anime tiếng Nhật** (`whisper-ja-anime-v0.3`, ~1.7 GB): Whisper tinh chỉnh cho giọng anime / visual novel, nghe lời thoại khi đang rên, hét chuẩn hơn hẳn (chỉ tiếng Nhật).
- **Silero VAD** chỉ đưa đoạn có giọng nói vào Whisper và cắt khúc ở chỗ ngắt nghỉ: không còn câu bịa ở chỗ im lặng, không cắt ngang giữa từ, không lặp vô tận.
- Tùy chọn nhận dạng cả tiếng rên, hét có phát âm (イク, あっ...) — kể cả tiếng rên nhỏ kiểu ASMR; tiếng thở, sột soạt, nhạc nền được lọc bỏ để không sinh phụ đề rác.

### 5. 🔤 Đọc phụ đề có sẵn trên hình (OCR)
- Dành cho video không có lời nói nhưng có phụ đề in sẵn (hardsub): đọc chữ trên hình thành phụ đề có mốc thời gian, rồi dịch tiếp như bình thường.
- Nhận ra cả **chữ trắng/vàng viền tối** lẫn **chữ màu viền trắng** (kiểu hay gặp ở video Nhật); câu hiện dần từng chữ được đọc khi đã hiện đủ.
- Đọc được cả chữ **viền hồng**, trắng hoặc đen; bản dịch tự **che chữ gốc** hoặc đặt **xuống dưới** khung hình.
- Phụ đề **đổi chỗ** (trái, phải, trên, dưới) hoặc **hai câu cùng lúc** được tách riêng và giữ đúng vị trí trên video.
- Hai công cụ đọc chữ: **Tesseract** (nhanh, offline, tải vài MB dữ liệu chữ lần đầu) hoặc **Ollama AI** với model nhìn ảnh như `qwen2.5vl:3b`, `gemma3` (chính xác hơn với font chữ cách điệu).
- Hỗ trợ tiếng Việt, Anh, Nhật, Hàn, Trung, Tây Ban Nha, Pháp, Đức, Bồ Đào Nha, Nga, Thái, Indonesia.

### 6. 🌐 Dịch thuật phụ đề song ngữ AI (NLLB offline, Ollama AI & Google Dịch)
- Dịch tự động lời thoại từ ngôn ngữ gốc sang Tiếng Việt hoặc ngôn ngữ đích khác, tạo phụ đề song ngữ hiển thị trực quan.
- **Dịch offline bằng NLLB (Transformers.js):** Hoạt động ngay trên CPU máy tính mà không cần kết nối Internet.
- **Dịch bằng Google Dịch:** Nhanh, mọi ngôn ngữ, không cần tải model (cần Internet; nội dung phụ đề được gửi lên Google).
- **Dịch qua Ollama AI cục bộ:** Kết nối linh hoạt với các mô hình ngôn ngữ lớn (LLM như Qwen 2.5, Qwen 3, Gemma 3, Llama 3...). Model đọc toàn bộ lời thoại trước (nhân vật, giới tính, xưng hô, bối cảnh), dịch từng lô kèm ngữ cảnh trước–sau, tự sửa lỗi nghe nhầm của Whisper, tự dịch lại dòng lệch và có thể soát lại bản dịch lần 2.
- Chọn **Thể loại video** (Đời thường, Gaming & Esports, Anime/Manga, 18+/Thân mật, Meme/Gen Z) để AI dịch đúng tiếng lóng và thuật ngữ (vd game: "Reloading" → "Đang thay đạn").
- **Phim 18+:** một công tắc bật nhận dạng tiếng rên, soát bản dịch lần 2 và gộp các câu chỉ có tiếng rên. Với Ollama, chọn thêm mức lời thoại (Nhẹ / Tự nhiên / Trần trụi).
- **Xưng hô** (anh – em, chị – em, mình – bạn, tao – mày) và **Ghi chú cho người dịch** (tên, quan hệ, từ muốn dùng) dùng được cho mọi thể loại khi dịch bằng Ollama.

### 7. 📦 Tích hợp cài đặt & quản lý Ollama 1-click ngay trong ứng dụng
- Tự động kiểm tra trạng thái cài đặt Ollama trên máy tính.
- Tải về và cài đặt Ollama an toàn với cơ chế xác thực chữ ký số Authenticode (`Ollama Inc.` / DigiCert) trước khi thực thi.
- Khởi động dịch vụ Ollama ngầm và tải các model dịch thuật (như `qwen3:4b`, `qwen2.5:3b`) trực tiếp ngay trong giao diện ứng dụng.

### 8. ⚡ Xuất phụ đề & video
- **Xuất phụ đề rời:** `.srt`, `.vtt` và `.ass`.
- **Xuất video MP4:** gắn phụ đề, nhãn dán và lồng tiếng; chọn tỉ lệ (gốc, 16:9, 9:16, 4:5, 1:1), cỡ hình và FPS. Có thể lưu kèm file SRT khớp với video đã xuất.

### 9. ✂️ Cắt & nén video (gộp từ KathTrimmer)
- Cắt lấy một đoạn hoặc tách đôi video, giữ nguyên chất lượng; kéo mốc ngay trên dải khung hình, phím `I` / `O` đặt điểm đầu / cuối.
- **Nén thông minh:** đặt dung lượng tối đa (500 MB, 1 GB, 2 GB hoặc tự nhập) hay để **Tự động**. App nén thử vài đoạn, đo độ nét (VMAF) rồi chọn mức nhẹ nhất mà vẫn nét; nếu ép tới đó sẽ bị mờ thì báo trước kèm dung lượng nên dùng.
- Hoặc tự chọn H.264 / H.265 với ba mức; báo dung lượng trước và sau, cảnh báo khi video có vẻ đã được nén.
- File nén được lưu **cùng thư mục với video gốc**.
- Giữ phụ đề nhúng (video có phụ đề nhúng được lưu dạng MKV) và màu 10-bit khi nén bằng H.265.

### 10. 🖼️ Tạo ảnh GIF (gộp từ KathGifMaker)
- Chọn đoạn, lấy khung hình, bỏ các khung không cần rồi lưu thành GIF.
- Chế độ cơ bản (tốc độ, chiều rộng) và nâng cao (rộng, cao, thời gian mỗi khung, số lần phát).

### 11. 🔔 Tự động cập nhật
- Mỗi lần mở app, KathSub kiểm tra GitHub Releases và hiện thông báo khi có phiên bản mới.
- Bản cài đặt (Setup): bấm **Cập nhật** để tải ngay trong app, xong thì **Khởi động lại & cập nhật** (hoặc để app tự cài khi thoát).
- Bản Portable không tự thay thế được chính nó, nên thông báo chỉ mở trang tải bản mới.

---

## 🚀 Hướng dẫn phát triển từ mã nguồn (Developers)

Nếu bạn là lập trình viên muốn tự biên dịch hoặc tùy biến KathSub:

### Yêu cầu hệ thống
- **Node.js:** phiên bản >= 18.0.0
- **npm:** phiên bản >= 9.0.0
- Hệ điều hành: Windows 10/11 (hoặc macOS/Linux cho bản tương ứng)

### Các bước cài đặt & chạy thử
```bash
# 1. Sao chép kho mã nguồn
git clone https://github.com/VuHPhuc/KathSub.git
cd KathSub

# 2. Cài đặt các thư viện phụ thuộc
npm install

# 3. Chạy môi trường phát triển (Dev Mode)
npm run dev
```

### Đóng gói ứng dụng thành file cài đặt `.exe`
```bash
# Đóng gói cho Windows 64-bit (NSIS Installer + Portable Exe)
npm run dist
```
Các file cài đặt đầu ra sẽ được tạo tại thư mục `release/`:
- `release/KathSub-Setup-<version>.exe` (kèm `KathSub-Setup-<version>.exe.blockmap`)
- `release/KathSub Portable <version>.exe`
- `release/latest.yml`

### Phát hành bản mới (để tính năng tự cập nhật hoạt động)
1. Tăng `version` trong `package.json`, chạy `npm run dist`.
2. Tạo GitHub Release với tag `v<version>` và tải lên **cả 4 file**: `latest.yml`, `KathSub-Setup-<version>.exe`, `KathSub-Setup-<version>.exe.blockmap`, `KathSub Portable <version>.exe`.
3. Giữ nguyên tên `KathSub-Setup-<version>.exe` (có dấu gạch ngang) vì `latest.yml` trỏ đúng tên này. Thiếu `latest.yml` thì bản cài đặt sẽ không thấy bản mới.

---

## ⌨️ Phím tắt hữu dụng

| Phím tắt | Chức năng |
| :---: | :--- |
| `Space` | Tạm dừng / Tiếp tục phát video |
| `S` | Cắt đôi đoạn phụ đề tại vị trí con trỏ timeline |
| `Del` | Xóa đoạn phụ đề đang chọn |
| `←` / `→` | Tua lùi / tiến 5 giây |
| `[` / `]` | Xem chậm hơn / nhanh hơn |
| `Ctrl + Z` / `Ctrl + Y` | Hoàn tác / làm lại |
| `Ctrl + S` / `Ctrl + O` | Lưu / mở dự án |
| `Ctrl + lăn chuột` | Thu phóng timeline |
| `I` / `O` | Đặt điểm đầu / điểm cuối (trang Cắt video, Tạo GIF) |
| `,` / `.` | Lùi / tới 1 khung hình (trang Cắt video, Tạo GIF) |
| `B` | Che hình: ẩn hình, tạm dừng, tắt tiếng ngay; bấm lại để hiện. Video xuất ra không bị ảnh hưởng |

---

## 📄 Bản quyền & Tác giả

Phát triển bởi **Vũ Phúc** ([@VuHPhuc](https://github.com/VuHPhuc)).  
Mã nguồn phát hành dưới giấy phép mã nguồn mở [MIT License](LICENSE).  
Các font trong `public/fonts` theo giấy phép SIL Open Font License 1.1 (nguồn và chỗ đã chỉnh: [README.txt](public/fonts/README.txt)).

