# HEC-ResSim Web Runner

จำลองการบริหารอ่างเก็บน้ำแบบ HEC-ResSim ในเบราว์เซอร์ หน้าตาชุดเดียวกับ HEC-HMS และ HEC-RAS Web Runner
**เป็นตัวคำนวณที่เขียนขึ้นใหม่ ไม่ใช่ HEC-ResSim** ควรตรวจกับ HEC-ResSim ก่อนใช้ตัดสินใจจริง

## เปิดใช้

เปิดออนไลน์ที่ https://getta16.github.io/hec-ressim-web-runner/ หรือดับเบิลคลิก `index.html` หรือรัน `npm run serve` แล้วเปิด http://localhost:8643

- **ยังไม่มีโปรเจกต์**: เลือกตัวอย่าง หรือ “+ สร้างโมเดลใหม่” แล้วแก้แผนผัง ตารางอ่าง ทางระบาย zone และ rule บนหน้าเว็บ
- **มีข้อมูลน้ำเข้า**: อัปโหลด `.csv` (คอลัมน์แรกเป็นเวลา ใช้ พ.ศ. ได้) หรือ `.dss` แล้วจับคู่ในตารางน้ำเข้า
- **มีโปรเจกต์ HEC-ResSim**: อัปโหลดทั้งโฟลเดอร์ watershed ส่วนที่ไม่รองรับจะแจ้งเป็นรายการ
- **เก็บงาน**: ดาวน์โหลด `.json` และ `_series.csv` จาก “ไฟล์ของโปรเจกต์” แล้วอัปโหลดทั้งคู่กลับมา หน้าเว็บไม่ได้บันทึกให้เอง

## ความตรงกับ HEC-ResSim

เทียบกับ `simulation.dss` ในตัวอย่างที่มากับ HEC-ResSim 4.1.2 (`node tools/compare.js <โฟลเดอร์ watershed>`)

| ตัวอย่าง | ระดับน้ำต่างสูงสุด | การระบาย |
|---|---|---|
| Bald Eagle, 3 alternative | 0.016 ft | NSE 0.9987–0.9999 แต่บางชั่วโมงต่างถึง 193 cfs |
| Hayes Basin, Reservoir A | 0.6–1.5 ft | NSE 0.983–0.991 บางช่วงต่างถึง 3,900 cfs |
| WQ Example | 0.5–0.8 ft | ใช้เทียบไม่ได้ เพราะ rule หลายข้อยังไม่รองรับ |

การควบคุมจุดท้ายน้ำทำแบบเดียวกับที่สังเกตจากผลของ HEC-ResSim ซึ่งอาจเกินเกณฑ์ได้บ้าง (กรณีทดสอบที่ใช้ Muskingum เกิน 4%) หน้าเว็บนับชั่วโมงที่ “เกินเกณฑ์” เมื่อเกินกว่า 1%

ยังไม่รองรับ: If-block, state variable, script, induced surcharge เต็มรูปแบบ, tandem/system balance, hydropower, ปั๊ม, Modified Puls / SSARR / Muskingum-Cunge, คุณภาพน้ำ

## ไฟล์

| ไฟล์ | หน้าที่ |
|---|---|
| `engine.js` | ตัวคำนวณ |
| `rsys.js`, `dss.js` | อ่านโปรเจกต์ HEC-ResSim และ HEC-DSS 6/7 |
| `app.js`, `i18n.js`, `ressim.css`, `app.css` | หน้าเว็บ ข้อความไทย/อังกฤษ และสไตล์ |
| `data/` | โปรเจกต์ตัวอย่าง: Bald Eagle มาจาก HEC ส่วน Seasonal และ Twin Dams เป็นข้อมูลสมมติ |
| `tools/` | `npm test`, `npm run samples`, `npm run serve`, `compare.js`, `import-ressim.js` |

เมื่อแก้ไฟล์ `.js` หรือ `.css` ให้เพิ่มเลข `?v=` ใน `index.html` ด้วย ผู้ใช้จะได้ไม่ติดไฟล์เก่าในแคช

## License

โค้ดใช้ [MIT License](LICENSE) © 2026 getta16
ไม่ครอบคลุมข้อมูลตัวอย่าง Bald Eagle (`data/baldeagle/` และส่วนเดียวกันใน `data/samples.js`) ซึ่งมาจากตัวอย่างที่แจกพร้อม HEC-ResSim ของ U.S. Army Corps of Engineers, Hydrologic Engineering Center
