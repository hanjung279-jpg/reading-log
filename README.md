# 독서 기록장 (Reading Log) · 안드로이드 앱

아이의 **영어도서 · 한글도서 · 영어듣기 · 영어 흘려듣기** 기록을 날짜별로 남기고,
통계·달력·일기로 확인하는 안드로이드 앱입니다.
카메라로 책의 **ISBN 바코드를 스캔**하면 도서 정보를 자동으로 채워 줍니다.

앱 화면은 `app/src/main/assets/` 안의 웹 자산(HTML/CSS/JS)으로 만들고,
안드로이드의 `WebViewAssetLoader`가 이를 **`https://appassets.androidplatform.net/assets/`** 주소로 제공합니다.
덕분에 일반 HTTPS 사이트와 똑같이 `localStorage`, 후면 카메라(`getUserMedia`), 녹음(`MediaRecorder`),
진동, 외부 도서 API 호출이 모두 동작합니다.

---

## 1. 주요 기능

| 화면 | 내용 |
| --- | --- |
| **홈** | `OO의 독서 기록` 제목, 나무늘보 마스코트, 4개 분류 카드(영어도서·한글도서·영어듣기·영어 흘려듣기) + 직접 추가한 분류, 달력·일기·바코드 바로가기, 최근 기록 |
| **도서 검색** | 제목·저자·ISBN 검색, ISBN 바코드 스캔, 전체/영어도서/한글도서 필터 |
| **기록 추가** | 도서 선택, 읽은 날짜, 읽은 분량(전체/일부), 읽은 시간(± 버튼), 일기 메모, 사진 첨부, 음성 메모, 잠수네 JK / 영어 J 단계 추천 |
| **통계** | 주간·월간·연간 탭, 기간 이동, 총 권수, 일평균 독서 시간·독서량, 일별 막대 그래프, 분류별 권수, 지난 기간 대비 증감 |
| **달력** | 월 단위 달력에 기록이 있는 날을 초록 원으로 표시, 날짜를 누르면 그날 기록 표시 |
| **기록 전체** | 날짜별 그룹(최신순), 분류 필터, 항목을 누르면 상세·수정·삭제 |
| **일기·메모** | 날짜별 메모를 종이 질감 카드로 표시 |
| **마이** | 프로필 추가·전환·이름 변경, 국립중앙도서관 인증키 저장·연결 확인·삭제, JSON 백업 내보내기/가져오기, CSV 가져오기, 분류 추가, 단계 분류 기준 안내 |

### 도서 정보 자동 채우기 순서
1. **국립중앙도서관 ISBN 서지정보** (`https://www.nl.go.kr/seoji/SearchApi.do`, 인증키 필요) — 한글 검색어일 때 우선
2. **구글 북스 API** (키 없이 호출)
3. **Open Library** (키 없이 호출, 쪽수 보충용)

쪽수가 0이면 ISBN으로 구글 북스 `pageCount` → Open Library `number_of_pages` 순서로 보충합니다.
표지·저자·출판사·ISBN은 **비어 있는 값만** 채우고 기존 값을 덮어쓰지 않습니다.
모든 요청은 `AbortController`로 10초 제한이 걸려 있고, CORS가 막히면 안드로이드 네이티브 브리지(`AndroidBridge.httpGet`)로 자동 재시도합니다.

### ISBN 바코드 인식
- **실시간**: `html5-qrcode` — 후면 카메라, 연속 자동 초점(지원 기기), 플래시 토글(지원 기기), EAN-13 가로형 스캔 영역, 10fps
- **사진 보조 인식**: `ZXing-WASM` — 사진을 3개 영역으로 나누고 가로 1,500px로 확대·재표본화한 뒤 `tryHarder` / `tryRotate` / `tryInvert` 옵션으로 검사
- ISBN 978·979 접두사 + 체크섬 검증, ISBN-10 → ISBN-13 자동 변환, 인식 성공 시 진동·중복 방지·카메라 자동 종료, 인식된 ISBN으로 도서 정보 자동 검색
- 라이브러리와 WASM 파일은 `assets/vendor/`에 **앱 내부에 포함**되어 있어 외부 CDN 없이 동작합니다.

### 단계 추천 규칙
- **한글책(잠수네 JK1~JK10)**: ① 제목 키워드 → ② 쪽수 구간(20·44·72·120·160·220·300·360·450쪽) → ③ 제목만 있으면 JK3 → ④ 둘 다 없으면 추천하지 않음
- **영어책(J1~J10)**: ① 제목 키워드 → ② AR 지수 구간 → ③ 쪽수 구간 → ④ 제목만 있으면 J3
- 화면에는 `✨ 추천 단계: JK3 (분량(60쪽) 기준 본격 그림책 추천)` 형태로 근거와 함께 표시되고, **[적용]** 버튼 한 번으로 반영됩니다. 직접 선택으로 언제든 바꿀 수 있습니다.

---

## 2. 빌드 방법

### 방법 A. Android Studio (권장)
1. **Android Studio** (Ladybug 이상) 실행 → `Open` → 이 `reading-log-android` 폴더 선택
2. 처음 열면 Gradle 동기화가 자동으로 진행됩니다 (인터넷 필요, 5~10분)
3. 상단 메뉴 **Build → Build App Bundle(s) / APK(s) → Build APK(s)**
4. 완성된 파일: `app/build/outputs/apk/debug/app-debug.apk`
   - 메뉴의 **Run ▶** 으로 USB 연결된 휴대폰에 바로 설치할 수도 있습니다.

> 필요 환경: JDK 17 (Android Studio에 포함), Android SDK Platform 34, Build-Tools 34

### 방법 B. GitHub Actions (안드로이드 스튜디오 없이)
1. GitHub에 새 저장소를 만들고 이 프로젝트를 그대로 올립니다 (`.github/workflows/build-apk.yml` 포함).
2. 저장소 **Actions** 탭 → **Build debug APK** → **Run workflow**
3. 2~4분 뒤 실행 결과 페이지 아래 **Artifacts** 에서 `reading-log-debug-apk.zip` 다운로드 → 압축을 풀면 `app-debug.apk`

> 워크플로는 `./gradlew assembleDebug` 로 빌드하며, 서명되지 않은 **debug APK**를 만듭니다.
> 개인 휴대폰 설치용으로는 debug APK로 충분합니다. 플레이스토어 배포용은 별도 서명(release keystore)이 필요합니다.

### 방법 C. 명령줄
```bash
cd reading-log-android
./gradlew assembleDebug
# 결과: app/build/outputs/apk/debug/app-debug.apk
```

---

## 3. 휴대폰에 설치하기
1. 위에서 만든 `app-debug.apk`를 카카오톡·메일·USB 등으로 휴대폰에 옮깁니다.
2. 파일을 열면 “출처를 알 수 없는 앱 설치” 안내가 나옵니다 → **설정 → 허용** 후 설치.
3. 처음 실행하면 **카메라**와 **마이크** 권한을 요청합니다. 바코드 스캔·음성 메모를 쓰려면 허용해 주세요.
   (거부해도 기록 작성·통계·달력 등 나머지 기능은 모두 사용할 수 있습니다.)

---

## 4. 사용 팁
- **프로필**: 마이 → 프로필 추가/전환. 아이별로 기록·메모·분류가 완전히 분리 저장됩니다.
- **국립중앙도서관 인증키**: [서지정보 유통지원시스템](https://www.nl.go.kr/seoji/)에서 발급 → 마이 → 인증키 입력 → **저장** → **연결 확인**.
  인증키가 없어도 구글 북스로 검색되지만, 한글 도서 검색 정확도는 인증키가 있을 때 훨씬 좋습니다.
- **백업**: 마이 → **JSON 내보내기**. 안드로이드에서는 `다운로드/ReadingLog/` 폴더에 파일이 저장됩니다.
  휴대폰을 바꾸기 전에 꼭 백업하고, 새 기기에서 **JSON 가져오기**로 복원하세요.
- **CSV 가져오기**: 엑셀에서 `날짜,분류,제목,저자,ISBN,시간,쪽수,메모` 순서로 저장한 CSV를 그대로 가져올 수 있습니다(한글 Excel의 EUC-KR 저장도 지원).
- **사진·녹음**: 사진은 자동으로 압축(최대 1280px, JPEG)되고 최대 3장까지, 녹음은 최대 60초까지 첨부됩니다.

---

## 5. 데이터 저장 위치와 주의사항
- 모든 기록은 **기기(앱) 내부의 localStorage**에만 저장됩니다. 서버로 전송되지 않습니다.
- 앱을 삭제하거나 “데이터 삭제”를 하면 기록도 함께 사라집니다. **JSON 백업**을 주기적으로 받아 두세요.
- 사진·음성 메모를 많이 넣으면 저장 공간(약 5~10MB)이 부족해질 수 있습니다.
  저장에 실패하면 토스트로 알려 주며, 이때는 사진을 줄이거나 백업 후 정리해 주세요.

---

## 6. 프로젝트 구조
```
reading-log-android/
├── settings.gradle.kts / build.gradle.kts / gradle.properties
├── gradlew, gradlew.bat, gradle/wrapper/          # Gradle 8.7 래퍼
├── .github/workflows/build-apk.yml                # GitHub Actions APK 빌드
├── app/
│   ├── build.gradle.kts                           # compileSdk 34 · minSdk 24 · targetSdk 34
│   └── src/main/
│       ├── AndroidManifest.xml
│       ├── java/com/readinglog/app/MainActivity.kt # WebView + 자산 로더 + 카메라/파일/백업 브리지
│       ├── res/values/{colors,strings,themes}.xml
│       ├── res/drawable/ic_launcher_*.xml          # 벡터 아이콘
│       ├── res/mipmap-*/ic_launcher*.png           # 런처 아이콘(48~192px)
│       ├── res/mipmap-anydpi-v26/ic_launcher*.xml  # 적응형 아이콘(API 26+)
│       ├── res/xml/{file_paths,backup_rules,data_extraction_rules}.xml
│       └── assets/
│           ├── index.html
│           ├── css/app.css
│           ├── js/core.js       # 날짜·ISBN·단계 추천·통계 (순수 함수)
│           ├── js/store.js      # localStorage 저장소·프로필·백업·CSV
│           ├── js/books.js      # 국립중앙도서관·구글 북스·Open Library
│           ├── js/scan.js       # html5-qrcode + ZXing-WASM 바코드 인식
│           ├── js/app.js        # 8개 화면 렌더링·라우팅·이벤트
│           └── vendor/          # html5-qrcode.min.js, zxing-reader.iife.js, zxing_reader.wasm
```

---

## 7. 권한

| 권한 | 사용 목적 |
| --- | --- |
| `INTERNET` | 도서 검색 API, 표지 이미지 |
| `CAMERA` | ISBN 바코드 실시간 스캔, 사진 촬영 |
| `RECORD_AUDIO` | 음성 메모 녹음 |
| `VIBRATE` | 바코드 인식 성공 진동 |
| `READ_MEDIA_IMAGES` / `READ_EXTERNAL_STORAGE`(API 32 이하) | 갤러리에서 사진 첨부 |

카메라·마이크는 앱 실행 중에만, 사용자가 해당 기능을 열 때 요청합니다.

---

## 8. 문제 해결

| 증상 | 확인할 점 |
| --- | --- |
| 바코드 카메라가 안 열림 | 설정 → 앱 → 독서 기록장 → 권한 → 카메라 허용. 카메라 앱이 다른 앱에서 사용 중이면 닫고 다시 시도 |
| 플래시 버튼이 안 됨 | 일부 기기는 토치를 지원하지 않습니다(메시지로 안내). 사진 인식 또는 직접 입력을 사용 |
| 도서 검색 결과가 없음 | 인터넷 연결 확인, ISBN 13자리 확인, 국립중앙도서관 인증키 등록 여부 확인 |
| 백업 파일을 못 찾음 | 안드로이드 10 이상: `내 파일 → 다운로드 → ReadingLog`, 이전 버전: `Android/data/com.readinglog.app/files/Download/ReadingLog` |
| 앱을 지웠더니 기록이 사라짐 | localStorage는 앱과 함께 삭제됩니다. 다음부터는 JSON 백업 후 삭제하세요 |
| 빌드 시 `SDK location not found` | Android Studio에서 열면 자동 해결. 명령줄 빌드라면 `local.properties`에 `sdk.dir=...` 추가 |

---

## 9. 사용한 라이브러리 / 라이선스
- [html5-qrcode](https://github.com/mebjas/html5-qrcode) 2.3.8 — Apache-2.0
- [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) 3.1.9 (+ `zxing_reader.wasm`) — MIT
- AndroidX (appcompat, core-ktx, activity-ktx, webkit) — Apache-2.0
- 폰트는 기기 기본 한글 글꼴(맑은 고딕 / Noto Sans KR 계열)을 사용합니다.

빌드 정보: Gradle 8.7 · Android Gradle Plugin 8.5.2 · Kotlin 2.0.0 · JDK 17 · compileSdk/targetSdk 34 · minSdk 24
