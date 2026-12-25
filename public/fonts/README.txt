Font đi kèm KathSub, dùng cho giao diện, bản xem trước và chữ in vào video.

Nguồn: bản TTF tĩnh chính thức của Google Fonts (https://fonts.google.com).
Giấy phép: SIL Open Font License 1.1, bản quyền của từng họ nằm trong <Họ>-OFL.txt.

Chỗ đã chỉnh (scripts/prepare-fonts.mjs): chỉ hai số usWinAscent / usWinDescent trong bảng OS/2 được đặt
bằng ascender / descender của bảng hhea, để chữ trong video xuất ra cùng cỡ với bản xem trước.
Nét chữ, tên font và bản quyền giữ nguyên.

BeVietnamPro     Version 1.002  usWin = hhea = 1.265 em
Montserrat       Version 9.000  usWin = hhea = 1.219 em
Oswald           Version 4.103  usWin = hhea = 1.482 em
PlayfairDisplay  Version 1.203  giữ nguyên từng byte (Reserved Font Name), usWin = 1.410 em
Roboto           Version 3.015  usWin = hhea = 1.172 em
