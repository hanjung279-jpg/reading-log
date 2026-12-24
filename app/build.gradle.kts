plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.readinglog.app"
    compileSdk = 34

    defaultConfig {
        // v4.4.1 북쑥: 사용자가 새로 올린 v432 HTML(홈 간소화 · 독서통계 통합)을 v427 공통 베이스로 3-way 병합했습니다.
        // · 홈(v432): 오늘의 기록 KPI 3개(읽은 책·읽은 쪽수·공부 시간) + 빠른 기록 8버튼(영어책·한글책·집중듣기·흘려듣기·학습기록·독서통계·챌린지·AI 리포트) + 모두의 책장/최근 등록. 옛 히어로·주간 학습 현황 제거, 날짜별 기록 접힘.
        // · 독서통계(v431 통합): 독서 성장(영어/한글 독서, 전체 기간~연간, 최근 6개월/올해 막대그래프, 독서 목표 설정·저장) + 학습 성장(전체 공부·수학·영어책(권수/쪽수/읽기 시간)·영어 듣기·집중듣기·흘려듣기) + 상세 독서 분석(기존 통계 details).
        // · 어휘 수(v428/432): w428Count·AI 표지 검색 parse/commit의 단어 수·단어 수 출처 · 책장 영어책 읽기 진행률(w428Progress, 0~99%) · 읽기완료 시 진행률 정보 제거.
        // · v4.4.0 유지: 잠수네 JK(한글책)·J(영어책) 단계 삭제, 한글책 추천 학년(유아(4~5세)~고등), 영어책·집중듣기·흘려듣기는 AR 지수만. 새 홈·독서통계·어휘 수 코드에도 JK/J 표기가 다시 나오지 않도록 병합했습니다.
        // v4.4.0 북쑥: 기존 잠수네 JK(한글책)·J(영어책) 독서 단계를 모두 없앴습니다.
        // 한글책은 추천 학년(유아(4~5세)·유아(6~7세)·초1~초6·중1~중3·고등)으로, 영어책·집중듣기·흘려듣기는 AR 지수만 사용합니다.
        // 기존 저장 데이터·백업 복원 시 JK3~JK8→초1~초6, JK1→유아(4~5세), JK2→유아(6~7세), JK9~JK12→중1~중3·고등으로 자동 변환하고,
        // 영어책 J/JD 단계는 삭제해 저장 데이터와 화면 어디에도 남지 않게 했습니다.
        // 도서 정보·등록·수정·책장·매일 상세·퀴즈 필터·독서통계·성장 리포트를 추천 학년/AR 기준으로 개편했고,
        // AI 표지 검색(br425)은 한글책 추천 학년(온라인 서점 권장연령·교보문고·알라딘·예스24 기준)과 영어책 AR 프롬프트·결과 카드·저장을 지원합니다.
        // v4.3.9 북쑥: 매일 화면에서 선택된 과목 타일(.v9-tile.on, 진한 초록 #183d32) 위 권수·시간(.vl) 글자색이
        // 배경과 같아 보이지 않던 CSS 대비 문제를 수정했습니다. .nm/.vl/.v9-sub/.edit/아이콘을 흰색 계열로,
        // 기타 활동 선택 타일의 점 표시·수정 아이콘도 라이트/다크 모드 모두에서 또렷하게 보이도록 보완했습니다.
        // v4.3.8 북쑥: 매일/홈 과목 상세 모달(openStudyDetail → 등록 도서)에 표지·목록·리스트 3가지 보기 전환을 추가했습니다.
        // 표지(3열 표지 격자·모서리 회차 배지·도서명 2줄 말줄임) / 목록(기본, 기존 썸네일+상세 행) / 리스트(썸네일 없는 컴팩트 행: 순번·도서명·회차 배지·쪽수/AR 요약).
        // 보기 설정은 localStorage('readingStudyBookView438')에 저장되고, 보기 전환 시 등록 도서 details는 열린 상태를 유지합니다.
        // v4.3.7 북쑥: 사용자가 새로 올린 v427 HTML(프리미엄 UI·아이콘 통합: 책장 범위/상태/언어/추가 분류 탭 br427-scope·status·language·extra)을 새 디자인 베이스로 하고,
        // 오늘 v4.2.8~v4.3.6에서 추가한 기능(AI 표지 검색 br425 온라인 표지·정보 찾기·AR 추정, 웹 표지 저장, 마크다운 이스케이프 파싱·지우기,
        // 대체 방법 접기/펼치기·표지 교체, AI 제출 문구 삭제·저장 실패 원인 표시·자동 리셋, 반복 독서·집중듣기/흘려듣기·회차 배지, 상·하단 전체 선택/해제)을
        // 빠짐없이 이식했습니다. v427의 책장·전체 UI·아이콘 영역은 그대로 유지합니다.
        // v4.3.6 북쑥: AI 표지 검색(br425) 결과 목록 맨 아래(등록 버튼 바로 위)에도 '전체 선택'·'선택 해제' 버튼을 추가.
        // 상·하단 버튼 문구를 '전체 선택'/'선택 해제'로 통일(등록 가능한 항목만 선택).
        // v4.3.5 북쑥: AI 표지 검색(br425) 반복 독서(n회독) 등록 허용.
        // '오늘 읽은 책' 등록 시 이미 읽은 책(KEY_BOOK)이나 읽을 책(KEY_SHELF)에 있어도 체크박스를 잠그지 않습니다.
        // 이미 KEY_BOOK에 있는 책은 '기존 N회 읽음 · N+1회독 등록 가능'(+ 빈 정보 보완)으로 표시하고, 저장하면
        // 기존 책의 빈 정보를 보완하면서 오늘 날짜 독서 기록(KEY_BOOK 새 항목 + updateDay)에 1건을 새로 추가합니다.
        // 읽을 책장도 이미 책장에 있는 책을 다시 등록할 수 있고, 촬영 목록 내 중복·제목 미확인일 때만 비활성화합니다.
        // 분류에 집중듣기·흘려듣기를 추가하고 AR 지수를 함께 저장하며, 도서 목록에 회차 배지(1회·2회·3회 / 총 N회)를 표시합니다.
        // 같은 날 반복 독서가 자동 중복 정리·백업 병합에서 지워지지 않도록 보호합니다.
        // 기존 v4.3.4(AI 출처 삭제·등록 보완·자동 리셋), v4.3.3 이하 기능은 그대로 유지합니다.
        // v4.4.2 북쑥: 사용자 v438(독서 피드·출석 달력·기록 탭 통합 대시보드)을 v432 베이스 3-way 병합.
        // 기록 탭(w438View): 독서 출석 달력(하트/동그라미·월 이동·연도/월 선택·접기) · 날짜 요약 · 독서 피드(피드/목록/표지·접기·더 보기) · 학습 기록(빠른 분·새 활동).
        // 책 등록 시 해당 날짜 독서 시간(d437BookMinutes) · 도서 상세(w438Book·듣기 시간 저장) · br425 등록 위치에 집중듣기/흘려듣기(target focus/casual) 추가.
        // 하단 탭은 홈/기록/책장/설정 4개(등록 탭은 기록 화면의 ＋와 '기록으로 돌아가기'로 이동), 빠른 기록 '챌린지'→'북쑥 월드'.
        // v4.4.1/v4.4.0 기능(추천 학년·AR 전용, 홈 간소화·독서통계, 어휘 수, 3단 보기 등) 전부 유지.
        // v4.4.3 북쑥: 사용자 v439(4열 독서 피드·도서 평점·새 기록 화면)를 v438 베이스 3-way 병합.
        // 기록 탭(f438View): 독서 출석 달력(연도/월 선택·하트/동그라미·접기) · 날짜 요약 · 4열 독서 피드(피드/목록/표지만·2줄 제목)
        // · 도서 평점 배지(★ 1~5, 표지 위·목록 오른쪽) · 도서 정보 모달(평점/AR/듣기 시간) · 읽은 책에서 불러오기 · 학습 기록 타일(f439Study·기타 학습 관리).
        // v4.4.2/v4.4.1/v4.4.0 기능 전부 유지(JK·J 삭제·추천 학년/AR, 홈 간소화·독서통계 통합, 타일 대비, 3단 보기, 회차 배지,
        // 전체 선택, JSON 이스케이프 허용, d437BookMinutes, focus/casual 등록, 등록 후 기록 탭 복귀).
        // v4.4.5 북쑥: 사용자가 새로 올린 v441(스마트폰 바코드 바로 열기 · 기록 탭 간소화)을 v439 공통 베이스로 3-way 병합했습니다.
        // · 스마트폰(짧은 변 < 600 CSS px 모바일 UA)에서 하단 '기록' 탭을 누르면 BookScanner 를 바로 엽니다(f441PhoneMode/f441RecordNav).
        //   스캔된 ISBN 은 state.f440Auto=true 로 검색 화면에 들어가고, 언어·제목 스크립트로 영어책/한글책을 자동 분류(f440BookCat)합니다.
        //   카메라 권한 거부·실패 시 기존 폴백 안내(사진으로/앨범/ISBN 직접 입력) 그대로 동작합니다.
        // · 기록 탭(f438View): 상단에 바코드 · 바코드 없는 도서(br425Open) · 도서명 검색(f440Entry), 주간 독서 출석 달력(f440Calendar,
        //   월간 펼치기 reading440CalendarFull) · 학습 기록 타일 → 날짜 요약 → 4열 독서 피드 순서로 간소화.
        // · 도서 등록 폼: 분류 미선택 시 '분류 선택' 안내와 선택 검증, 검색결과 lang 다국어 처리 보강.
        // · v4.4.4 학교 주간학습안내 PDF 수정(빈 칸 허용·휴일 배지·동아리·가정통신 9항목 등)과 v4.4.3/v4.4.2 기능 전부 유지.
        // applicationId 는 기존 '북쑥' 앱과 같아야 데이터 손실 없이 덮어쓰기 업데이트됩니다.
        applicationId = "com.bookssuk.readinglog"
        minSdk = 24
        targetSdk = 34
        versionCode = 25
        versionName = "4.4.5"

        vectorDrawables {
            useSupportLibrary = true
        }
    }

    // 고정 서명 키: 이 키로 서명한 APK 는 이후 버전도 앱 삭제 없이 덮어쓰기 업데이트됩니다.
    // (v3.2.0 이전 APK 는 GitHub Actions 가 매번 새 디버그 키로 서명해 서명이 달랐습니다.)
    signingConfigs {
        create("wood") {
            storeFile = file("wood-release.p12")
            storeType = "PKCS12"
            storePassword = "woodlib32-fixed-sign-2026"
            keyAlias = "woodlibrary"
            keyPassword = "woodlib32-fixed-sign-2026"
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("wood")
        }
        release {
            signingConfig = signingConfigs.getByName("wood")
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = false
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("androidx.webkit:webkit:1.11.0")
}
