# 독서 기록장 (Reading Log) · 안드로이드 앱

아이의 **영어책 · 한글책 · 집중듣기 · 흘려듣기** 기록을 날짜별로 남기고, 표지·단계·통계로 확인하는 안드로이드 앱입니다.
화면은 사용자가 만든 독서기록장 HTML(공통메뉴 · 사진이모티콘)을 그대로 앱에 넣었습니다.
책 뒤의 **ISBN 바코드를 카메라로 비추면** 바로 인식해 도서 정보를 검색합니다.

앱 화면은 `app/src/main/assets/` 안의 웹 자산(HTML/CSS/JS)이고,
안드로이드의 `WebViewAssetLoader`가 **`https://appassets.androidplatform.net/assets/`** 주소로 제공합니다.
덕분에 일반 HTTPS 사이트처럼 `localStorage`·IndexedDB, 후면 카메라(`getUserMedia`), 진동, 도서 API 호출이 동작합니다.

---

## 1. 화면

| 화면 | 내용 |
| --- | --- |
| **홈** | 월 달력(기록한 날 노란 동그라미) + 선택한 날의 분류별 요약, 표지 5개씩 보기/목록 보기, 공부 기록 |
| **책 등록** | 제목·ISBN 검색(구글 북스·Open Library·국립중앙도서관), 카메라 바코드, 표지 사진, 단계·AR 추천 |
| **매일** | 날짜별 분류 기록, 시간 입력, 그날 읽은 책 표지, 분류별 사진 기록, 공부 기록 |
| **읽은 책** | 전체/분류 필터, J단계 필터, 정렬·페이지, 검색(바코드 사진 포함), 수정·삭제, 선택 인쇄, 책장으로 보내기 |
| **책장** | 앞으로 읽을 책장(영어/한글), 표지 자동 찾기, 엑셀 가져오기·내보내기, 중복 정리 |
| **독서통계** | 주간·월간·연간, 일평균 시간·권수, 막대 그래프, 한글 JK단계·영어 J/AR별 표, 책 종류별 분포, 학년 비교 |
| **마이** | 사용자(아이) 추가·전환, 이름·학년, 저장·백업, 엑셀·CSV 가져오기, 하단 메뉴, 글씨체·크기·배경색, 메뉴 사진 |

## 2. ISBN 바코드 인식

- **실시간 카메라**: WebView에서 `navigator.mediaDevices.getUserMedia`로 후면 카메라를 직접 열고,
  화면 가운데 띠를 150ms 간격으로 읽습니다. 해석은 기기에 `BarcodeDetector`가 있으면 그것을,
  없으면 앱에 포함된 **ZXing**(EAN-13)을 씁니다.
  - 연속 자동 초점은 `getCapabilities().focusMode`에 `continuous`가 있을 때만 적용합니다
    (지원하지 않는 기기에서 `OverconstrainedError`로 카메라가 열리지 않던 문제를 피합니다).
  - 카메라가 열리지 않으면 기기에서 실제로 난 오류 이름을 화면에 작게 보여 주고,
    **사진으로 인식** 또는 **ISBN 직접 입력**으로 넘어갈 수 있습니다.
  - 플래시(토치) 지원 여부를 확인해 지원 기기에서만 켭니다. 전면/후면 전환 버튼이 있습니다.
- **사진 인식**: 찍거나 고른 사진을 4방향으로 돌려 ZXing으로 읽습니다(바코드가 작아도 인식).
- ISBN 978·979 접두사 + 체크섬 검증, ISBN-10 → ISBN-13 변환, 성공 시 진동.

## 3. 백업 · 가져오기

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

## 4. 빌드 방법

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

---

## 5. 휴대폰에 설치하기
1. `app-debug.apk`를 카카오톡·메일·USB 등으로 휴대폰에 옮깁니다.
2. 파일을 열면 “출처를 알 수 없는 앱 설치” 안내가 나옵니다 → **설정 → 허용** 후 설치.
3. 처음 바코드 버튼을 누르면 **카메라** 권한을 요청합니다. 허용해야 카메라가 열립니다.
   (거부해도 기록 작성·통계·달력 등 나머지 기능은 모두 사용할 수 있습니다.)

---

## 6. 데이터 저장 위치와 주의사항
- 모든 기록은 **기기(앱) 내부**에만 저장됩니다. 서버로 보내지 않습니다.
- 책장처럼 큰 목록은 IndexedDB(`reading-large-bookshelves-v1`)에 저장합니다.
- **10MB가 넘는 백업도 저장됩니다 (v1.2.0)**: WebView의 localStorage는 한 사이트에 5~10MB까지만
  들어가서 10MB 백업을 합치면 `QuotaExceededError`로 실패했습니다. 이제 500,000자가 넘는 값은
  앱 내부 파일(`filesDir/store_*.json`, `js/native-store.js` + `AndroidBridge.readStore/writeStore`)에
  원자적으로(임시 파일 → 이름 바꾸기) 저장하고, localStorage에는 작은 값만 남깁니다.
- 앱을 삭제하거나 “데이터 삭제”를 하면 기록도 함께 사라집니다. **JSON 백업**을 주기적으로 받아 두세요.
- 사진을 많이 넣으면 저장 공간이 부족해질 수 있습니다. 저장에 실패하면 화면에 알려 줍니다.

---

## 7. 프로젝트 구조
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
│           ├── js/scanner.js                       # ISBN 카메라 스캐너
│           ├── js/android.js                       # 외부 링크·뒤로가기 등 앱 보정
│           └── vendor/                             # xlsx.full.min.js(SheetJS), zxing.min.js
```

---

## 8. 권한

| 권한 | 사용 목적 |
| --- | --- |
| `INTERNET` | 도서 검색 API, 표지 이미지 |
| `CAMERA` | ISBN 바코드 카메라 인식, 사진 촬영 |
| `VIBRATE` | 바코드 인식 성공 진동 |
| `READ_MEDIA_IMAGES` / `READ_EXTERNAL_STORAGE`(API 32 이하) | 갤러리에서 사진 선택 |
| `RECORD_AUDIO` | 선언만 되어 있고 현재 화면에서는 쓰지 않음 |

카메라 권한은 사용자가 바코드·사진 기능을 열 때 요청합니다.

---

## 9. 문제 해결

| 증상 | 확인할 점 |
| --- | --- |
| 카메라가 안 열림 | 설정 → 앱 → 독서 기록장 → 권한 → 카메라 허용. 화면에 표시되는 괄호 안 오류 이름(예: NotAllowedError)을 확인 |
| 플래시 버튼이 안 됨 | 토치를 지원하지 않는 기기입니다(안내 표시). 사진 인식 또는 직접 입력 사용 |
| 백업 JSON을 고를 수 없음 | 파일 선택기에서 “내 파일 → 다운로드 → ReadingLog”. 최근 항목에 안 보이면 폴더에서 직접 고르세요. 그래도 안 보이면 **내 파일에서 파일을 길게 눌러 공유 → 독서 기록장**으로 가져오세요 |
| 공유로 열었는데 “가져오기를 완료하지 못했습니다” | 독서 기록장 JSON 백업이 아닌 파일이거나, 다른 사용자 기록과 형식이 다릅니다. 마이 → 저장·백업에서 받은 파일인지 확인하세요 |
| 10MB 넘는 백업을 가져오니 저장 공간 부족 | v1.2.0부터 앱 내부 파일 저장소를 씁니다. 1.1.1 이하에서는 실패합니다 |
| 도서 검색 결과가 없음 | 인터넷 연결, ISBN 13자리(978·979) 확인. 한글 검색 정확도는 마이 → 도서 검색 키(국립중앙도서관) 등록 시 좋아집니다 |
| 앱을 지웠더니 기록이 사라짐 | localStorage·IndexedDB는 앱과 함께 삭제됩니다. 백업 후 삭제하세요 |
| 빌드 시 `SDK location not found` | Android Studio에서 열면 자동 해결. 명령줄이라면 `local.properties`에 `sdk.dir=...` 추가 |

---

## 10. 사용한 라이브러리 / 라이선스
- [SheetJS Community Edition](https://sheetjs.com) 0.20.3 (Apache-2.0) — 엑셀·CSV 읽기/쓰기, 앱에 포함
- [ZXing ("zxing-js/library")](https://github.com/zxing-js/library) (Apache-2.0) — 바코드 해석, 앱에 포함
- AndroidX (appcompat, core-ktx, activity-ktx, webkit) — Apache-2.0
- 글꼴은 기기 기본 한글 글꼴을 사용합니다.

빌드 정보: Gradle 8.7 · Android Gradle Plugin 8.5.2 · Kotlin 2.0.0 · JDK 17 · compileSdk/targetSdk 34 · minSdk 24 · **앱 버전 1.2.0 (versionCode 4)**
