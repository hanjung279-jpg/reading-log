# 독서 기록장 (Reading Log) · 안드로이드 앱

아이의 **영어책 · 한글책 · 집중듣기 · 흘려듣기** 기록을 날짜별로 남기고, 표지·단계·통계로 확인하는 안드로이드 앱입니다.
화면은 사용자가 만든 독서기록장 HTML(**바로촬영** 화면)을 그대로 앱에 넣었습니다.
책 뒤의 **ISBN 바코드를 카메라로 비추면** 바로 인식해 도서 정보를 검색합니다(v1.3.1).
📷 바코드를 누르면 **'촬영'을 따로 누르지 않아도 카메라가 바로 열립니다**.
v1.4.0에서 화면을 **하단 메뉴 하나로 통합**하고 단순하게 다시 그렸습니다(기록·책장·백업은 그대로).

앱 화면은 `app/src/main/assets/` 안의 웹 자산(HTML/CSS/JS)이고,
안드로이드의 `WebViewAssetLoader`가 **`https://appassets.androidplatform.net/assets/`** 주소로 제공합니다.
덕분에 일반 HTTPS 사이트처럼 `localStorage`·IndexedDB, 후면 카메라(`getUserMedia`), 진동, 도서 API 호출이 동작합니다.

---

## 1. 메뉴 구조 (v1.4.0 · 메뉴 하나로 통합)

화면마다 겹쳐 있던 안내 막대를 걷어 내고, **아래쪽 메뉴 5개**만 남겼습니다.

```
[ 홈 ]  [ 매일 ]  [ 등록 ]  [ 책장 ]  [ 마이 ]
                           └ 읽을 책 · 읽은 책      └ 독서 통계 · 마이·백업
```

- **상단 아이콘 줄(🇺🇸 🇰🇷 🎧 ▶️ 📊)은 없앴습니다.** 같은 분류는 매일·등록 화면의 **분류 알약**으로만 고릅니다.
- **'오늘 아직 백업하지 않았어요' 노란 띠는 없앴습니다.** 마이 메뉴에 **작은 점**으로만 알려 주고,
  백업·복원은 **마이 › 백업 카드 한 곳**에 있습니다.
- 한 화면에 있던 **같은 버튼의 반복**(찍기·갤러리 4번, 복사·지우기·검색·바코드·직접 등록)을 정리했습니다.
  - 매일: **분류 알약 하나를 고르면 그 분류의 입력 카드 하나**가 나옵니다(시간 −/+, 사진, 책 목록).
  - 등록: **검색 입력 + 📷 + 검색**이 한 줄, `직접 등록`은 옆 버튼 하나.
  - 읽을 책·읽은 책: **책장 화면 안의 `읽을 책 / 읽은 책`** 세그먼트로 오갑니다.
  - 마이: **독서 통계 / 마이·백업** 두 개로만 나뉘고, 그 아래 설정은 접었다 펼 수 있습니다.
- **홈의 4칸 요약(영어도서·한글도서·집중듣기·흘려듣기)을 누르면 그 날 그 분류 입력 화면**으로 바로 갑니다.
- 색은 **바탕 #F7F8FA · 카드 #FFFFFF · 1px #ECEEF2 테두리 · 16px 둥근 모서리**,
  포인트는 **앰버(주요 동작) + 인디고(선택 표시)** 두 가지만 씁니다.

## 2. 화면

| 화면 | 내용 |
| --- | --- |
| **홈** | 월 달력(기록한 날 앰버 점 · 오늘 · 고른 날) + 고른 날의 **4칸 요약**(영어도서·한글도서·집중듣기·흘려듣기) + 표지 보기/목록 + 공부 기록 |
| **매일** | 날짜 이동, **분류 알약**(영어책·한글책·집중듣기·흘려듣기), 시간 −/+, 찍기·갤러리 한 벌, 그날 책 불러오기, 분류별 사진, 공부 기록 |
| **등록** | 제목·ISBN 검색(구글 북스·Open Library·국립중앙도서관), 📷 바코드, 직접 등록, 단계·AR 추천 / **분류별 기록** 탭 |
| **책장** | `읽을 책`(영어·한글 책장, 표지 자동 찾기, 엑셀, 읽음 체크) · `읽은 책`(분류 필터, 정렬, 목록/표지 보기, 검색, 인쇄) |
| **마이** | `독서 통계`(주간·월간·연간, JK·J/AR 표, 학년 비교) · `마이·백업`(프로필, 백업·복원, 사용자, 이름·학년, 엑셀 가져오기, 화면·글씨, 분류 아이콘, 매일 공부 메뉴, 하단 메뉴) |

## 3. ISBN 바코드 인식 (v1.3.1 · 책장·읽은 책·등록 공통)

바코드 인식은 **한 곳(`js/scanner.js` · `BookScanner`)** 에서 만들고, **책장 · 읽은 책 · 책 등록**
세 화면이 같은 인식기를 씁니다. 세 화면 모두 **📷 바코드 버튼 하나**이고,
책 등록의 **ISBN 칸에도 📷 ISBN 바코드 버튼**이 있습니다.

### 📷 바코드를 누르면 카메라가 바로 열립니다

`BookScanner.open({mode:'auto'})` 가 **버튼을 누른 그 클릭 안에서(await·setTimeout 없이)** 카메라를 엽니다.

| 연 경우 | 여는 카메라 |
| --- | --- |
| **앱**(`https://appassets.androidplatform.net`) · **HTTPS 웹** | 화면 속 **후면 카메라**(html5-qrcode) — 별도 화면 전환 없이 앱 안에서 인식 |
| **파일로 연 경우**(`file://` · `content://` · `about:` 등) | 폰의 **기본 카메라**(`<input type="file" capture="environment">`) — 찍은 사진을 바로 인식 |

브라우저는 기본 카메라를 **손가락으로 누른 직후(사용자 동작)에만** 열어 주기 때문에,
파일로 연 경우에는 스캐너 화면을 띄우는 것과 **같은 동작 안에서** `capture input` 을 클릭합니다.
그래서 '촬영' 버튼을 한 번 더 누를 필요가 없습니다.

- 화면 속 카메라를 **열지 못하면**(권한 거부·구형 웹뷰·카메라 없음) 3번 시도 뒤
  **기본 카메라로 자동 전환**하고, 그 사실을 안내 문구로 보여 줍니다.
- 카메라를 취소해도 스캐너 화면에 **📷 다시 촬영 · 🖼 앨범에서 선택 · ⌨ 직접 입력** 이 남아 있습니다.
- 주소 종류(`https:`/`http:` 만 화면 속 카메라)를 직접 보는 이유: 파일로 열면
  `isSecureContext` 가 `true` 로 보이는 브라우저도 있어서, 그대로 두면 실패를 기다리다가
  '누른 직후'라는 카메라 열기 기회를 놓치게 됩니다.

### 인식 방식

- **실시간 카메라 — html5-qrcode 2.3.8** (앱에 포함, `vendor/html5-qrcode.min.js`)
  - 후면 카메라 `{facingMode:'environment'}`, EAN-13, `fps: 10`.
  - 인식 상자는 화면의 약 **80% × 30%** 로 가로로 넓게 잡아 책 뒤 바코드에 맞춥니다.
  - **초점은 `start()` 제약에 넣지 않습니다.** 스트림이 열린 뒤
    `getCapabilities().focusMode` 에 `continuous` 가 있을 때만 `applyConstraints` 로 겁니다
    (안드로이드 웹뷰에서 `OverconstrainedError` 로 카메라가 안 열리던 문제 회피).
  - 카메라 제약이 기기에서 거부되면 `{facingMode:{ideal:…}}` → 해상도 지정 순서로 다시 시도합니다.
  - 플래시(토치)는 `getCapabilities().torch` 가 있을 때만 버튼을 보여 줍니다.
  - 바코드를 읽으면 **한 번만** 처리합니다(중복 잠금 + 2초 디바운스) → `navigator.vibrate(100)`
    → **카메라 자동 종료·화면 닫기** → 바로 책 정보 검색/목록 이동.
  - 카메라가 안 되면 오류 이름을 보여 주고 **기본 카메라(사진 인식)·앨범·ISBN 직접 입력**으로 넘어갑니다.
- **사진 인식 — ZXing-WASM 3.1.9** (앱에 포함, `vendor/zxing-reader.iife.js` + `vendor/zxing_reader.wasm`)
  - `zxing_reader.wasm` 을 **로컬 파일**에서 읽습니다(`prepareZXingModule` + `locateFile`, 외부 CDN 없음).
  - 사진을 **3구역(위 0~45% · 가운데 27.5~72.5% · 아래 55~100%)** 으로 나눠,
    구역마다 **폭 1,500px** 로 늘려(`imageSmoothingQuality:'high'`) 차례로 읽습니다.
  - ZXing 옵션 `tryHarder · tryRotate · tryInvert` 를 모두 켜서 기울거나 어두운 사진도 읽습니다.
  - 세 구역에서 모두 놓친 경우에만, 사진 전체를 **원본 해상도(폭 2,000px 이하)** 로 한 번 더 읽습니다.
- **ISBN 규칙**: **978·979** 로 시작하는 13자리 + **EAN-13 검증 숫자**만 통과.
  **ISBN-10** 으로 읽히면 `978` + 9자리 + 다시 계산한 검증 숫자로 **ISBN-13 으로 바꿔** 돌려줍니다.
- **읽은 뒤 흐름**
  - 책장: 그 책이 책장에 있으면 **해당 책장(영어/한글)으로 이동해 그 책만 보여 주고**,
    없으면 책 정보를 검색해 결과에서 골라 **책장에 등록**합니다.
  - 읽은 책: 목록에 있으면 **그 책으로 목록을 걸러 주고**, 없으면 검색 결과에서 골라 등록합니다.
  - 책 등록: 검색창에서 바로 책 정보를 찾고, ISBN 칸에 넣으면 등록 정보의 ISBN 이 바뀝니다.

## 4. 백업 · 가져오기

- **백업 저장 / 가져오기**: 마이 → 저장·백업. JSON 파일은 `다운로드/ReadingLog/` 폴더에 저장됩니다
  (Android 10 미만은 `Android/data/com.readinglog.app/files/Download/ReadingLog`).
- **가져오기는 두 형식을 모두 읽습니다**
  - 이 앱(독서기록장 HTML)의 백업: `books` · `days` · `shelf`
  - 이전 APK(reading-log 1.0.0)의 백업: `data.records`
  같은 분류·날짜의 ISBN(없으면 제목·저자)이 같은 기록은 합치고, 다른 날짜의 재독은 따로 남깁니다.
- 이전 APK로 기기에 입력해 둔 기록은 **첫 실행 때 자동으로 새 형식으로 옮겨집니다**(`js/migrate.js`).
- **엑셀·CSV 가져오기**: SheetJS가 앱에 포함되어 있어 인터넷 없이도 .xlsx/.xls/.csv를 읽습니다.
  제목 열을 자동으로 찾고, 열 이름이 다르면 열을 직접 연결하는 화면이 뜹니다.
- **파일 선택**: `.json`·`.xlsx`·`.csv`를 고를 때는 파일 선택기를 `*/*`로 열어,
  안드로이드가 `.json`을 회색으로 막거나 목록에서 감추는 문제를 피합니다.
  문서 선택기(문서 앱)를 먼저 보여 주고, 첫 항목으로 **모든 파일(GET_CONTENT)** 선택도 함께 열어
  삼성 **내 파일**에만 있는 파일을 고를 수 있게 했습니다.
- **공유·열기로 가져오기 (v1.2.0)**: 삼성 **내 파일**에서 `독서기록_백업_….json`을 길게 눌러
  **공유 → 독서 기록장**, 또는 파일을 눌러 **다른 앱으로 열기 → 독서 기록장**을 고르면 앱이 열리며
  바로 가져오기를 묻습니다. 파일 선택창(문서 선택기)에 그 파일이 보이지 않아도 됩니다.
  - 가져오기 전에 지금 기록을 `독서기록_합치기전_날짜.json`으로 한 번 더 저장합니다(파일 선택 가져오기와 동일).
  - 앱이 이미 켜져 있어도(`singleTop`) 새로 들어온 공유를 받아 처리합니다.

## 5. 빌드 방법

### 방법 A. Android Studio
1. **Android Studio**에서 이 폴더를 엽니다.
2. Gradle 동기화가 끝나면 **Build → Build App Bundle(s) / APK(s) → Build APK(s)**.
3. 결과: `app/build/outputs/apk/debug/app-debug.apk`

> 필요 환경: JDK 17, Android SDK Platform 34, Build-Tools 34

### 방법 B. GitHub Actions (안드로이드 스튜디오 없이)
1. 저장소 **Actions** 탭 → **Build debug APK** → **Run workflow** (또는 main에 push).
2. 1~2분 뒤 실행 결과 아래 **Artifacts** 에서 `reading-log-debug-apk.zip` 다운로드 → 압축을 풀면 `app-debug.apk`.

### 방법 C. 명령줄
```bash
./gradlew assembleDebug
# 결과: app/build/outputs/apk/debug/app-debug.apk
```

### 방법 D. HTML 한 파일로 만들기 (v1.4.0)
앱과 똑같은 화면을 **파일 하나(.html)** 로 묶습니다. CSS·JS 는 물론
**ZXing-WASM(wasm) 까지 base64 로 안에 들어가** 인터넷이나 같은 폴더의 다른 파일 없이 열립니다.
```bash
python3 tools/build-standalone.py --out 독서기록장_바코드완성.html
```
- 사진 바코드 인식·ISBN 직접 입력은 파일을 직접 열어도(`file://`) 동작합니다.
- **실시간 카메라는 브라우저 보안 규칙 때문에 HTTPS 주소(또는 localhost)에서만** 열립니다.
  파일을 직접 연 경우 📷 를 누르면 **폰의 기본 카메라가 바로 열리고**, 찍은 사진으로 바코드를 읽습니다
  ('촬영' 버튼을 따로 누르지 않습니다, v1.3.1).

---

## 6. 휴대폰에 설치하기
1. `app-debug.apk`를 카카오톡·메일·USB 등으로 휴대폰에 옮깁니다.
2. 파일을 열면 “출처를 알 수 없는 앱 설치” 안내가 나옵니다 → **설정 → 허용** 후 설치.
3. 처음 바코드 버튼을 누르면 **카메라** 권한을 요청합니다. 허용해야 카메라가 열립니다.
   (거부해도 기록 작성·통계·달력 등 나머지 기능은 모두 사용할 수 있습니다.)

---

## 7. 데이터 저장 위치와 주의사항
- 모든 기록은 **기기(앱) 내부**에만 저장됩니다. 서버로 보내지 않습니다.
- 책장처럼 큰 목록은 IndexedDB(`reading-large-bookshelves-v1`)에 저장합니다.
- **10MB가 넘는 백업도 저장됩니다 (v1.2.0)**: WebView의 localStorage는 한 사이트에 5~10MB까지만
  들어가서 10MB 백업을 합치면 `QuotaExceededError`로 실패했습니다. 이제 500,000자가 넘는 값은
  앱 내부 파일(`filesDir/store_*.json`, `js/native-store.js` + `AndroidBridge.readStore/writeStore`)에
  원자적으로(임시 파일 → 이름 바꾸기) 저장하고, localStorage에는 작은 값만 남깁니다.
- 앱을 삭제하거나 “데이터 삭제”를 하면 기록도 함께 사라집니다. **JSON 백업**을 주기적으로 받아 두세요.
- 사진을 많이 넣으면 저장 공간이 부족해질 수 있습니다. 저장에 실패하면 화면에 알려 줍니다.

---

## 8. 프로젝트 구조
```
reading-log-android/
├── settings.gradle.kts / build.gradle.kts / gradle.properties
├── gradlew, gradlew.bat, gradle/wrapper/
├── .github/workflows/build-apk.yml                # GitHub Actions APK 빌드
├── app/
│   ├── build.gradle.kts                           # compileSdk 34 · minSdk 24 · targetSdk 34
│   └── src/main/
│       ├── AndroidManifest.xml
│       ├── java/com/readinglog/app/MainActivity.kt # WebView + 자산 로더 + 카메라/파일/다이얼로그/백업 브리지
│       ├── res/…
│       └── assets/
│           ├── index.html                          # 화면 뼈대
│           ├── css/app.css                         # 화면 스타일 + 카메라 스캐너 스타일
│           ├── images/                             # 상단 메뉴 아이콘 5종
│           ├── js/compat.js                        # 구형 WebView 보완
│           ├── js/native-store.js                  # localStorage 할당량 대신 앱 내부 파일 저장 (v1.2.0)
│           ├── js/migrate.js                       # 이전 APK 기록 자동 이전
│           ├── js/app.js                           # 화면·기록·통계·백업 (사용자 HTML의 앱 코드)
│           ├── js/scanner.js                       # ISBN 인식 통합(📷 자동 카메라 + 사진 ZXing-WASM) (v1.3.1)
│           ├── js/android.js                       # 외부 링크·뒤로가기 등 앱 보정
│           └── vendor/                             # html5-qrcode.min.js(2.3.8), zxing-reader.iife.js,
│                                                   # zxing_reader.wasm, xlsx.full.min.js(SheetJS)
├── tools/build-standalone.py                       # 앱 자산을 HTML 한 파일로 묶기 (v1.3.1)
```

---

## 9. 권한

| 권한 | 사용 목적 |
| --- | --- |
| `INTERNET` | 도서 검색 API, 표지 이미지 |
| `CAMERA` | ISBN 바코드 카메라 인식, 사진 촬영 |
| `VIBRATE` | 바코드 인식 성공 진동 |
| `READ_MEDIA_IMAGES` / `READ_EXTERNAL_STORAGE`(API 32 이하) | 갤러리에서 사진 선택 |
| `RECORD_AUDIO` | 선언만 되어 있고 현재 화면에서는 쓰지 않음 |

카메라 권한은 사용자가 바코드·사진 기능을 열 때 요청합니다.

---

## 10. 문제 해결

| 증상 | 확인할 점 |
| --- | --- |
| 카메라가 안 열림 | 설정 → 앱 → 독서 기록장 → 권한 → 카메라 허용. 화면에 표시되는 괄호 안 오류 이름(예: NotAllowedError)을 확인 |
| 플래시 버튼이 안 됨 | 토치를 지원하지 않는 기기입니다(안내 표시). 사진 인식 또는 직접 입력 사용 |
| 백업 JSON을 고를 수 없음 | 파일 선택기에서 “내 파일 → 다운로드 → ReadingLog”. 최근 항목에 안 보이면 폴더에서 직접 고르세요. 그래도 안 보이면 **내 파일에서 파일을 길게 눌러 공유 → 독서 기록장**으로 가져오세요 |
| 공유로 열었는데 “가져오기를 완료하지 못했습니다” | 독서 기록장 JSON 백업이 아닌 파일이거나, 다른 사용자 기록과 형식이 다릅니다. 마이 → 저장·백업에서 받은 파일인지 확인하세요 |
| 10MB 넘는 백업을 가져오니 저장 공간 부족 | v1.2.0부터 앱 내부 파일 저장소를 씁니다. 1.1.1 이하에서는 실패합니다 |
| 도서 검색 결과가 없음 | 인터넷 연결, ISBN 13자리(978·979) 확인. 한글 검색 정확도는 마이 → 도서 검색 키(국립중앙도서관) 등록 시 좋아집니다 |
| 앱을 지웠더니 기록이 사라짐 | localStorage·IndexedDB는 앱과 함께 삭제됩니다. 백업 후 삭제하세요 |
| HTML 파일을 직접 열었더니 카메라가 안 됨 | 브라우저가 `file://` 에서 카메라를 막습니다. 📷 를 누르면 사진 촬영으로 넘어가니 그대로 찍으면 인식됩니다. 실시간으로 쓰려면 HTTPS 주소로 올려서 여세요 |
| 사진으로 바코드가 안 읽힘 | 바코드가 사진에서 크게 보이도록 가까이 찍으세요. 3구역(위·가운데·아래)을 1,500px 로 늘려 읽지만, 흐리거나 잘린 사진은 읽지 못할 수 있습니다. ISBN 을 직접 입력해도 됩니다 |
| 빌드 시 `SDK location not found` | Android Studio에서 열면 자동 해결. 명령줄이라면 `local.properties`에 `sdk.dir=...` 추가 |

---

## 11. 사용한 라이브러리 / 라이선스
- [SheetJS Community Edition](https://sheetjs.com) 0.20.3 (Apache-2.0) — 엑셀·CSV 읽기/쓰기, 앱에 포함
- [html5-qrcode](https://github.com/mebjas/html5-qrcode) 2.3.8 (Apache-2.0) — 실시간 카메라 EAN-13, 앱에 포함
- [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) 3.1.9 / ZXing C++ (Apache-2.0) — 사진 바코드 해석(WASM), 앱에 포함
- AndroidX (appcompat, core-ktx, activity-ktx, webkit) — Apache-2.0
- 글꼴은 기기 기본 한글 글꼴을 사용합니다.

빌드 정보: Gradle 8.7 · Android Gradle Plugin 8.5.2 · Kotlin 2.0.0 · JDK 17 · compileSdk/targetSdk 34 · minSdk 24 · **앱 버전 1.4.0 (versionCode 7)**
